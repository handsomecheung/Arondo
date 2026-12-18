package main

import (
	"encoding/json"
	"math"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

func TestParseResetsTimestamp(t *testing.T) {
	cases := []struct {
		name  string
		input string
	}{
		{"same-day time", "1:09pm (Asia/Tokyo)"},
		{"same-day time no minutes", "3am (Asia/Tokyo)"},
		{"comma date", "Jul 1, 5am (Asia/Tokyo)"},
		{"comma date with minutes", "Jul 1, 4:59am (Europe/London)"},
		{"at date", "Jul 15 at 4:59am (Asia/Tokyo)"},
	}

	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			ts := parseResetsTimestamp(c.input)
			if ts == nil {
				t.Fatalf("parseResetsTimestamp(%q) = nil, want a valid timestamp", c.input)
			}
		})
	}

	if ts := parseResetsTimestamp(""); ts != nil {
		t.Fatalf("parseResetsTimestamp(\"\") = %v, want nil", *ts)
	}
	if ts := parseResetsTimestamp("not a valid reset string"); ts != nil {
		t.Fatalf("parseResetsTimestamp(%q) = %v, want nil", "not a valid reset string", *ts)
	}
}

func TestParseDurationTimestamp(t *testing.T) {
	now := time.Now().Unix()
	cases := []struct {
		input       string
		expectedSec int64
	}{
		{"2d 16h 11m", 2*86400 + 16*3600 + 11*60},
		{"1d 19h 58m", 1*86400 + 19*3600 + 58*60},
		{"47h 29m", 47*3600 + 29*60},
		{"2h 53m", 2*3600 + 53*60},
		{"30m", 30 * 60},
		{"1d", 86400},
		{"2 hours", 2 * 3600},
	}

	for _, c := range cases {
		ts := parseDurationTimestamp(c.input)
		if ts == nil {
			t.Fatalf("parseDurationTimestamp(%q) = nil, expected %d", c.input, c.expectedSec)
		}
		diff := *ts - (now + c.expectedSec)
		if math.Abs(float64(diff)) > 2 {
			t.Fatalf("parseDurationTimestamp(%q) diff = %d, expected ~0", c.input, diff)
		}
	}

	if ts := parseDurationTimestamp(""); ts != nil {
		t.Fatalf("parseDurationTimestamp(\"\") = %v, want nil", *ts)
	}
	if ts := parseDurationTimestamp("invalid"); ts != nil {
		t.Fatalf("parseDurationTimestamp(\"invalid\") = %v, want nil", *ts)
	}
}

func TestParseClaudeAPIKeyStatus(t *testing.T) {
	status, err := os.ReadFile(filepath.Join("..", "tests", "mocks", "tmux", "claude", "arondo-claude-status.key.txt"))
	if err != nil {
		t.Fatalf("failed to read Claude API Key status fixture: %v", err)
	}

	q := parseClaudeStatus(string(status))
	if q.Plan != "API Usage Billing" {
		t.Fatalf("Plan = %q, want API Usage Billing", q.Plan)
	}
	if q.Account != "arondo@gmail.com" {
		t.Fatalf("Account = %q, want arondo@gmail.com", q.Account)
	}
	if !q.IsAPIKey {
		t.Fatal("IsAPIKey = false, want true")
	}
}

func TestParseAgyQuotaLatestUsageFormat(t *testing.T) {
	usage, err := os.ReadFile(filepath.Join("..", "tests", "mocks", "tmux", "agy", "arondo-agy-usage.txt"))
	if err != nil {
		t.Fatalf("failed to read agy usage fixture: %v", err)
	}

	q := parseAgyQuota(string(usage))
	if q.Account != "arondo@gmail.com" {
		t.Fatalf("Account = %q, want arondo@gmail.com", q.Account)
	}
	assertAgyRemain(t, "GeminiWeeklyRemain", q.GeminiWeeklyRemain, 0.9786)
	assertAgyRemain(t, "GeminiHourRemain", q.GeminiHourRemain, 0.946)
	assertAgyRemain(t, "OtherWeeklyRemain", q.OtherWeeklyRemain, 0.959)
	assertAgyRemain(t, "OtherHourRemain", q.OtherHourRemain, 1)
	if q.GeminiWeeklyResetsAt == nil || q.GeminiHourResetsAt == nil || q.OtherWeeklyResetsAt == nil {
		t.Fatal("expected reset timestamps for non-full quotas")
	}
	if q.OtherHourResetsAt != nil {
		t.Fatal("available quota must not have a reset timestamp")
	}
}

