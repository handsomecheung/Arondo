package main

import (
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"regexp"
	"strconv"
	"strings"
	"time"
)

type InteractiveQuotaDecision struct {
	Status     string `json:"status"` // "need_action", "quota_extracted", "failed"
	KeysToSend string `json:"keysToSend,omitempty"`
	DelayMs    int    `json:"delayMs,omitempty"`
	Reason     string `json:"reason,omitempty"`
}

// interactiveLlmQuotaLoop interacts with the agent starting from the initial screen
// using the server-side LLM until quota is extracted or max steps reached.
func interactiveLlmQuotaLoop(client *Client, agent, session string) bool {
	if !client.IsLlmAvailable() {
		logDebugf("[quota/%s] interactive LLM loop skipped: server reports LLM unavailable", agent)
		return false
	}
	logDebugf("[quota/%s] fallback to interactive LLM loop", agent)

	for step := 1; step <= 5; step++ {
		text, err := captureTmuxPane(session)
		if err != nil {
			logDebugf("[quota/%s] interactive step %d: failed to capture pane: %v", agent, step, err)
			return false
		}
		cleanText := stripAnsi(text)

		reqPayload := map[string]any{
			"agent":    agent,
			"step":     step,
			"paneText": cleanText,
		}
		if agent == "codex" {
			if accountID := readCodexAccountID(); accountID != "unknown" {
				reqPayload["accountId"] = accountID
			}
		}
		reqMsg, err := NewRequest("quota.interactiveStep", reqPayload)
		if err != nil {
			logDebugf("[quota/%s] interactive step %d: build request error: %v", agent, step, err)
			return false
		}

		started := time.Now()
		logDebugf("[quota/%s] interactive step %d: sending request id=%s, pane bytes=%d", agent, step, reqMsg.ID, len(cleanText))
		resMsg, err := client.SendRequest(reqMsg, 30*time.Second)
		if err != nil {
			logDebugf("[quota/%s] interactive step %d: LLM request error: %v", agent, step, err)
			return false
		}

		var resp struct {
			OK       bool                      `json:"ok"`
			Decision *InteractiveQuotaDecision `json:"decision"`
			Error    *ErrorPayload             `json:"error,omitempty"`
		}
		logDebugf("[quota/%s] interactive step %d: response id=%s received after %s", agent, step, resMsg.ID, time.Since(started))
		if err := json.Unmarshal(resMsg.Payload, &resp); err != nil {
			logDebugf("[quota/%s] interactive step %d: invalid LLM response JSON: %v", agent, step, err)
			return false
		}
		if !resp.OK || resp.Decision == nil {
			logDebugf("[quota/%s] interactive step %d: invalid LLM response: ok=%t, decision present=%t", agent, step, resp.OK, resp.Decision != nil)
			if resp.Error != nil {
				logDebugf("[quota/%s] interactive step %d: server error code=%s, message=%s", agent, step, resp.Error.Code, resp.Error.Message)
			}
			return false
		}

		decision := resp.Decision
		logDebugf("[quota/%s] interactive step %d: status=%s, reason=%s", agent, step, decision.Status, decision.Reason)

		if decision.Status == "quota_extracted" {
			logDebugf("[quota/%s] quota successfully extracted by LLM", agent)
			return true
		}

		if decision.Status == "failed" {
			logDebugf("[quota/%s] LLM indicated failure: %s", agent, decision.Reason)
			return false
		}

		if decision.Status == "need_action" {
			if decision.KeysToSend != "" {
				keys := decision.KeysToSend
				hasEnter := strings.HasSuffix(keys, "\n")
				keys = strings.TrimSuffix(keys, "\n")
				if keys != "" {
					if err := run("tmux", "send-keys", "-t", session, keys); err != nil {
						logDebugf("[quota/%s] send-keys error: %v", agent, err)
						return false
					}
					time.Sleep(500 * time.Millisecond)
				}
				if hasEnter {
					if err := run("tmux", "send-keys", "-t", session, "Enter"); err != nil {
						logDebugf("[quota/%s] send-keys Enter error: %v", agent, err)
						return false
					}
				}
			}
			waitDuration := 4 * time.Second
			if decision.DelayMs > 0 {
				waitDuration = time.Duration(decision.DelayMs) * time.Millisecond
			}
			time.Sleep(waitDuration)
		}
	}

	logDebugf("[quota/%s] interactive LLM loop stopped: reached maximum of 5 steps", agent)
	return false
}

