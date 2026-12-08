package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestRenderQuotaBarUsesBlocksAndPercentage(t *testing.T) {
	got := renderQuotaBar(0.5)
	if !strings.Contains(got, "█") || !strings.Contains(got, "░") {
		t.Fatalf("bar is missing block characters: %q", got)
	}
	if !strings.Contains(got, "50%") {
		t.Fatalf("bar is missing the percentage: %q", got)
	}
	if strings.Count(got, "█") != quotaBarWidth/2 {
		t.Fatalf("unexpected fill width: %q", got)
	}
}

func TestRenderQuotaBarClampsOutOfRangeValues(t *testing.T) {
	if got := renderQuotaBar(-1); !strings.Contains(got, "0%") || strings.Contains(got, "█") {
		t.Fatalf("negative quota was not clamped: %q", got)
	}
	if got := renderQuotaBar(2); !strings.Contains(got, "100%") || strings.Contains(got, "░") {
		t.Fatalf("quota above 1 was not clamped: %q", got)
	}
}

func TestQuotaMetricsForKeepsKnownOrderAndAddsUnknownKeys(t *testing.T) {
	quota := map[string]any{
		"WeekRemain":   0.5,
		"HourRemain":   0.5,
		"CustomRemain": 0.5,
	}
	metrics := quotaMetricsFor(quota)
	var labels []string
	for _, metric := range metrics {
		labels = append(labels, metric.label)
	}
	want := []string{"Hour", "Week", "Custom"}
	if strings.Join(labels, ",") != strings.Join(want, ",") {
		t.Fatalf("metrics = %v, want %v", labels, want)
	}
}

func TestFormatQuotaResetUsesRelativeTimeForNearWindows(t *testing.T) {
	got := formatQuotaReset(float64(time.Now().Add(90 * time.Minute).Unix()))
	if !strings.HasPrefix(got, "resets in ") {
		t.Fatalf("reset time is not relative: %q", got)
	}
	if !strings.Contains(got, "hour") || !strings.Contains(got, "minute") {
		t.Fatalf("unexpected short duration: %q", got)
	}
}

func TestGetQuotaPlainRendersBarsAndJsonKeepsNumbers(t *testing.T) {
	resetAt := time.Now().Add(3 * time.Hour).Unix()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/runners":
			_ = json.NewEncoder(w).Encode([]map[string]any{
				{"id": "runner-1", "hostname": "box-1", "connected": true},
			})
		case "/api/agents/info":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"claude": map[string]any{
					"Plan":        "Pro",
					"HourRemain":  0.25,
					"HourResetAt": resetAt,
				},
			})
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()
	c := &client{server: server.URL, token: "token-xyz", http: server.Client()}

	plain := captureStdout(t, func() error {
		return getQuota(c, quotaArguments{server: server.URL, token: "token-xyz", output: "plain"})
	})
	for _, want := range []string{"runner: box-1 (runner-1) [connected]", "claude", "Hour", "█", "25%", "resets in"} {
		if !strings.Contains(plain, want) {
			t.Fatalf("plain output missing %q:\n%s", want, plain)
		}
	}
	if strings.Contains(plain, "HourRemain") {
		t.Fatalf("plain output leaked the raw key name:\n%s", plain)
	}

	jsonOutput := captureStdout(t, func() error {
		return getQuota(c, quotaArguments{server: server.URL, token: "token-xyz", output: "json"})
	})
	var reports []struct {
		Quotas map[string]map[string]any `json:"quotas"`
	}
	if err := json.Unmarshal([]byte(jsonOutput), &reports); err != nil {
		t.Fatalf("invalid JSON output: %v\n%s", err, jsonOutput)
	}
	if reports[0].Quotas["claude"]["HourRemain"] != 0.25 {
		t.Fatalf("JSON output did not keep the numeric ratio: %#v", reports[0].Quotas)
	}
	if strings.Contains(jsonOutput, "█") {
		t.Fatalf("JSON output contains progress bar characters:\n%s", jsonOutput)
	}
}

func TestGetRunnersPlainOutputSummarizesAndRelativizesTime(t *testing.T) {
	seenAt := time.Now().Add(-2 * time.Hour).UnixMilli()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode([]map[string]any{
			{"id": "runner-1", "name": "box", "hostname": "box-host", "connected": true, "lastSeenAt": seenAt},
			{"id": "runner-2", "name": "old", "hostname": "old-host", "connected": false, "lastSeenAt": seenAt},
		})
	}))
	defer server.Close()
	c := &client{server: server.URL, token: "token-xyz", http: server.Client()}

	plain := captureStdout(t, func() error {
		return getRunners(c, getRunnersArguments{server: server.URL, token: "token-xyz", output: "plain"})
	})
	for _, want := range []string{"2 runner(s): 1 connected, 1 offline", "runner: box (runner-1) [connected]", "last seen: 2 hours ago"} {
		if !strings.Contains(plain, want) {
			t.Fatalf("plain output missing %q:\n%s", want, plain)
		}
	}
}