func TestParseAgyQuotaWithDays(t *testing.T) {
	usageText := `
GEMINI MODELS
  Models within this group: Gemini 4 Neon, Gemini 4 Carbon, Gemini 4 Hydrogen, Orchestrator (Neon), Orchestrator (Carbon), Gemini 3.8 Flash

  Weekly Limit Remaining
    [██████████████████░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░] 36.22%
    Refreshes in 2d 16h 11m

  Five Hour Limit Remaining
    [██████████████████████████████████████████████░░░░] 91.13%
    Refreshes in 2h 53m


CLAUDE AND GPT MODELS
  Models within this group: Claude Opus 5.5, Claude Sonnet 5.5, GPT-OSS 120B

  Weekly Limit Remaining
    [░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░] 0.00%
    Refreshes in 1d 19h 58m

  Five Hour Limit Remaining
    Disabled: You have hit your weekly limit, the 5-hour limit does not currently apply.
`
	q := parseAgyQuota(usageText)
	if q == nil {
		t.Fatal("expected non-nil quota")
	}
	assertAgyRemain(t, "GeminiWeeklyRemain", q.GeminiWeeklyRemain, 0.3622)
	assertAgyRemain(t, "GeminiHourRemain", q.GeminiHourRemain, 0.9113)
	assertAgyRemain(t, "OtherWeeklyRemain", q.OtherWeeklyRemain, 0.0)
	if q.GeminiWeeklyResetsAt == nil {
		t.Fatal("expected GeminiWeeklyResetsAt for duration with days")
	}
	if q.GeminiHourResetsAt == nil {
		t.Fatal("expected GeminiHourResetsAt")
	}
	if q.OtherWeeklyResetsAt == nil {
		t.Fatal("expected OtherWeeklyResetsAt for duration with days")
	}
}

func TestParseAgyQuotaLegacyUsageFormat(t *testing.T) {
	q := parseAgyQuota(`
GEMINI MODELS
  Weekly Limit Remaining
    78% remaining · Refreshes in 155h 15m
  Five Hour Limit Remaining
    Refreshes in 2h 15m
`)

	assertAgyRemain(t, "GeminiWeeklyRemain", q.GeminiWeeklyRemain, 0.78)
	assertAgyRemain(t, "GeminiHourRemain", q.GeminiHourRemain, 0)
	if q.GeminiWeeklyResetsAt == nil || q.GeminiHourResetsAt == nil {
		t.Fatal("expected reset timestamps for legacy quota format")
	}
}

func TestParseAgyQuotaWithSeparateInitialPane(t *testing.T) {
	initialPane := `
      ▄▀▀▄        Antigravity CLI 1.4.6
     ▀▀▀▀▀▀       arondo@gmail.com (Google AI Pro)
    ▀▀▀▀▀▀▀▀      Gemini 3.8 Flash (Medium)
   ▄▀▀    ▀▀▄     /mnt/test
  ▄▀▀      ▀▀▄
`
	usageText := `
└ Models & Quota

  Account: arondo@gmail.com

GEMINI MODELS
  Weekly Limit Remaining
    [██████████████████████████████████████████████████] 100.00%
    Quota available
  Five Hour Limit Remaining
    [██████████████████████████████████████████████████] 100.00%
    Quota available
`
	q := parseAgyQuota(usageText, initialPane)
	if q.Account != "arondo@gmail.com" {
		t.Fatalf("Account = %q, want arondo@gmail.com", q.Account)
	}
	if q.Plan != "Google AI Pro" {
		t.Fatalf("Plan = %q, want Google AI Pro", q.Plan)
	}
}

func TestParseAgyQuotaFallbackNil(t *testing.T) {
	if q := parseAgyQuota(""); q != nil {
		t.Fatalf("expected nil for empty text, got %+v", q)
	}
	if q := parseAgyQuota("random terminal output without quota limits"); q != nil {
		t.Fatalf("expected nil when no quota limits parsed, got %+v", q)
	}

	// When quota < 100% but reset timestamp cannot be parsed, it should return nil (trigger fallback)
	incompleteOutput := `
GEMINI MODELS
  Weekly Limit Remaining
    [██████████████████░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░] 36.22%
    Refreshes in unknown format
`
	if q := parseAgyQuota(incompleteOutput); q != nil {
		t.Fatalf("expected nil for incomplete quota with unparsed reset, got %+v", q)
	}
}

