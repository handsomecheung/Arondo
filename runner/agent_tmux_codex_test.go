package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestParseCodexQuotaTabbedStatus(t *testing.T) {
	raw, err := os.ReadFile(filepath.Join("..", "tests", "mocks", "tmux", "codex", "arondo-codex-status-v178.txt"))
	if err != nil {
		t.Fatal(err)
	}
	status := strings.NewReplacer("__resets_5h__", "7:51 PM", "__resets_weekly__", "2:51 PM on 25 Dec").Replace(string(raw))
	for _, authenticated := range []bool{true, false} {
		name := "authenticated"
		account := "019f9883-1234-5678-9abc-def012345678"
		authPath := filepath.Join("..", "tests", "mocks", "tmux", "codex", "auth.json")
		if !authenticated {
			name = "missing-auth"
			account = "unknown"
			authPath = filepath.Join(t.TempDir(), "missing.json")
		}
		t.Run(name, func(t *testing.T) {
			t.Setenv("CODEX_AUTH_PATH", authPath)
			q := parseCodexQuota(status)
			if q == nil {
				t.Fatal("visible quota without Account must be parsed")
			}
			if q.Account != account || q.Plan != "unknown" {
				t.Fatalf("identity = %q / %q, want %q / unknown", q.Account, q.Plan, account)
			}
			if q.DefaultModel != "GPT-6-Sol (reasoning medium)" {
				t.Fatalf("unexpected model: %q", q.DefaultModel)
			}
			if q.FiveHourRemain == nil || *q.FiveHourRemain != 1 || q.WeeklyRemain == nil || *q.WeeklyRemain != 1 {
				t.Fatalf("expected both remaining ratios to be 1: %+v", q)
			}
			if q.FiveHourResetAt == nil || q.WeeklyResetAt == nil {
				t.Fatal("expected both reset timestamps")
			}
		})
	}
}

func TestParseCodexQuotaPartialAndMissingLimits(t *testing.T) {
	t.Setenv("CODEX_AUTH_PATH", filepath.Join(t.TempDir(), "missing.json"))
	for _, tc := range []struct {
		name   string
		status string
		hour   bool
		week   bool
	}{
		{"hour-only", "Model: GPT-6-Sol\n5h limit: [░░] 0% left", true, false},
		{"week-only", "Model: GPT-6-Sol\nWeekly limit: [░░] 0% left", false, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			q := parseCodexQuota(tc.status)
			if q == nil || q.Account != "unknown" || q.Plan != "unknown" {
				t.Fatalf("expected quota with unknown identity: %+v", q)
			}
			if (q.FiveHourRemain != nil) != tc.hour || (q.WeeklyRemain != nil) != tc.week {
				t.Fatalf("unexpected quota windows: %+v", q)
			}
			if (tc.hour && *q.FiveHourRemain != 0) || (tc.week && *q.WeeklyRemain != 0) {
				t.Fatal("zero remaining must be preserved")
			}
			if q.FiveHourResetAt != nil || q.WeeklyResetAt != nil {
				t.Fatal("missing reset times must stay unknown")
			}
		})
	}
	for _, status := range []string{
		"", "Do you trust the contents of this directory?",
		"Server: Local background server\nModel: GPT-6-Sol",
		"Luna Reserve Weekly limit: [██] 100% left",
		"Weekly limit: loading...",
	} {
		if q := parseCodexQuota(status); q != nil {
			t.Fatalf("screen without primary quota must not be accepted: %q => %+v", status, q)
		}
	}
}