func (h *Handler) handleInfoFetch(msg *Message) {
	var payload struct {
		Agent  string `json:"agent"`
		Method string `json:"method"` // "AUTO" | "LLM"
	}
	if err := parsePayloadInto(msg.Payload, &payload); err != nil || payload.Agent == "" {
		h.sendError(msg.ID, "BAD_REQUEST", "missing agent field")
		return
	}
	h.sendResponse(msg.ID, map[string]any{"ok": true})
	method := strings.ToUpper(strings.TrimSpace(payload.Method))
	if method != "LLM" {
		method = "AUTO"
	}
	switch payload.Agent {
	case "claude":
		go fetchClaudeQuota(h.client, method)
	case "agy":
		go fetchAgyQuota(h.client, method)
	case "opencode":
		go fetchOpencodeQuota(h.client)
	case "codex":
		go fetchCodexQuota(h.client, method)
	default:
		logDebugf("[quota.fetch] unknown agent: %s", payload.Agent)
	}
}

// tmuxSessionName builds a unique tmux session name for the given agent and
// client process, safe for multiple runners on the same host. Format:
// arondo-{agent}-{pid}_{hostname} with special characters replaced by "_".
func tmuxSessionName(agent string) string {
	hostname, _ := os.Hostname()
	raw := fmt.Sprintf("arondo-%s-%d_%s", agent, os.Getpid(), hostname)
	return strings.NewReplacer("@", "_", ".", "_", "/", "_", ":", "_").Replace(raw)
}

// captureTmuxPane returns the full scrollback content of a tmux session pane.
func captureTmuxPane(session string) (string, error) {
	out, err := exec.Command("tmux", "capture-pane", "-t", session, "-p", "-S", "-").Output()
	if err != nil {
		return "", err
	}
	return string(out), nil
}

// pollTmuxPane polls the pane every 2s until ready(text) is true or timeout expires.
func pollTmuxPane(session string, timeout time.Duration, ready func(string) bool) (string, error) {
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		time.Sleep(2 * time.Second)
		out, err := exec.Command("tmux", "capture-pane", "-t", session, "-p", "-S", "-").Output()
		if err != nil {
			continue
		}
		text := string(out)
		if ready(text) {
			return text, nil
		}
	}
	out, _ := exec.Command("tmux", "capture-pane", "-t", session, "-p", "-S", "-").Output()
	return string(out), &timeoutError{}
}

// sendQuotaUpdate sends a quota.update event to the server, retrying until the
// client is connected (up to 60 s to allow for initial connection delay).
func sendQuotaUpdate(client *Client, agent string, quota any) {
	msg, err := NewEvent("quota.update", map[string]any{
		"agent": agent,
		"quota": quota,
	})
	if err != nil {
		logDebugf("[quota/%s] failed to build event: %v", agent, err)
		return
	}
	deadline := time.Now().Add(60 * time.Second)
	for time.Now().Before(deadline) {
		if err := client.Send(msg); err == nil {
			logDebugf("[quota/%s] quota.update sent", agent)
			return
		}
		time.Sleep(2 * time.Second)
	}
	logDebugf("[quota/%s] failed to send quota.update: client not connected", agent)
}

func writeTmp(label, content string) (string, error) {
	f, err := os.CreateTemp("", fmt.Sprintf("arondo-%s-*.txt", label))
	if err != nil {
		return "", err
	}
	defer f.Close()
	if _, err := f.WriteString(content); err != nil {
		return "", err
	}
	return f.Name(), nil
}

// pctToFloat converts a percentage string like "79" to a *float64 value 0.79.
// Returns nil for empty or unparseable input.
func pctToFloat(pct string) *float64 {
	f, err := strconv.ParseFloat(strings.TrimSpace(pct), 64)
	if err != nil {
		return nil
	}
	v := f / 100
	return &v
}

func floatPtr(v float64) *float64 { return &v }

// parseDurationTimestamp converts a duration string like "2d 16h 11m", "107h 56m", or "30m" to a Unix
// timestamp representing now + that duration. Returns nil for empty/invalid input.
func parseDurationTimestamp(s string) *int64 {
	s = strings.TrimSpace(s)
	if s == "" {
		return nil
	}
	m := durationRe.FindStringSubmatch(s)
	if m == nil || (m[1] == "" && m[2] == "" && m[3] == "" && m[4] == "") {
		return nil
	}
	var total int64
	if m[1] != "" {
		d, _ := strconv.ParseInt(m[1], 10, 64)
		total += d * 86400
	}
	if m[2] != "" {
		h, _ := strconv.ParseInt(m[2], 10, 64)
		total += h * 3600
	}
	if m[3] != "" {
		min, _ := strconv.ParseInt(m[3], 10, 64)
		total += min * 60
	}
	if m[4] != "" {
		sec, _ := strconv.ParseInt(m[4], 10, 64)
		total += sec
	}
	ts := time.Now().Unix() + total
	return &ts
}