func assertAgyRemain(t *testing.T, name string, got *float64, want float64) {
	t.Helper()
	if got == nil || math.Abs(*got-want) > 1e-9 {
		t.Fatalf("%s = %v, want %v", name, got, want)
	}
}

func TestParseCodexQuotaV158StatusFormat(t *testing.T) {
	mockAuth := filepath.Join("..", "tests", "mocks", "tmux", "codex", "auth.json")
	t.Setenv("CODEX_AUTH_PATH", mockAuth)

	status, err := os.ReadFile(filepath.Join("..", "tests", "mocks", "tmux", "codex", "arondo-codex-status.txt"))
	if err != nil {
		t.Fatalf("failed to read Codex status fixture: %v", err)
	}

	content := strings.ReplaceAll(string(status), "__resets_5h__", "12:08 AM on 30 Sep")
	content = strings.ReplaceAll(content, "__resets_weekly__", "7:43 AM on 4 Oct")
	content = strings.ReplaceAll(content, "__resets_luna__", "11:22 PM on 6 Oct")

	q := parseCodexQuota(content)
	if q == nil {
		t.Fatal("parseCodexQuota returned nil")
	}
	if q.Account != "019f9883-1234-5678-9abc-def012345678" {
		t.Fatalf("Account = %q, want 019f9883-1234-5678-9abc-def012345678", q.Account)
	}
	if q.Plan != "Plus" {
		t.Fatalf("Plan = %q, want Plus", q.Plan)
	}
	if q.DefaultModel != "GPT-Reserve (reasoning medium, summaries auto)" {
		t.Fatalf("DefaultModel = %q, want 'GPT-Reserve (reasoning medium, summaries auto)'", q.DefaultModel)
	}
	if q.FiveHourRemain == nil || *q.FiveHourRemain != 1.0 {
		t.Fatalf("FiveHourRemain = %v, want 1.0", q.FiveHourRemain)
	}
	if q.FiveHourResetAt == nil {
		t.Fatal("expected FiveHourResetAt to be set")
	}
	if q.WeeklyRemain == nil || *q.WeeklyRemain != 0.60 {
		t.Fatalf("WeeklyRemain = %v, want 0.60", q.WeeklyRemain)
	}
	if q.WeeklyResetAt == nil {
		t.Fatal("expected WeeklyResetAt to be set")
	}
}

func TestParseCodexQuotaLegacyStatusFormat(t *testing.T) {
	mockAuth := filepath.Join("..", "tests", "mocks", "tmux", "codex", "auth.json")
	t.Setenv("CODEX_AUTH_PATH", mockAuth)

	legacyStatus := `
╭──────────────────────────────────────────────────────────────────────────────────────╮
│  >_ OpenAI Codex (v0.153.1)                                                          │
│                                                                                      │
│  Model:                gpt-5.6-terra (reasoning medium, summaries auto)              │
│  Directory:            /data/arondo                                                  │
│  Account:              arondo@gmail.com (Plus)                                       │
│                                                                                      │
│  5h limit:             [████████████████████] 100% left (resets 12:48)               │
│  Weekly limit:         [████████████░░░░░░░░] 60% left (resets 11:28 on 7 Sep)       │
╰──────────────────────────────────────────────────────────────────────────────────────╯
`
	q := parseCodexQuota(legacyStatus)
	if q == nil {
		t.Fatal("parseCodexQuota returned nil for legacy status")
	}
	if q.Account != "019f9883-1234-5678-9abc-def012345678" {
		t.Fatalf("Account = %q, want 019f9883-1234-5678-9abc-def012345678", q.Account)
	}
	if q.Plan != "Plus" {
		t.Fatalf("Plan = %q, want Plus", q.Plan)
	}
	if q.DefaultModel != "gpt-5.6-terra (reasoning medium, summaries auto)" {
		t.Fatalf("DefaultModel = %q, want 'gpt-5.6-terra (reasoning medium, summaries auto)'", q.DefaultModel)
	}
	if q.FiveHourRemain == nil || *q.FiveHourRemain != 1.0 {
		t.Fatalf("FiveHourRemain = %v, want 1.0", q.FiveHourRemain)
	}
	if q.FiveHourResetAt == nil {
		t.Fatal("expected FiveHourResetAt to be set")
	}
	if q.WeeklyRemain == nil || *q.WeeklyRemain != 0.60 {
		t.Fatalf("WeeklyRemain = %v, want 0.60", q.WeeklyRemain)
	}
	if q.WeeklyResetAt == nil {
		t.Fatal("expected WeeklyResetAt to be set")
	}
}

