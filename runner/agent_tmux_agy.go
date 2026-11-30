package main

import (
	"fmt"
	"log"
	"os"
	"regexp"
	"strings"
	"time"
)

func fetchAgyQuota(client *Client, method string) {
	session := tmuxSessionName("agy")
	run("tmux", "kill-session", "-t", session) //nolint

	cwd, err := os.Getwd()
	if err != nil {
		log.Printf("[quota/agy] failed to get cwd: %v", err)
		return
	}
	agyCmd := fmt.Sprintf("agy --add-dir %q", cwd)
	if err := run("tmux", "new-session", "-d", "-s", session, "-x", "220", "-y", "100", agyCmd); err != nil {
		log.Printf("[quota/agy] failed to start tmux session: %v", err)
		return
	}
	defer run("tmux", "kill-session", "-t", session) //nolint

	time.Sleep(10 * time.Second)

	if method == "LLM" {
		log.Printf("[quota/agy] method is LLM; using interactive LLM loop directly from initial screen")
		interactiveLlmQuotaLoop(client, "agy", session)
		return
	}

	initialPane, err := captureTmuxPane(session)
	if err != nil {
		log.Printf("[quota/agy] failed to capture initial pane: %v", err)
	}

	_ = run("tmux", "resize-window", "-t", session, "-x", "220", "-y", "100")

	if err := run("tmux", "send-keys", "-t", session, "/usage", "Enter"); err != nil {
		log.Printf("[quota/agy] failed to send /usage: %v", err)
		return
	}

	output, err := pollTmuxPane(session, 30*time.Second, func(text string) bool {
		return strings.Contains(text, "Usage") || strings.Contains(text, "Quota") || strings.Contains(text, "quota")
	})
	if err != nil {
		log.Printf("[quota/agy] timed out waiting for quota output: %v", err)
	}

	if path, werr := writeTmp("agy-usage", output); werr != nil {
		log.Printf("[quota/agy] failed to write usage output: %v", werr)
	} else {
		log.Printf("[quota/agy] usage output saved to: %s", path)
	}

	if q := parseAgyQuota(output, initialPane); q != nil {
		sendQuotaUpdate(client, "agy", q)
		log.Printf("[quota/agy] account       : %s", q.Account)
		log.Printf("[quota/agy] plan          : %s", q.Plan)
		log.Printf("[quota/agy] default model : %s", q.DefaultModel)
		log.Printf("[quota/agy] gemini weekly  remaining : %s", fmtF(q.GeminiWeeklyRemain))
		log.Printf("[quota/agy] gemini weekly  refreshes : %s", fmtI(q.GeminiWeeklyResetsAt))
		log.Printf("[quota/agy] gemini hour    remaining : %s", fmtF(q.GeminiHourRemain))
		log.Printf("[quota/agy] gemini hour    refreshes : %s", fmtI(q.GeminiHourResetsAt))
		log.Printf("[quota/agy] other  weekly  remaining : %s", fmtF(q.OtherWeeklyRemain))
		log.Printf("[quota/agy] other  weekly  refreshes : %s", fmtI(q.OtherWeeklyResetsAt))
		log.Printf("[quota/agy] other  hour    remaining : %s", fmtF(q.OtherHourRemain))
		log.Printf("[quota/agy] other  hour    refreshes : %s", fmtI(q.OtherHourResetsAt))
		return
	}

	log.Printf("[quota/agy] default quota parsing failed; checking LLM fallback")
	interactiveLlmQuotaLoop(client, "agy", session)
}

// AgyQuota holds parsed quota data from the /usage command.
type AgyQuota struct {
	Account              string
	Plan                 string
	DefaultModel         string
	GeminiWeeklyRemain   *float64 // 0-1, null if unavailable
	GeminiWeeklyResetsAt *int64
	GeminiHourRemain     *float64
	GeminiHourResetsAt   *int64
	OtherWeeklyRemain    *float64
	OtherWeeklyResetsAt  *int64
	OtherHourRemain      *float64
	OtherHourResetsAt    *int64
}

var (
	accountPlanRe  = regexp.MustCompile(`(\S+@\S+)\s+\(([^)]+)\)`)
	accountRe      = regexp.MustCompile(`(?m)^\s*Account:\s*(\S+@\S+)\s*$`)
	defaultModelRe = regexp.MustCompile(`(?m)esc to cancel\s+(\S.*?)\s*$`)
	remainRe       = regexp.MustCompile(`(\d+(?:\.\d+)?)\s*%\s+remaining\s+·\s+Refreshes in\s+(.+)`)
	percentageRe   = regexp.MustCompile(`(?:^|\])\s*(\d+(?:\.\d+)?)\s*%$`)
	refreshOnlyRe  = regexp.MustCompile(`^Refreshes in\s+(.+)`)
)