// parseResetsTimestamp converts strings like "3am (Asia/Tokyo)",
// "Jul 1, 5am (Asia/Tokyo)", or "Jul 15 at 4:59am (Asia/Tokyo)" to a Unix
// timestamp. Returns nil on failure.
func parseResetsTimestamp(s string) *int64 {
	s = strings.TrimSpace(s)
	if s == "" {
		return nil
	}
	tzMatch := resetsTimezoneRe.FindStringSubmatch(s)
	if tzMatch == nil {
		return nil
	}
	loc, err := time.LoadLocation(tzMatch[1])
	if err != nil {
		return nil
	}
	now := time.Now().In(loc)

	// "Jul 1, 4:59am (Asia/Tokyo)" or "Jul 1, 5am (Asia/Tokyo)"
	if m := resetsDateRe.FindStringSubmatch(s); m != nil {
		month := monthMap[m[1]]
		day, _ := strconv.Atoi(m[2])
		hour, _ := strconv.Atoi(m[3])
		min, _ := strconv.Atoi(m[4]) // empty string → 0
		hour = ampmToHour(hour, m[5])
		t := time.Date(now.Year(), month, day, hour, min, 0, 0, loc)
		if !t.After(now) {
			t = time.Date(now.Year()+1, month, day, hour, min, 0, 0, loc)
		}
		ts := t.Unix()
		return &ts
	}

	// "2:59am (Asia/Tokyo)" or "3am (Asia/Tokyo)"
	if m := resetsTimeRe.FindStringSubmatch(s); m != nil {
		hour, _ := strconv.Atoi(m[1])
		min, _ := strconv.Atoi(m[2]) // empty string → 0
		hour = ampmToHour(hour, m[3])
		t := time.Date(now.Year(), now.Month(), now.Day(), hour, min, 0, 0, loc)
		if !t.After(now) {
			t = t.Add(24 * time.Hour)
		}
		ts := t.Unix()
		return &ts
	}

	return nil
}

func ampmToHour(hour int, ampm string) int {
	if ampm == "am" {
		if hour == 12 {
			return 0
		}
		return hour
	}
	if hour == 12 {
		return 12
	}
	return hour + 12
}

var (
	durationRe       = regexp.MustCompile(`^(?:(\d+)\s*d(?:ays?)?)?\s*(?:(\d+)\s*h(?:ours?)?)?\s*(?:(\d+)\s*m(?:in(?:ute)?s?)?)?\s*(?:(\d+)\s*s(?:ec(?:ond)?s?)?)?$`)
	resetsTimezoneRe = regexp.MustCompile(`\(([^)]+)\)`)
	resetsDateRe     = regexp.MustCompile(`^(\w{3}) (\d{1,2})(?:,| at) (\d{1,2})(?::(\d{2}))?(am|pm)`)
	resetsTimeRe     = regexp.MustCompile(`^(\d{1,2})(?::(\d{2}))?(am|pm)`)
	monthMap         = map[string]time.Month{
		"Jan": time.January, "Feb": time.February, "Mar": time.March,
		"Apr": time.April, "May": time.May, "Jun": time.June,
		"Jul": time.July, "Aug": time.August, "Sep": time.September,
		"Oct": time.October, "Nov": time.November, "Dec": time.December,
	}
)

// fmtF formats a nullable float for logging.
func fmtF(f *float64) string {
	if f == nil {
		return "null"
	}
	return strconv.FormatFloat(*f, 'g', -1, 64)
}

// fmtI formats a nullable int64 (Unix timestamp) for logging.
func fmtI(i *int64) string {
	if i == nil {
		return "null"
	}
	return strconv.FormatInt(*i, 10)
}

func run(name string, args ...string) error {
	return exec.Command(name, args...).Run()
}

// ansiRe matches ANSI/ECMA-48 escape sequences (SGR color codes, cursor
// movement, etc.) found in raw tmux-captured pane output.
var ansiRe = regexp.MustCompile("\x1b(?:[@-Z\\\\-_]|\\[[0-?]*[ -/]*[@-~])")

func stripAnsi(s string) string {
	return ansiRe.ReplaceAllString(s, "")
}

type timeoutError struct{}

func (e *timeoutError) Error() string { return "timeout" }