func TestParseCodexQuotaRealStatusOutput(t *testing.T) {
	mockAuth := filepath.Join("..", "tests", "mocks", "tmux", "codex", "auth.json")
	t.Setenv("CODEX_AUTH_PATH", mockAuth)

	status := `/status

╭───────────────────────────────────────────────────────────────────────────────────────────╮
│  >_ OpenAI Codex (v0.158.0)                                                               │
│                                                                                           │
│ Visit https://chatgpt.com/codex/settings/usage for up-to-date                             │
│ information on rate limits and credits                                                    │
│                                                                                           │
│  Server:                      Local background server                                     │
│                                                                                           │
│  Model:                       GPT-Reserve (reasoning medium, summaries auto)              │
│  Model provider:              openai                                                      │
│  Directory:                   /mnt/coder-workspaces/private-workspace/repos/github/Arondo │
│  Permissions:                 Full Access                                                 │
│  Agents.md:                   ~/.codex/AGENTS.md, AGENTS.md                               │
│  Account:                     Plus                                                        │
│  Collaboration mode:          Default                                                     │
│  Session:                     01a0ed8b-f070-7c12-8ac9-036bf01fc427                        │
│                                                                                           │
│  5h limit:                    [░░░░░░░░░░░░░░░░░░░░] 0% left (resets 12:08 AM on 30 Sep)  │
│  Weekly limit:                [███░░░░░░░░░░░░░░░░░] 16% left (resets 7:43 AM on 4 Oct)   │
│  Luna Reserve Weekly limit:   [████████████████████] 100% left (resets 11:22 PM on 6 Oct) │
╰───────────────────────────────────────────────────────────────────────────────────────────╯`

	q := parseCodexQuota(status)
	if q == nil {
		t.Fatal("parseCodexQuota returned nil for real status output")
	}
	if q.Account != "019f9883-1234-5678-9abc-def012345678" {
		t.Fatalf("Account = %q, want 019f9883-1234-5678-9abc-def012345678", q.Account)
	}
	if q.Plan != "Plus" {
		t.Fatalf("Plan = %q, want Plus", q.Plan)
	}
	if q.DefaultModel != "GPT-Reserve (reasoning medium, summaries auto)" {
		t.Fatalf("DefaultModel = %q, want 'GPT-Reserve (reasoning medium, summaries auto)'", q.DefaultModel)
	}
	if q.FiveHourRemain == nil || *q.FiveHourRemain != 0.0 {
		t.Fatalf("FiveHourRemain = %v, want 0.0", q.FiveHourRemain)
	}
	if q.FiveHourResetAt == nil {
		t.Fatal("expected FiveHourResetAt to be set")
	}
	if q.WeeklyRemain == nil || *q.WeeklyRemain != 0.16 {
		t.Fatalf("WeeklyRemain = %v, want 0.16", q.WeeklyRemain)
	}
	if q.WeeklyResetAt == nil {
		t.Fatal("expected WeeklyResetAt to be set")
	}
}

func TestParseCodexQuotaFallbackUnknownWhenNoAuth(t *testing.T) {
	t.Setenv("CODEX_AUTH_PATH", filepath.Join(t.TempDir(), "nonexistent_auth.json"))

	status := `
╭───────────────────────────────────────────────────────────────────────────────────────────╮
│  Account:                     Plus                                                        │
│  Model:                       GPT-Reserve (reasoning medium, summaries auto)              │
│  Weekly limit:                [████████████░░░░░░░░] 60% left (resets 7:43 AM on 4 Oct)   │
╰───────────────────────────────────────────────────────────────────────────────────────────╯`

	q := parseCodexQuota(status)
	if q == nil {
		t.Fatal("parseCodexQuota returned nil")
	}
	if q.Account != "unknown" {
		t.Fatalf("Account = %q, want unknown", q.Account)
	}
	if q.Plan != "Plus" {
		t.Fatalf("Plan = %q, want Plus", q.Plan)
	}
}

