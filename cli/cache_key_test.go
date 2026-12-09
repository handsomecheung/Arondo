package main

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

func attachmentDigestEntry(t *testing.T, name, content string) string {
	t.Helper()
	digest := sha256.Sum256([]byte(content))
	return hex.EncodeToString(digest[:]) + ":" + name
}

func TestAttachmentCacheKey(t *testing.T) {
	report := attachmentDigestEntry(t, "report.txt", "report")
	notes := attachmentDigestEntry(t, "notes.txt", "notes")

	base := attachmentCacheKey("Do work", []string{report})
	if len(base) != 64 {
		t.Fatalf("expected a sha256 hex key, got %q", base)
	}
	if got := attachmentCacheKey("Do work", []string{attachmentDigestEntry(t, "report.txt", "report")}); got != base {
		t.Fatalf("identical prompt and content must produce the same key: %s != %s", got, base)
	}
	// The runner-side upload path is not part of the key, so surrounding
	// whitespace in the prompt is normalized the same way the server does.
	if got := attachmentCacheKey("  Do work\n", []string{report}); got != base {
		t.Fatalf("prompt whitespace must be normalized: %s != %s", got, base)
	}
	if got := attachmentCacheKey("Do other work", []string{report}); got == base {
		t.Fatal("different prompts must produce different keys")
	}
	if got := attachmentCacheKey("Do work", []string{notes}); got == base {
		t.Fatal("different attachment contents must produce different keys")
	}
	if got := attachmentCacheKey("Do work", []string{report, notes}); got == base {
		t.Fatal("different attachment sets must produce different keys")
	}
}

func TestAttachmentCacheKeyCannotBeForgedBySeparators(t *testing.T) {
	// Length-prefixed fields must keep a prompt/attachment boundary from
	// shifting without changing the key.
	a := attachmentCacheKey("a", []string{"b:c"})
	b := attachmentCacheKey("a\000b", []string{"c"})
	if a == b {
		t.Fatal("ambiguous field boundaries must not collide")
	}
}

func TestSendWithCacheAndAttachmentSendsContentAddressedKey(t *testing.T) {
	var payloads []map[string]any
	uploads := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/runners":
			_ = json.NewEncoder(w).Encode([]map[string]any{})
		case "/api/upload":
			// Every upload lands in a fresh runner-side temp directory, so the
			// prompt path differs on each run.
			uploads++
			_ = json.NewEncoder(w).Encode(map[string]any{
				"runnerId": "auto-runner",
				"path":     fmt.Sprintf("/runner/tmp/arondo-upload-%d/report.txt", uploads),
			})
		case "/api/sessions":
			var payload map[string]any
			if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
				t.Error(err)
			}
			payloads = append(payloads, payload)
			_ = json.NewEncoder(w).Encode(map[string]any{
				"id":     "automation-session",
				"status": "done",
			})
		case "/api/sessions/automation-session":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"id":     "automation-session",
				"status": "done",
			})
		case "/api/messages":
			_ = json.NewEncoder(w).Encode([]map[string]any{})
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()

	attachment := filepath.Join(t.TempDir(), "report.txt")
	runSend := func(content string) error {
		if err := os.WriteFile(attachment, []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
		return run([]string{
			"send",
			"--server", server.URL,
			"--client-token", "secret",
			"--automation",
			"--once",
			"--cache", "on",
			"--attach", attachment,
			"--poll-interval", "0.01",
			"Do work",
		})
	}

	if err := runSend("report"); err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if err := runSend("report"); err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if err := runSend("changed"); err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(payloads) != 3 {
		t.Fatalf("expected 3 session payloads, got %d", len(payloads))
	}

	first, _ := payloads[0]["cacheKey"].(string)
	second, _ := payloads[1]["cacheKey"].(string)
	third, _ := payloads[2]["cacheKey"].(string)
	if len(first) != 64 || len(second) != 64 || len(third) != 64 {
		t.Fatalf("expected sha256 cache keys, got %q / %q / %q", first, second, third)
	}
	if first != second {
		t.Fatalf("same prompt and file content must reuse the key: %s != %s", first, second)
	}
	if first == third {
		t.Fatalf("changed file content must produce a new key: %s", first)
	}
	expected := attachmentCacheKey("Do work", []string{attachmentDigestEntry(t, "report.txt", "report")})
	if first != expected {
		t.Fatalf("cache key does not fingerprint the file content: %s != %s", first, expected)
	}
	for _, key := range []string{"repoPath", "noProject"} {
		if _, found := payloads[0][key]; found {
			t.Fatalf("automation payload must omit %s", key)
		}
	}
}