func parseAgyQuota(text string, initialText ...string) *AgyQuota {
	q := &AgyQuota{}

	if m := accountPlanRe.FindStringSubmatch(text); m != nil {
		q.Account = m[1]
		q.Plan = m[2]
	}
	if len(initialText) > 0 && initialText[0] != "" {
		if m := accountPlanRe.FindStringSubmatch(initialText[0]); m != nil {
			if q.Account == "" {
				q.Account = m[1]
			}
			if q.Plan == "" {
				q.Plan = m[2]
			}
		}
	}
	if q.Account == "" {
		if m := accountRe.FindStringSubmatch(text); m != nil {
			q.Account = m[1]
		} else if len(initialText) > 0 && initialText[0] != "" {
			if m := accountRe.FindStringSubmatch(initialText[0]); m != nil {
				q.Account = m[1]
			}
		}
	}
	if m := defaultModelRe.FindStringSubmatch(text); m != nil {
		q.DefaultModel = strings.TrimSpace(m[1])
	}

	var section, limitType string
	var pendingRemain *float64
	for _, rawLine := range strings.Split(text, "\n") {
		line := strings.TrimSpace(rawLine)
		switch {
		case line == "GEMINI MODELS":
			section, limitType, pendingRemain = "gemini", "", nil
		case strings.HasSuffix(line, "MODELS") && line != "GEMINI MODELS":
			section, limitType, pendingRemain = "other", "", nil
		case strings.Contains(line, "Weekly Limit"):
			limitType, pendingRemain = "weekly", nil
		case strings.HasPrefix(line, "Five Hour Limit"):
			limitType, pendingRemain = "fivehour", nil
		case line == "Quota available":
			applyAgyLimit(q, section, limitType, floatPtr(1.0), nil)
			pendingRemain = nil
		case strings.HasPrefix(line, "Disabled:"):
			applyAgyLimit(q, section, limitType, nil, nil)
			pendingRemain = nil
		default:
			if m := remainRe.FindStringSubmatch(line); m != nil {
				applyAgyLimit(q, section, limitType,
					pctToFloat(m[1]),
					parseDurationTimestamp(strings.TrimSpace(m[2])),
				)
				pendingRemain = nil
			} else if m := percentageRe.FindStringSubmatch(line); m != nil {
				pendingRemain = pctToFloat(m[1])
			} else if m := refreshOnlyRe.FindStringSubmatch(line); m != nil {
				applyAgyLimit(q, section, limitType,
					pendingRemainOrZero(pendingRemain),
					parseDurationTimestamp(strings.TrimSpace(m[1])),
				)
				pendingRemain = nil
			}
		}
	}
	hasQuota := q.GeminiWeeklyRemain != nil || q.GeminiHourRemain != nil ||
		q.OtherWeeklyRemain != nil || q.OtherHourRemain != nil
	if !hasQuota {
		return nil
	}
	if isAgyQuotaIncomplete(q.GeminiWeeklyRemain, q.GeminiWeeklyResetsAt) ||
		isAgyQuotaIncomplete(q.GeminiHourRemain, q.GeminiHourResetsAt) ||
		isAgyQuotaIncomplete(q.OtherWeeklyRemain, q.OtherWeeklyResetsAt) ||
		isAgyQuotaIncomplete(q.OtherHourRemain, q.OtherHourResetsAt) {
		return nil
	}
	return q
}

func isAgyQuotaIncomplete(remain *float64, resetsAt *int64) bool {
	return remain != nil && *remain < 1.0 && resetsAt == nil
}

func pendingRemainOrZero(remain *float64) *float64 {
	if remain != nil {
		return remain
	}
	return floatPtr(0.0)
}

func applyAgyLimit(q *AgyQuota, section, limitType string, remain *float64, refresh *int64) {
	switch section + "+" + limitType {
	case "gemini+weekly":
		q.GeminiWeeklyRemain, q.GeminiWeeklyResetsAt = remain, refresh
	case "gemini+fivehour":
		q.GeminiHourRemain, q.GeminiHourResetsAt = remain, refresh
	case "other+weekly":
		q.OtherWeeklyRemain, q.OtherWeeklyResetsAt = remain, refresh
	case "other+fivehour":
		q.OtherHourRemain, q.OtherHourResetsAt = remain, refresh
	}
}