func TestReadCodexAccountID(t *testing.T) {
	dir := t.TempDir()

	// 1. Valid auth.json with account_id
	validAuthPath := filepath.Join(dir, "valid_auth.json")
	if err := os.WriteFile(validAuthPath, []byte(`{"tokens":{"account_id":"acc-12345"}}`), 0644); err != nil {
		t.Fatal(err)
	}
	t.Setenv("CODEX_AUTH_PATH", validAuthPath)
	if got := readCodexAccountID(); got != "acc-12345" {
		t.Fatalf("readCodexAccountID() = %q, want acc-12345", got)
	}

	// 2. Auth.json missing account_id
	emptyAuthPath := filepath.Join(dir, "empty_auth.json")
	if err := os.WriteFile(emptyAuthPath, []byte(`{"tokens":{"account_id":""}}`), 0644); err != nil {
		t.Fatal(err)
	}
	t.Setenv("CODEX_AUTH_PATH", emptyAuthPath)
	if got := readCodexAccountID(); got != "unknown" {
		t.Fatalf("readCodexAccountID() = %q, want unknown", got)
	}

	// 3. Invalid JSON
	invalidAuthPath := filepath.Join(dir, "invalid.json")
	if err := os.WriteFile(invalidAuthPath, []byte(`not json`), 0644); err != nil {
		t.Fatal(err)
	}
	t.Setenv("CODEX_AUTH_PATH", invalidAuthPath)
	if got := readCodexAccountID(); got != "unknown" {
		t.Fatalf("readCodexAccountID() = %q, want unknown", got)
	}

	// 4. Nonexistent file
	t.Setenv("CODEX_AUTH_PATH", filepath.Join(dir, "nonexistent.json"))
	if got := readCodexAccountID(); got != "unknown" {
		t.Fatalf("readCodexAccountID() = %q, want unknown", got)
	}
}

func TestParseCodexResetsTimestamp(t *testing.T) {
	cases := []struct {
		name  string
		input string
	}{
		{"24h time only", "12:48"},
		{"24h date and time", "11:28 on 7 Sep"},
		{"24h single digit hour and day", "3:08 on 2 Mar"},
		{"12h AM with date", "12:08 AM on 30 Sep"},
		{"12h AM single digit hour with date", "7:43 AM on 4 Oct"},
		{"12h PM with date", "11:22 PM on 6 Oct"},
		{"12h time only AM", "12:08 AM"},
		{"12h time only PM", "7:43 PM"},
	}

	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			ts := parseCodexResetsTimestamp(c.input)
			if ts == nil {
				t.Fatalf("parseCodexResetsTimestamp(%q) = nil, want a valid timestamp", c.input)
			}
		})
	}

	if ts := parseCodexResetsTimestamp(""); ts != nil {
		t.Fatalf("parseCodexResetsTimestamp(\"\") = %v, want nil", *ts)
	}
	if ts := parseCodexResetsTimestamp("invalid timestamp"); ts != nil {
		t.Fatalf("parseCodexResetsTimestamp(%q) = %v, want nil", "invalid timestamp", *ts)
	}
}

func TestAgentQuotas(t *testing.T) {
	// Set up mock bin directory in PATH
	wd, err := os.Getwd()
	if err != nil {
		t.Fatalf("failed to get working dir: %v", err)
	}
	// The path to mock bin directories
	mockAgyBinDir := filepath.Clean(filepath.Join(wd, "../tests/mocks/bin/agy"))
	mockClaudeBinDir := filepath.Clean(filepath.Join(wd, "../tests/mocks/bin/claude"))
	mockCodexBinDir := filepath.Clean(filepath.Join(wd, "../tests/mocks/bin/codex"))
	mockCodexAuthPath := filepath.Clean(filepath.Join(wd, "../tests/mocks/tmux/codex/auth.json"))
	t.Setenv("CODEX_AUTH_PATH", mockCodexAuthPath)
	originalPath := os.Getenv("PATH")
	err = os.Setenv("PATH", mockAgyBinDir+":"+mockClaudeBinDir+":"+mockCodexBinDir+":"+originalPath)
	if err != nil {
		t.Fatalf("failed to set PATH: %v", err)
	}
	defer os.Setenv("PATH", originalPath)

	// Set up websocket server to capture messages sent by client
	var upgrader = websocket.Upgrader{}
	quotaUpdates := make(chan *Message, 10)

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			t.Logf("upgrade failed: %v", err)
			return
		}
		defer conn.Close()

		for {
			_, message, err := conn.ReadMessage()
			if err != nil {
				break
			}
			var msg Message
			if err := json.Unmarshal(message, &msg); err == nil {
				if msg.Method == "quota.update" {
					quotaUpdates <- &msg
				}
			}
		}
	}))
	defer server.Close()

	// Convert http:// to ws://
	wsURL := strings.Replace(server.URL, "http://", "ws://", 1)

	// Initialize runner client
	client := NewClient(wsURL, "test-token")
	err = client.connect()
	if err != nil {
		t.Fatalf("failed to connect client: %v", err)
	}
	defer client.Stop()

	// 1. Fetch Agi/Agy Quota
	t.Run("AgyQuota", func(t *testing.T) {
		go fetchAgyQuota(client, "AUTO")

		select {
		case msg := <-quotaUpdates:
			if msg.Method != "quota.update" {
				t.Fatalf("expected quota.update event, got %s", msg.Method)
			}
			var payload struct {
				Agent string         `json:"agent"`
				Quota map[string]any `json:"quota"`
			}
			if err := json.Unmarshal(msg.Payload, &payload); err != nil {
				t.Fatalf("failed to unmarshal payload: %v", err)
			}
			if payload.Agent != "agy" {
				t.Fatalf("expected agent agy, got %s", payload.Agent)
			}
			account, _ := payload.Quota["Account"].(string)
			if account != "arondo@gmail.com" {
				t.Fatalf("expected account arondo@gmail.com, got %s", account)
			}
			plan, _ := payload.Quota["Plan"].(string)
			if plan != "" {
				t.Fatalf("expected no plan in latest usage output, got %s", plan)
			}
		case <-time.After(35 * time.Second):
			t.Fatal("timed out waiting for agy quota.update")
		}
	})

	// 2. Fetch Claude Quota
	t.Run("ClaudeQuota", func(t *testing.T) {
		go fetchClaudeQuota(client, "AUTO")

		select {
		case msg := <-quotaUpdates:
			if msg.Method != "quota.update" {
				t.Fatalf("expected quota.update event, got %s", msg.Method)
			}
			var payload struct {
				Agent string         `json:"agent"`
				Quota map[string]any `json:"quota"`
			}
			if err := json.Unmarshal(msg.Payload, &payload); err != nil {
				t.Fatalf("failed to unmarshal payload: %v", err)
			}
			if payload.Agent != "claude" {
				t.Fatalf("expected agent claude, got %s", payload.Agent)
			}
			account, _ := payload.Quota["Account"].(string)
			if account != "arondo@gmail.com" {
				t.Fatalf("expected account arondo@gmail.com, got %s", account)
			}
			plan, _ := payload.Quota["Plan"].(string)
			if plan != "Claude Pro account" {
				t.Fatalf("expected plan Claude Pro account, got %s", plan)
			}
		case <-time.After(35 * time.Second):
			t.Fatal("timed out waiting for claude quota.update")
		}
	})

	// 3. Fetch Codex Quota
	t.Run("CodexQuota", func(t *testing.T) {
		client.SetLlmAvailable(false)
		go fetchCodexQuota(client, "AUTO")

		select {
		case msg := <-quotaUpdates:
			if msg.Method != "quota.update" {
				t.Fatalf("expected quota.update event, got %s", msg.Method)
			}
			var payload struct {
				Agent string         `json:"agent"`
				Quota map[string]any `json:"quota"`
			}
			if err := json.Unmarshal(msg.Payload, &payload); err != nil {
				t.Fatalf("failed to unmarshal payload: %v", err)
			}
			if payload.Agent != "codex" {
				t.Fatalf("expected agent codex, got %s", payload.Agent)
			}
			account, _ := payload.Quota["Account"].(string)
			if account != "019f9883-1234-5678-9abc-def012345678" {
				t.Fatalf("expected account 019f9883-1234-5678-9abc-def012345678, got %s", account)
			}
			plan, _ := payload.Quota["Plan"].(string)
			if plan != "unknown" {
				t.Fatalf("expected plan unknown when absent from status, got %s", plan)
			}
			weeklyRemain, _ := payload.Quota["WeeklyRemain"].(float64)
			if weeklyRemain != 1 {
				t.Fatalf("expected WeeklyRemain 1.0, got %v", weeklyRemain)
			}
			fiveHourRemain, _ := payload.Quota["FiveHourRemain"].(float64)
			if fiveHourRemain < 0.99 || fiveHourRemain > 1.01 {
				t.Fatalf("expected FiveHourRemain ~1.0, got %v", fiveHourRemain)
			}
			if payload.Quota["FiveHourResetAt"] == nil || payload.Quota["WeeklyResetAt"] == nil {
				t.Fatal("expected both Codex reset timestamps")
			}
		case <-time.After(35 * time.Second):
			t.Fatal("timed out waiting for codex quota.update")
		}
	})

	// 4. Test interactiveLlmQuotaLoop with mock server
	t.Run("InteractiveLlmQuotaLoop", func(t *testing.T) {
		expectedAccountID := readCodexAccountID()
		llmServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			conn, err := upgrader.Upgrade(w, r, nil)
			if err != nil {
				return
			}
			defer conn.Close()

			for {
				_, message, err := conn.ReadMessage()
				if err != nil {
					break
				}
				var msg Message
				if err := json.Unmarshal(message, &msg); err != nil {
					continue
				}
				if msg.Type == TypeRequest && msg.Method == "quota.interactiveStep" {
					var payload struct {
						Agent     string `json:"agent"`
						Step      int    `json:"step"`
						PaneText  string `json:"paneText"`
						AccountID string `json:"accountId"`
					}
					_ = json.Unmarshal(msg.Payload, &payload)
					if payload.Agent != "codex" || payload.AccountID != expectedAccountID {
						t.Errorf("unexpected quota identity: agent=%q accountId=%q, want codex and %q", payload.Agent, payload.AccountID, expectedAccountID)
					}
					if payload.Step == 1 {
						// Step 1: Request Enter
						resp, _ := NewResponse(msg.ID, map[string]any{
							"ok": true,
							"decision": map[string]any{
								"status":     "need_action",
								"keysToSend": "\n",
								"delayMs":    50,
								"reason":     "Dismissing prompt",
							},
						})
						respData, _ := json.Marshal(resp)
						_ = conn.WriteMessage(websocket.TextMessage, respData)
					} else {
						// Step 2: Quota extracted
						resp, _ := NewResponse(msg.ID, map[string]any{
							"ok": true,
							"decision": map[string]any{
								"status": "quota_extracted",
								"reason": "Quota extracted successfully",
							},
						})
						respData, _ := json.Marshal(resp)
						_ = conn.WriteMessage(websocket.TextMessage, respData)
					}
				}
			}
		}))
		defer llmServer.Close()

		llmWsURL := strings.Replace(llmServer.URL, "http://", "ws://", 1)
		llmClient := NewClient(llmWsURL, "test-token")
		if err := llmClient.connect(); err != nil {
			t.Fatalf("failed to connect llm client: %v", err)
		}
		go llmClient.readLoop()
		defer llmClient.Stop()

		// Case A: LLM not available -> returns false immediately
		llmClient.SetLlmAvailable(false)
		if interactiveLlmQuotaLoop(llmClient, "dummy", "non-existent-session") {
			t.Fatal("expected false when LLM is not available")
		}

		// Case B: LLM available -> starts dummy session and succeeds
		llmClient.SetLlmAvailable(true)
		dummySession := tmuxSessionName("test_llm")
		_ = run("tmux", "kill-session", "-t", dummySession)
		if err := run("tmux", "new-session", "-d", "-s", dummySession, "sleep 30"); err != nil {
			t.Fatalf("failed to create dummy tmux session: %v", err)
		}
		defer run("tmux", "kill-session", "-t", dummySession) //nolint

		ok := interactiveLlmQuotaLoop(llmClient, "codex", dummySession)
		if !ok {
			t.Fatal("expected interactiveLlmQuotaLoop to succeed")
		}
	})
}
