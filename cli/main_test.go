package main

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestPollDetachedAgentUntilDoneReturnsDetachedRunAndResult(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/messages" {
			t.Fatalf("unexpected path: %s", r.URL.Path)
		}
		if r.URL.Query().Get("sessionId") != "session-1" {
			t.Fatalf("unexpected session ID: %s", r.URL.Query().Get("sessionId"))
		}
		_ = json.NewEncoder(w).Encode([]message{
			{ID: "run-1", Type: "detached-agent-run"},
			{ID: "return-1", Type: "detached-agent-return", ParentID: "run-1", Role: "agent"},
		})
	}))
	defer server.Close()

	run, returned, err := pollDetachedAgentUntilDone(&client{server: server.URL, http: server.Client()}, "session-1", "run-1", time.Millisecond, time.Second)
	if err != nil {
		t.Fatal(err)
	}
	if run.ID != "run-1" || returned.ID != "return-1" {
		t.Fatalf("unexpected result: run=%#v returned=%#v", run, returned)
	}
}

func TestConversationMessagesExcludesDetachedAgentAndTodoMessages(t *testing.T) {
	messages, err := (&client{}).conversationMessages("session-1", []message{
		{ID: "user-1", Type: "chat-user", Role: "user"},
		{ID: "run-1", Type: "detached-agent-run", Role: "system"},
		{ID: "return-1", Type: "detached-agent-return", Role: "agent"},
		{ID: "todo-1", Type: "user-todo", Role: "user"},
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(messages) != 1 || messages[0].ID != "user-1" {
		t.Fatalf("unexpected conversation messages: %#v", messages)
	}
}

func TestParseArgsOutputHtml(t *testing.T) {
	args, err := parseArgs([]string{"--server", "http://localhost", "--client-token", "secret", "--automation", "--output", "html", "Do work"}, cliConfig{})
	if err != nil {
		t.Fatal(err)
	}
	if args.output != "html" {
		t.Fatalf("expected output html, got %q", args.output)
	}

	_, err = parseArgs([]string{"--server", "http://localhost", "--client-token", "secret", "--automation", "--output", "invalid", "Do work"}, cliConfig{})
	if err == nil || err.Error() != "--output must be plain, json, or html" {
		t.Fatalf("unexpected error: %v", err)
	}
}

func TestRenderedHTML(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/sessions/sess-1/html" {
			_ = json.NewEncoder(w).Encode(map[string]any{
				"html": "<!--arondo-agent-output-html-v4--><p>Rendered <strong>content</strong></p>",
			})
			return
		}
		http.NotFound(w, r)
	}))
	defer server.Close()

	c := &client{server: server.URL, token: "secret", http: server.Client()}
	html, err := c.renderedHTML("sess-1", "")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	expected := "<p>Rendered <strong>content</strong></p>"
	if html != expected {
		t.Fatalf("expected %q, got %q", expected, html)
	}
}

func TestParseArgs(t *testing.T) {
	args, err := parseArgs([]string{"--server=https://arondo.example/", "--client-token", "secret", "--automation", "--agent", "codex", "--confirmation", "auto", "--poll-interval=0.5", "--timeout", "12", "Do work"}, cliConfig{})
	if err != nil {
		t.Fatal(err)
	}
	if args.server != "https://arondo.example/" || args.token != "secret" || !args.automation || args.agentType != "codex" || args.confirmation != "auto" || args.pollInterval != 0.5 || args.timeout != 12 || args.prompt != "Do work" {
		t.Fatalf("unexpected arguments: %#v", args)
	}
}

func TestParseArgsFreeModelsFirst(t *testing.T) {
	args, err := parseArgs([]string{"--server", "http://localhost", "--client-token", "secret", "--free-first", "Do work"}, cliConfig{})
	if err != nil {
		t.Fatal(err)
	}
	if !args.freeModelsFirst {
		t.Fatalf("expected free-first to be enabled, got %#v", args)
	}

	_, err = parseArgs([]string{"--server", "http://localhost", "--client-token", "secret", "--session-id", "s1", "--free-first", "Do work"}, cliConfig{})
	if err == nil || err.Error() != "--free-first can only be used when creating a new session" {
		t.Fatalf("unexpected error: %v", err)
	}

	_, err = parseArgs([]string{"--server", "http://localhost", "--client-token", "secret", "--resume", "--free-first", "Do work"}, cliConfig{})
	if err == nil || err.Error() != "--free-first can only be used when creating a new session" {
		t.Fatalf("unexpected error: %v", err)
	}
}

func TestParseArgsCostFirst(t *testing.T) {
	args, err := parseArgs([]string{"--server", "http://localhost", "--client-token", "secret", "--cost-first", "Do work"}, cliConfig{})
	if err != nil {
		t.Fatal(err)
	}
	if !args.costFirst {
		t.Fatalf("expected cost-first to be enabled, got %#v", args)
	}

	_, err = parseArgs([]string{"--server", "http://localhost", "--client-token", "secret", "--session-id", "s1", "--cost-first", "Do work"}, cliConfig{})
	if err == nil || err.Error() != "--cost-first can only be used when creating a new session" {
		t.Fatalf("unexpected error: %v", err)
	}

	_, err = parseArgs([]string{"--server", "http://localhost", "--client-token", "secret", "--resume", "--cost-first", "Do work"}, cliConfig{})
	if err == nil || err.Error() != "--cost-first can only be used when creating a new session" {
		t.Fatalf("unexpected error: %v", err)
	}
}

func TestParseArgsNoProject(t *testing.T) {
	args, err := parseArgs([]string{"--server", "http://localhost", "--client-token", "secret", "--no-path", "Answer this"}, cliConfig{})
	if err != nil {
		t.Fatal(err)
	}
	if !args.noProject || args.repoPath != "" {
		t.Fatalf("expected --no-path without a repository path, got %#v", args)
	}
}

func TestParseArgsRejectsInvalidCombinations(t *testing.T) {
	_, err := parseArgs([]string{"--server", "http://localhost", "--client-token", "secret", "--resume", "--no-path", "message"}, cliConfig{})
	if err == nil || err.Error() != "--resume cannot be used with --no-path" {
		t.Fatalf("unexpected error: %v", err)
	}

	_, err = parseArgs([]string{"--server", "http://localhost", "--client-token", "secret", "--session-id", "s1", "--no-path", "message"}, cliConfig{})
	if err == nil || err.Error() != "--session-id cannot be used with --no-path" {
		t.Fatalf("unexpected error: %v", err)
	}

	_, err = parseArgs([]string{"--server", "http://localhost", "--client-token", "secret", "--once", "message"}, cliConfig{})
	if err == nil || err.Error() != "--once can only be used with --automation" {
		t.Fatalf("unexpected error: %v", err)
	}

	_, err = parseArgs([]string{"--server", "http://localhost", "--client-token", "secret", "--session-id", "s1", "--once", "message"}, cliConfig{})
	if err == nil || err.Error() != "--once can only be used with --automation" {
		t.Fatalf("unexpected error: %v", err)
	}
}

func TestParseArgsOnce(t *testing.T) {
	args, err := parseArgs([]string{"--server", "http://localhost", "--client-token", "secret", "--automation", "--once", "Do work"}, cliConfig{})
	if err != nil {
		t.Fatal(err)
	}
	if !args.automation || !args.once {
		t.Fatalf("expected automation and once to be true, got automation=%v once=%v", args.automation, args.once)
	}

	// Test with --cache on
	argsCache, err := parseArgs([]string{"--server", "http://localhost", "--client-token", "secret", "--automation", "--once", "--cache", "on", "Do work"}, cliConfig{})
	if err != nil {
		t.Fatal(err)
	}
	if argsCache.cache != "on" {
		t.Fatalf("expected cache to be 'on', got %v", argsCache.cache)
	}

	// Test rejecting --cache without --once
	_, err = parseArgs([]string{"--server", "http://localhost", "--client-token", "secret", "--automation", "--cache", "on", "Do work"}, cliConfig{})
	if err == nil || err.Error() != "--cache can only be used with --once" {
		t.Fatalf("unexpected error for --cache without --once: %v", err)
	}

	// Test rejecting invalid --cache value
	_, err = parseArgs([]string{"--server", "http://localhost", "--client-token", "secret", "--automation", "--once", "--cache", "invalid", "Do work"}, cliConfig{})
	if err == nil || err.Error() != "--cache must be on or off" {
		t.Fatalf("unexpected error for invalid --cache: %v", err)
	}
}

func TestParseArgsRejectsNonFiniteDurations(t *testing.T) {
	_, err := parseArgs([]string{"--server", "http://localhost", "--client-token", "secret", "--timeout", "NaN", "message"}, cliConfig{})
	if err == nil || err.Error() != "--timeout must be a non-negative number" {
		t.Fatalf("unexpected error: %v", err)
	}
}

func TestParseArgsRejectsInvalidConfirmation(t *testing.T) {
	_, err := parseArgs([]string{"--server", "http://localhost", "--client-token", "secret", "--confirmation", "later", "message"}, cliConfig{})
	if err == nil || err.Error() != "--confirmation must be auto, draft, or force" {
		t.Fatalf("unexpected error: %v", err)
	}
}

func TestParseArgsRejectsDeprecatedForce(t *testing.T) {
	_, err := parseArgs([]string{"--server", "http://localhost", "--client-token", "secret", "--force", "message"}, cliConfig{})
	if err == nil || err.Error() != "--force has been replaced by --confirmation force" {
		t.Fatalf("unexpected error: %v", err)
	}
}

func TestParseArgsReturnsHelp(t *testing.T) {
	_, err := parseArgs([]string{"--help"}, cliConfig{})
	if !errors.Is(err, errHelp) {
		t.Fatalf("expected help error, got %v", err)
	}
}

func TestParseListAgentsArgs(t *testing.T) {
	args, err := parseListAgentsArgs([]string{"--server=https://arondo.example/", "--client-token", "secret", "--runner-id", "runner-1"}, cliConfig{})
	if err != nil {
		t.Fatal(err)
	}
	if args.server != "https://arondo.example/" || args.token != "secret" || args.runnerID != "runner-1" {
		t.Fatalf("unexpected arguments: %#v", args)
	}
}

func TestParseListAgentsArgsRejectsMessage(t *testing.T) {
	_, err := parseListAgentsArgs([]string{"--server", "http://localhost", "--client-token", "secret", "message"}, cliConfig{})
	if err == nil || err.Error() != "unexpected argument: message" {
		t.Fatalf("unexpected error: %v", err)
	}
}

func TestParseListAgentsArgsReturnsHelp(t *testing.T) {
	_, err := parseListAgentsArgs([]string{"--help"}, cliConfig{})
	if !errors.Is(err, errHelp) {
		t.Fatalf("expected help error, got %v", err)
	}
}

func TestParseQuotaArgs(t *testing.T) {
	args, err := parseQuotaArgs([]string{"--server=https://arondo.example/", "--client-token", "secret"}, cliConfig{})
	if err != nil {
		t.Fatal(err)
	}
	if args.server != "https://arondo.example/" || args.token != "secret" {
		t.Fatalf("unexpected arguments: %#v", args)
	}
}

func TestParseQuotaArgsRejectsUnexpectedArgument(t *testing.T) {
	_, err := parseQuotaArgs([]string{"--server", "http://localhost", "--client-token", "secret", "message"}, cliConfig{})
	if err == nil || err.Error() != "unexpected argument: message" {
		t.Fatalf("unexpected error: %v", err)
	}
}

func TestParseQuotaArgsReturnsHelp(t *testing.T) {
	_, err := parseQuotaArgs([]string{"--help"}, cliConfig{})
	if !errors.Is(err, errHelp) {
		t.Fatalf("expected help error, got %v", err)
	}
}

func TestHumanReadableQuotaTimesFormatsAtFields(t *testing.T) {
	quota := map[string]any{
		"HourResetAt":    float64(1782923340),
		"WeeklyResetAt":  int64(1787806200000),
		"updatedAt":      "2026-06-30T12:30:00Z",
		"HourRemain":     float64(0.5),
		"notParseableAt": "unknown",
		"nested":         map[string]any{"OtherHourResetsAt": 1787221330},
	}

	got := humanReadableQuotaTimes(quota)

	assertQuotaTime(t, got["HourResetAt"], time.Unix(1782923340, 0))
	assertQuotaTime(t, got["WeeklyResetAt"], time.UnixMilli(1787806200000))
	assertQuotaTime(t, got["updatedAt"], time.Date(2026, 6, 30, 12, 30, 0, 0, time.UTC))
	if got["HourRemain"] != float64(0.5) {
		t.Fatalf("HourRemain changed: %#v", got["HourRemain"])
	}
	if got["notParseableAt"] != "unknown" {
		t.Fatalf("notParseableAt changed: %#v", got["notParseableAt"])
	}
	nested, ok := got["nested"].(map[string]any)
	if !ok {
		t.Fatalf("nested quota was not preserved: %#v", got["nested"])
	}
	assertQuotaTime(t, nested["OtherHourResetsAt"], time.Unix(1787221330, 0))
}

func assertQuotaTime(t *testing.T, got any, want time.Time) {
	t.Helper()
	expected := want.Local().Format("2006-01-02 15:04:05 MST")
	if got != expected {
		t.Fatalf("formatted time = %#v, want %q", got, expected)
	}
}

func TestAnalyzeAgentStatusReasons(t *testing.T) {
	disconnected := analyzeAgentStatus(runner{Connected: false, Agents: []string{"codex"}}, "codex", "codex", nil)
	if disconnected.Available || disconnected.Reason != "runner disconnected" {
		t.Fatalf("unexpected disconnected status: %#v", disconnected)
	}

	missing := analyzeAgentStatus(runner{Connected: true}, "codex", "codex", nil)
	if missing.Available || missing.Reason != `binary "codex" not found on runner PATH` {
		t.Fatalf("unexpected missing binary status: %#v", missing)
	}

	quotaLow := analyzeAgentStatus(runner{Connected: true, Agents: []string{"claude"}}, "claude", "claude", map[string]any{"HourRemain": 0.1})
	if quotaLow.Available || quotaLow.Reason != "hourly quota below 15%" {
		t.Fatalf("unexpected quota status: %#v", quotaLow)
	}

	codexLow := analyzeAgentStatus(runner{Connected: true, Agents: []string{"codex"}}, "codex", "codex", map[string]any{"FiveHourRemain": 0.1})
	if codexLow.Available || codexLow.Reason != "5-hour quota below 15%" {
		t.Fatalf("unexpected codex quota status: %#v", codexLow)
	}

	available := analyzeAgentStatus(runner{Connected: true, Agents: []string{"opencode"}}, "opencode", "opencode", nil)
	if !available.Available || available.Reason != "" {
		t.Fatalf("unexpected available status: %#v", available)
	}
}

func TestLoadConfig(t *testing.T) {
	config, err := loadConfig("testdata/arondo.json")
	if err != nil {
		t.Fatal(err)
	}
	if config.CLI.Server != "https://arondo.example" || config.CLI.ClientToken != "token value" {
		t.Fatalf("unexpected config: %#v", config)
	}
}

func TestParseArgsUsesConfigAndArgumentsOverrideIt(t *testing.T) {
	t.Setenv("ARONDO_SERVER", "")
	t.Setenv("ARONDO_CLIENT_TOKEN", "")
	config := cliConfig{}
	config.CLI.Server = "https://configured.example"
	config.CLI.ClientToken = "configured-token"

	args, err := parseArgs([]string{"--server", "https://argument.example", "message"}, config)
	if err != nil {
		t.Fatal(err)
	}
	if args.server != "https://argument.example" || args.token != "configured-token" {
		t.Fatalf("unexpected arguments: %#v", args)
	}
}

func TestParseArgsUsesEnvironmentVariablesAndArgumentsOverrideThem(t *testing.T) {
	t.Setenv("ARONDO_SERVER", "https://environment.example")
	t.Setenv("ARONDO_CLIENT_TOKEN", "environment-token")
	config := cliConfig{}
	config.CLI.Server = "https://configured.example"
	config.CLI.ClientToken = "configured-token"

	args, err := parseArgs([]string{"--client-token", "argument-token", "message"}, config)
	if err != nil {
		t.Fatal(err)
	}
	if args.server != "https://environment.example" || args.token != "argument-token" {
		t.Fatalf("unexpected arguments: %#v", args)
	}
}

func TestParseArgsRejectsLegacyTokenFlag(t *testing.T) {
	_, err := parseArgs([]string{"--server", "http://localhost", "--token", "secret", "message"}, cliConfig{})
	if err == nil || err.Error() != "unknown option: --token" {
		t.Fatalf("unexpected error: %v", err)
	}
}

func TestConfigDirUsesEnvironmentOverride(t *testing.T) {
	directory := t.TempDir()
	t.Setenv("ARONDO_CONFIG_DIR", directory)

	got, err := configDir()
	if err != nil {
		t.Fatal(err)
	}
	if got != directory {
		t.Fatalf("configDir() = %q, want %q", got, directory)
	}
}

func TestLoadConfigRejectsInvalidJSON(t *testing.T) {
	filePath := filepath.Join(t.TempDir(), "arondo.json")
	if err := os.WriteFile(filePath, []byte("not json"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := loadConfig(filePath); err == nil {
		t.Fatal("expected invalid JSON error")
	}
}

func TestWebsocketURL(t *testing.T) {
	tests := []struct {
		input string
		want  string
	}{
		{"http://localhost:3251", "ws://localhost:3251/ws"},
		{"https://arondo.example.com", "wss://arondo.example.com/ws"},
		{"http://localhost:3251/", "ws://localhost:3251/ws"},
		{"http://localhost:3251/ws", "ws://localhost:3251/ws"},
		{"https://arondo.example.com/subpath", "wss://arondo.example.com/subpath/ws"},
		{"ws://localhost:3251", "ws://localhost:3251/ws"},
		{"wss://localhost:3251", "wss://localhost:3251/ws"},
	}
	for _, tt := range tests {
		got, err := websocketURL(tt.input)
		if err != nil {
			t.Fatalf("websocketURL(%q) error: %v", tt.input, err)
		}
		if got != tt.want {
			t.Errorf("websocketURL(%q) = %q, want %q", tt.input, got, tt.want)
		}
	}
}

func writeServerWSFrame(w io.Writer, opcode byte, payload []byte) error {
	var header []byte
	length := len(payload)
	header = append(header, 0x80|opcode)
	if length <= 125 {
		header = append(header, byte(length))
	} else if length <= 65535 {
		header = append(header, 126, byte(length>>8), byte(length&0xFF))
	} else {
		header = append(header, 127, 0, 0, 0, 0, byte(length>>24), byte(length>>16), byte(length>>8), byte(length&0xFF))
	}
	if _, err := w.Write(header); err != nil {
		return err
	}
	_, err := w.Write(payload)
	return err
}

func TestStreamSessionUntilDoneWS(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/ws" {
			hj, ok := w.(http.Hijacker)
			if !ok {
				http.Error(w, "hijack not supported", http.StatusInternalServerError)
				return
			}
			conn, bufrw, err := hj.Hijack()
			if err != nil {
				http.Error(w, err.Error(), http.StatusInternalServerError)
				return
			}
			defer conn.Close()

			bufrw.WriteString("HTTP/1.1 101 Switching Protocols\r\n")
			bufrw.WriteString("Upgrade: websocket\r\n")
			bufrw.WriteString("Connection: Upgrade\r\n")
			bufrw.WriteString("Sec-WebSocket-Protocol: arondo-token\r\n\r\n")
			bufrw.Flush()

			// Send chunk 1
			c1, _ := json.Marshal(map[string]any{
				"type":      "terminal:output",
				"sessionId": "sess-ws-1",
				"data":      "Hello ",
			})
			_ = writeServerWSFrame(bufrw, 0x1, c1)
			bufrw.Flush()

			// Send chunk 2
			c2, _ := json.Marshal(map[string]any{
				"type":      "terminal:output",
				"sessionId": "sess-ws-1",
				"data":      "Streamed World!\n",
			})
			_ = writeServerWSFrame(bufrw, 0x1, c2)
			bufrw.Flush()

			// Send session:updated done
			doneMsg, _ := json.Marshal(map[string]any{
				"type": "session:updated",
				"payload": map[string]any{
					"id":     "sess-ws-1",
					"status": "done",
				},
			})
			_ = writeServerWSFrame(bufrw, 0x1, doneMsg)
			bufrw.Flush()
			return
		}
		if r.URL.Path == "/api/sessions/sess-ws-1" {
			_ = json.NewEncoder(w).Encode(map[string]any{
				"id":     "sess-ws-1",
				"status": "done",
			})
			return
		}
	}))
	defer server.Close()

	ws, err := dialWebSocket(server.URL, "token123", time.Second)
	if err != nil {
		t.Fatalf("dialWebSocket error: %v", err)
	}

	c := &client{server: server.URL, token: "token123", http: server.Client()}
	args := arguments{output: "plain"}
	sess, output, agentCmd, failed, err := streamSessionUntilDone(c, args, "sess-ws-1", "", ws, 100*time.Millisecond, 2*time.Second)
	if err != nil {
		t.Fatalf("streamSessionUntilDone error: %v", err)
	}
	if sess.Status != "done" {
		t.Errorf("unexpected status: %s", sess.Status)
	}
	if output != "Hello Streamed World!\n" {
		t.Errorf("unexpected output: %q", output)
	}
	if failed {
		t.Errorf("expected failed == false")
	}
	_ = agentCmd
}

func TestStreamSessionUntilDoneFallbackPolling(t *testing.T) {
	pollCount := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/sessions/sess-poll-1" {
			pollCount++
			status := "running"
			if pollCount >= 2 {
				status = "done"
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"id":     "sess-poll-1",
				"status": status,
			})
			return
		}
		if r.URL.Path == "/api/messages" {
			_ = json.NewEncoder(w).Encode([]map[string]any{
				{"id": "msg-1", "type": "agent-run", "command": "echo test"},
			})
			return
		}
		if r.URL.Path == "/api/sessions/sess-poll-1/log" {
			_ = json.NewEncoder(w).Encode(map[string]any{
				"log": "Polled output result\n",
			})
			return
		}
	}))
	defer server.Close()

	c := &client{server: server.URL, token: "token123", http: server.Client()}
	args := arguments{output: "plain"}
	sess, output, agentCmd, failed, err := streamSessionUntilDone(c, args, "sess-poll-1", "", nil, 10*time.Millisecond, 2*time.Second)
	if err != nil {
		t.Fatalf("streamSessionUntilDone error: %v", err)
	}
	if sess.Status != "done" {
		t.Errorf("unexpected status: %s", sess.Status)
	}
	if output != "Polled output result\n" {
		t.Errorf("unexpected output: %q", output)
	}
	if agentCmd != "echo test" {
		t.Errorf("unexpected agentCmd: %q", agentCmd)
	}
	if failed {
		t.Errorf("expected failed == false")
	}
}

func TestExtractCommand(t *testing.T) {
	m1 := message{Command: "agy --prompt-file /tmp/prompt.txt"}
	if got := extractCommand(m1); got != "agy --prompt-file /tmp/prompt.txt" {
		t.Fatalf("unexpected command: %q", got)
	}

	m2 := message{Content: "⚙️ Executing command:\n```bash\nclaude --session-id 123\n```"}
	if got := extractCommand(m2); got != "claude --session-id 123" {
		t.Fatalf("unexpected command: %q", got)
	}

	m3 := message{Content: "⚙️ Review · Executing command:\n```bash\n/bin/bash -c 'codex exec'\n```\n"}
	if got := extractCommand(m3); got != "/bin/bash -c 'codex exec'" {
		t.Fatalf("unexpected command: %q", got)
	}
}

func TestParseGetMessagesArgsFollow(t *testing.T) {
	args, err := parseGetMessagesArgs([]string{"--server=https://arondo.example/", "--client-token", "secret", "--session-id", "sess-1", "-f", "--poll-interval=0.5", "--timeout=10"}, cliConfig{})
	if err != nil {
		t.Fatal(err)
	}
	if !args.follow || args.pollInterval != 0.5 || args.timeout != 10 || args.sessionID != "sess-1" {
		t.Fatalf("unexpected arguments: %#v", args)
	}

	args2, err := parseGetMessagesArgs([]string{"--server=https://arondo.example/", "--client-token", "secret", "--latest", "--follow"}, cliConfig{})
	if err != nil {
		t.Fatal(err)
	}
	if !args2.follow || !args2.latest {
		t.Fatalf("unexpected arguments: %#v", args2)
	}
}

func TestParseGetMessagesArgsRejectsInvalid(t *testing.T) {
	_, err := parseGetMessagesArgs([]string{"--server", "http://localhost", "--client-token", "secret", "--session-id", "sess-1", "--latest"}, cliConfig{})
	if err == nil || err.Error() != "--session-id and --latest cannot be used together" {
		t.Fatalf("unexpected error: %v", err)
	}

	_, err = parseGetMessagesArgs([]string{"--server", "http://localhost", "--client-token", "secret"}, cliConfig{})
	if err == nil || err.Error() != "either --session-id or --latest is required" {
		t.Fatalf("unexpected error: %v", err)
	}

	_, err = parseGetMessagesArgs([]string{"--server", "http://localhost", "--client-token", "secret", "--session-id", "s1", "--output", "invalid"}, cliConfig{})
	if err == nil || err.Error() != "--output must be plain, json, or html" {
		t.Fatalf("unexpected error: %v", err)
	}

	htmlArgs, err := parseGetMessagesArgs([]string{"--server", "http://localhost", "--client-token", "secret", "--session-id", "s1", "--output", "html"}, cliConfig{})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if htmlArgs.output != "html" {
		t.Fatalf("expected output html, got %q", htmlArgs.output)
	}

	_, err = parseGetMessagesArgs([]string{"--server", "http://localhost", "--client-token", "secret", "--session-id", "s1", "--timeout", "-1"}, cliConfig{})
	if err == nil || err.Error() != "--timeout must be a non-negative number" {
		t.Fatalf("unexpected error: %v", err)
	}
}

func TestGetMessagesFollowDoneSession(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/sessions/sess-done" {
			_ = json.NewEncoder(w).Encode(map[string]any{
				"id":     "sess-done",
				"status": "done",
			})
			return
		}
		if r.URL.Path == "/api/messages" {
			exitCode := 0
			_ = json.NewEncoder(w).Encode([]map[string]any{
				{"id": "msg-u", "role": "user", "type": "chat-user", "content": "Hello"},
				{"id": "msg-a", "role": "system", "type": "agent-run", "command": "agy", "exitCode": exitCode},
			})
			return
		}
		if r.URL.Path == "/api/sessions/sess-done/log" {
			_ = json.NewEncoder(w).Encode(map[string]any{"log": "Agent finished output\n"})
			return
		}
	}))
	defer server.Close()

	c := &client{server: server.URL, token: "token", http: server.Client()}
	args := getMessagesArguments{
		server:       server.URL,
		token:        "token",
		sessionID:    "sess-done",
		follow:       true,
		output:       "plain",
		pollInterval: 1,
		timeout:      5,
	}

	if err := getMessages(c, args); err != nil {
		t.Fatalf("getMessages error: %v", err)
	}
}

func TestGetMessagesFollowStreamingWS(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/ws" {
			hj, ok := w.(http.Hijacker)
			if !ok {
				http.Error(w, "hijack not supported", http.StatusInternalServerError)
				return
			}
			conn, bufrw, err := hj.Hijack()
			if err != nil {
				http.Error(w, err.Error(), http.StatusInternalServerError)
				return
			}
			defer conn.Close()

			bufrw.WriteString("HTTP/1.1 101 Switching Protocols\r\n")
			bufrw.WriteString("Upgrade: websocket\r\n")
			bufrw.WriteString("Connection: Upgrade\r\n")
			bufrw.WriteString("Sec-WebSocket-Protocol: arondo-token\r\n\r\n")
			bufrw.Flush()

			// Send chunk 1
			c1, _ := json.Marshal(map[string]any{
				"type":      "terminal:output",
				"sessionId": "sess-follow-ws",
				"messageId": "msg-run",
				"data":      "Streaming step 1\n",
			})
			_ = writeServerWSFrame(bufrw, 0x1, c1)
			bufrw.Flush()

			// Send session:updated done
			doneMsg, _ := json.Marshal(map[string]any{
				"type": "session:updated",
				"payload": map[string]any{
					"id":     "sess-follow-ws",
					"status": "done",
				},
			})
			_ = writeServerWSFrame(bufrw, 0x1, doneMsg)
			bufrw.Flush()
			return
		}
		if r.URL.Path == "/api/sessions/sess-follow-ws" {
			_ = json.NewEncoder(w).Encode(map[string]any{
				"id":     "sess-follow-ws",
				"status": "done",
			})
			return
		}
		if r.URL.Path == "/api/messages" {
			_ = json.NewEncoder(w).Encode([]map[string]any{
				{"id": "msg-u", "role": "user", "type": "chat-user", "content": "Start work"},
				{"id": "msg-run", "role": "system", "type": "agent-run", "command": "agy", "exitCode": nil},
			})
			return
		}
		if r.URL.Path == "/api/sessions/sess-follow-ws/log" {
			_ = json.NewEncoder(w).Encode(map[string]any{"log": ""})
			return
		}
	}))
	defer server.Close()

	c := &client{server: server.URL, token: "token", http: server.Client()}
	args := getMessagesArguments{
		server:       server.URL,
		token:        "token",
		sessionID:    "sess-follow-ws",
		follow:       true,
		output:       "plain",
		pollInterval: 1,
		timeout:      5,
	}

	if err := getMessages(c, args); err != nil {
		t.Fatalf("getMessages error: %v", err)
	}
}

func TestGetMessagesFollowJSONOutput(t *testing.T) {
	pollCount := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/sessions/sess-json" {
			pollCount++
			status := "running"
			if pollCount >= 2 {
				status = "done"
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"id":     "sess-json",
				"status": status,
			})
			return
		}
		if r.URL.Path == "/api/messages" {
			var exitCode *int
			if pollCount >= 2 {
				code := 0
				exitCode = &code
			}
			_ = json.NewEncoder(w).Encode([]map[string]any{
				{"id": "msg-1", "role": "user", "type": "chat-user", "content": "Query"},
				{"id": "msg-2", "role": "system", "type": "agent-run", "command": "codex", "exitCode": exitCode},
			})
			return
		}
		if r.URL.Path == "/api/sessions/sess-json/log" {
			_ = json.NewEncoder(w).Encode(map[string]any{"log": "Agent result log\n"})
			return
		}
	}))
	defer server.Close()

	c := &client{server: server.URL, token: "token", http: server.Client()}
	args := getMessagesArguments{
		server:       server.URL,
		token:        "token",
		sessionID:    "sess-json",
		follow:       true,
		output:       "json",
		withLogs:     true,
		pollInterval: 0.01,
		timeout:      2,
	}

	if err := getMessages(c, args); err != nil {
		t.Fatalf("getMessages json error: %v", err)
	}
}

func TestGetMessagesHTMLOutput(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/sessions/sess-html" {
			_ = json.NewEncoder(w).Encode(map[string]any{
				"id":     "sess-html",
				"status": "done",
			})
			return
		}
		if r.URL.Path == "/api/messages" {
			exitCode := 0
			_ = json.NewEncoder(w).Encode([]map[string]any{
				{"id": "msg-1", "role": "user", "type": "chat-user", "content": "Help me with Go"},
				{"id": "msg-2", "role": "system", "type": "agent-run", "command": "codex", "exitCode": exitCode, "content": "Run result"},
			})
			return
		}
		if r.URL.Path == "/api/sessions/sess-html/log" {
			_ = json.NewEncoder(w).Encode(map[string]any{"log": "Agent log\n"})
			return
		}
		if r.URL.Path == "/api/sessions/sess-html/html" {
			_ = json.NewEncoder(w).Encode(map[string]any{"html": "<!--arondo-agent-output-html-v4--><p>Rendered Go solution</p>"})
			return
		}
	}))
	defer server.Close()

	c := &client{server: server.URL, token: "token", http: server.Client()}
	args := getMessagesArguments{
		server:    server.URL,
		token:     "token",
		sessionID: "sess-html",
		output:    "html",
	}

	if err := getMessages(c, args); err != nil {
		t.Fatalf("getMessages html error: %v", err)
	}
}

func TestCreateSessionSendsOncePayload(t *testing.T) {
	var capturedPayload map[string]any
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/sessions" || r.Method != http.MethodPost {
			t.Fatalf("unexpected request: %s %s", r.Method, r.URL.Path)
		}
		_ = json.NewDecoder(r.Body).Decode(&capturedPayload)
		_ = json.NewEncoder(w).Encode(map[string]any{
			"id":     "sess-once-1",
			"status": "running",
			"once":   true,
		})
	}))
	defer server.Close()

	c := &client{server: server.URL, token: "token", http: server.Client()}
	args := arguments{
		prompt:     "Test single shot prompt",
		automation: true,
		once:       true,
		agentType:  "auto",
	}

	session, err := c.createSession(args, false)
	if err != nil {
		t.Fatalf("createSession failed: %v", err)
	}
	if session.ID != "sess-once-1" {
		t.Fatalf("unexpected session ID: %s", session.ID)
	}
	if capturedPayload["once"] != true {
		t.Fatalf("expected payload once=true, got %#v", capturedPayload["once"])
	}
	if capturedPayload["automation"] != true {
		t.Fatalf("expected payload automation=true, got %#v", capturedPayload["automation"])
	}

	args.cache = "on"
	_, err = c.createSession(args, false)
	if err != nil {
		t.Fatalf("createSession with cache failed: %v", err)
	}
	if capturedPayload["cache"] != "on" {
		t.Fatalf("expected payload cache='on', got %#v", capturedPayload["cache"])
	}
}

func TestCreateSessionSendsNoProjectPayload(t *testing.T) {
	var capturedPayload map[string]any
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewDecoder(r.Body).Decode(&capturedPayload)
		_ = json.NewEncoder(w).Encode(map[string]any{"id": "sess-no-project"})
	}))
	defer server.Close()

	c := &client{server: server.URL, token: "token", http: server.Client()}
	_, err := c.createSession(arguments{prompt: "Answer a question", noProject: true, agentType: "auto"}, false)
	if err != nil {
		t.Fatalf("createSession failed: %v", err)
	}
	if capturedPayload["noProject"] != true {
		t.Fatalf("expected noProject=true, got %#v", capturedPayload["noProject"])
	}
	if _, ok := capturedPayload["repoPath"]; ok {
		t.Fatalf("repoPath must be omitted for --no-path, got %#v", capturedPayload["repoPath"])
	}
}

func TestSendMessageToOnceSessionReturnsError(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/sessions/sess-once-1/messages" && r.Method == http.MethodPost {
			w.WriteHeader(http.StatusBadRequest)
			_ = json.NewEncoder(w).Encode(map[string]any{
				"error": "Session only allows a single message",
			})
			return
		}
	}))
	defer server.Close()

	c := &client{server: server.URL, token: "token", http: server.Client()}
	args := arguments{prompt: "second message"}
	_, err := c.sendMessage("sess-once-1", args, false)
	if err == nil {
		t.Fatal("expected sendMessage to fail for single-use session")
	}
	var apiErr *apiError
	if !errors.As(err, &apiErr) || apiErr.status != http.StatusBadRequest {
		t.Fatalf("expected 400 apiError, got: %v", err)
	}
	if apiErr.body["error"] != "Session only allows a single message" {
		t.Fatalf("unexpected error message: %#v", apiErr.body["error"])
	}
}

func TestParseGetSessionsArgs(t *testing.T) {
	args, err := parseGetSessionsArgs([]string{
		"--server=https://arondo.example/",
		"--client-token", "secret",
		"--runner-id", "runner-1",
		"--path", "/path/to/repo",
		"--output", "json",
	}, cliConfig{})
	if err != nil {
		t.Fatal(err)
	}
	if args.server != "https://arondo.example/" || args.token != "secret" || args.runnerID != "runner-1" || args.repoPath != "/path/to/repo" || args.output != "json" {
		t.Fatalf("unexpected arguments: %#v", args)
	}
}

func TestParseGetSessionsArgsRejectsUnexpectedArgument(t *testing.T) {
	_, err := parseGetSessionsArgs([]string{"--server", "http://localhost", "--client-token", "secret", "unexpected"}, cliConfig{})
	if err == nil || err.Error() != "unexpected argument: unexpected" {
		t.Fatalf("unexpected error: %v", err)
	}
}

func TestParseGetSessionsArgsRejectsInvalidOutput(t *testing.T) {
	_, err := parseGetSessionsArgs([]string{"--server", "http://localhost", "--client-token", "secret", "--output", "xml"}, cliConfig{})
	if err == nil || err.Error() != "--output must be plain or json" {
		t.Fatalf("unexpected error: %v", err)
	}
}

func TestParseGetSessionsArgsReturnsHelp(t *testing.T) {
	_, err := parseGetSessionsArgs([]string{"--help"}, cliConfig{})
	if !errors.Is(err, errHelp) {
		t.Fatalf("expected help error, got %v", err)
	}
	_, err = parseGetSessionsArgs([]string{"-h"}, cliConfig{})
	if !errors.Is(err, errHelp) {
		t.Fatalf("expected help error, got %v", err)
	}
}

func TestGetSessions(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/sessions" {
			t.Fatalf("unexpected path: %s", r.URL.Path)
		}
		if r.Header.Get("x-arondo-token") != "token-xyz" {
			t.Fatalf("unexpected token: %s", r.Header.Get("x-arondo-token"))
		}
		_ = json.NewEncoder(w).Encode([]map[string]any{
			{
				"id":        "sess-1",
				"name":      "Test Session 1",
				"status":    "done",
				"agentType": "codex",
				"runnerId":  "runner-1",
				"repoPath":  "/path/to/repo1",
			},
			{
				"id":           "sess-2",
				"name":         "Test Session 2",
				"status":       "error",
				"errorMessage": "failed to execute",
				"agentType":    "claude",
				"runnerId":     "runner-2",
				"repoPath":     "/path/to/repo2",
			},
		})
	}))
	defer server.Close()

	c := &client{server: server.URL, token: "token-xyz", http: server.Client()}

	// Test plain output
	err := getSessions(c, getSessionsArguments{server: server.URL, token: "token-xyz", output: "plain"})
	if err != nil {
		t.Fatalf("getSessions failed: %v", err)
	}

	// Test JSON output
	err = getSessions(c, getSessionsArguments{server: server.URL, token: "token-xyz", output: "json"})
	if err != nil {
		t.Fatalf("getSessions JSON failed: %v", err)
	}

	// Test filtering by runner-id
	err = getSessions(c, getSessionsArguments{server: server.URL, token: "token-xyz", runnerID: "runner-1", output: "plain"})
	if err != nil {
		t.Fatalf("getSessions with runner filter failed: %v", err)
	}

	// Test filtering by path
	err = getSessions(c, getSessionsArguments{server: server.URL, token: "token-xyz", repoPath: "/path/to/repo2", output: "plain"})
	if err != nil {
		t.Fatalf("getSessions with path filter failed: %v", err)
	}

	// Test filtering matching nothing (no sessions)
	err = getSessions(c, getSessionsArguments{server: server.URL, token: "token-xyz", runnerID: "nonexistent", output: "plain"})
	if err != nil {
		t.Fatalf("getSessions with unmatched filter failed: %v", err)
	}

	// Test limiting with count
	err = getSessions(c, getSessionsArguments{server: server.URL, token: "token-xyz", count: 1, output: "json"})
	if err != nil {
		t.Fatalf("getSessions with count limit failed: %v", err)
	}
}

func TestParseGetSessionsArgsCount(t *testing.T) {
	args, err := parseGetSessionsArgs([]string{
		"--server=https://arondo.example/",
		"--client-token", "secret",
		"--count", "5",
	}, cliConfig{})
	if err != nil {
		t.Fatal(err)
	}
	if args.count != 5 {
		t.Fatalf("expected count 5, got %d", args.count)
	}

	// Test inline --count=10
	argsInline, err := parseGetSessionsArgs([]string{
		"--server=https://arondo.example/",
		"--client-token", "secret",
		"--count=10",
	}, cliConfig{})
	if err != nil {
		t.Fatal(err)
	}
	if argsInline.count != 10 {
		t.Fatalf("expected count 10, got %d", argsInline.count)
	}

	// Test invalid count
	_, err = parseGetSessionsArgs([]string{
		"--server=https://arondo.example/",
		"--client-token", "secret",
		"--count", "-1",
	}, cliConfig{})
	if err == nil || err.Error() != "--count must be a non-negative integer" {
		t.Fatalf("unexpected error for negative count: %v", err)
	}

	_, err = parseGetSessionsArgs([]string{
		"--server=https://arondo.example/",
		"--client-token", "secret",
		"--count", "abc",
	}, cliConfig{})
	if err == nil || err.Error() != "--count must be a non-negative integer" {
		t.Fatalf("unexpected error for non-integer count: %v", err)
	}
}

func TestParseGetRunnersArgs(t *testing.T) {
	args, err := parseGetRunnersArgs([]string{"--server=https://arondo.example/", "--client-token", "secret", "--runner-id", "runner-1", "--output", "json"}, cliConfig{})
	if err != nil {
		t.Fatal(err)
	}
	if args.server != "https://arondo.example/" || args.token != "secret" || args.runnerID != "runner-1" || args.output != "json" {
		t.Fatalf("unexpected arguments: %#v", args)
	}

	_, err = parseGetRunnersArgs([]string{"--help"}, cliConfig{})
	if !errors.Is(err, errHelp) {
		t.Fatalf("expected help error, got %v", err)
	}

	_, err = parseGetRunnersArgs([]string{"--server", "http://localhost", "--client-token", "secret", "message"}, cliConfig{})
	if err == nil || err.Error() != "unexpected argument: message" {
		t.Fatalf("unexpected error: %v", err)
	}

	_, err = parseGetRunnersArgs([]string{"--server", "http://localhost", "--client-token", "secret", "--output", "html"}, cliConfig{})
	if err == nil || err.Error() != "--output must be plain or json" {
		t.Fatalf("unexpected error: %v", err)
	}
}

func captureStdout(t *testing.T, fn func() error) string {
	t.Helper()
	original := os.Stdout
	reader, writer, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	os.Stdout = writer
	defer func() { os.Stdout = original }()

	runErr := fn()
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	output, err := io.ReadAll(reader)
	if err != nil {
		t.Fatal(err)
	}
	if runErr != nil {
		t.Fatalf("command failed: %v", runErr)
	}
	return string(output)
}

func TestGetRunnersIncludesOfflineRunners(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/runners" {
			t.Fatalf("unexpected path: %s", r.URL.Path)
		}
		if r.Header.Get("x-arondo-token") != "token-xyz" {
			t.Fatalf("unexpected token: %s", r.Header.Get("x-arondo-token"))
		}
		_ = json.NewEncoder(w).Encode([]map[string]any{
			{
				"id":         "runner-online",
				"name":       "online-box",
				"hostname":   "online-host",
				"ip":         "10.0.0.1",
				"os":         "linux",
				"arch":       "amd64",
				"version":    "0.3.31",
				"agents":     []string{"claude", "codex"},
				"connected":  true,
				"lastSeenAt": 1733640000000,
			},
			{
				"id":         "runner-offline",
				"name":       "offline-box",
				"hostname":   "offline-host",
				"os":         "darwin",
				"arch":       "arm64",
				"connected":  false,
				"lastSeenAt": 1733500000000,
			},
		})
	}))
	defer server.Close()

	c := &client{server: server.URL, token: "token-xyz", http: server.Client()}

	plain := captureStdout(t, func() error {
		return getRunners(c, getRunnersArguments{server: server.URL, token: "token-xyz", output: "plain"})
	})
	for _, want := range []string{"online-host", "offline-host", "[connected]", "[offline]", "last seen:"} {
		if !strings.Contains(plain, want) {
			t.Fatalf("plain output missing %q:\n%s", want, plain)
		}
	}

	jsonOutput := captureStdout(t, func() error {
		return getRunners(c, getRunnersArguments{server: server.URL, token: "token-xyz", output: "json"})
	})
	var runners []runner
	if err := json.Unmarshal([]byte(jsonOutput), &runners); err != nil {
		t.Fatalf("invalid JSON output: %v\n%s", err, jsonOutput)
	}
	if len(runners) != 2 {
		t.Fatalf("expected 2 runners, got %d", len(runners))
	}
	if !runners[0].Connected || runners[1].Connected {
		t.Fatalf("unexpected connection states: %#v", runners)
	}
	if runners[1].LastSeenAt == 0 || runners[1].OS != "darwin" {
		t.Fatalf("offline runner metadata was not decoded: %#v", runners[1])
	}

	filtered := captureStdout(t, func() error {
		return getRunners(c, getRunnersArguments{server: server.URL, token: "token-xyz", runnerID: "runner-offline", output: "plain"})
	})
	if strings.Contains(filtered, "online-host") || !strings.Contains(filtered, "offline-host") {
		t.Fatalf("runner filter did not apply:\n%s", filtered)
	}

	err := getRunners(c, getRunnersArguments{server: server.URL, token: "token-xyz", runnerID: "missing"})
	if err == nil || err.Error() != `runner "missing" not found or not accessible` {
		t.Fatalf("unexpected error for missing runner: %v", err)
	}
}

func TestParseArgsAttach(t *testing.T) {
	file := filepath.Join(t.TempDir(), "a.txt")
	if err := os.WriteFile(file, []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	args, err := parseArgs([]string{"--server", "http://s", "--client-token", "t", "--attach", file, "--attach=" + file, "hi"}, cliConfig{})
	if err != nil {
		t.Fatal(err)
	}
	if len(args.attachments) != 2 {
		t.Fatalf("attachments = %v", args.attachments)
	}
	if _, err := parseArgs([]string{"--server", "http://s", "--client-token", "t", "--attach", file + ".missing", "hi"}, cliConfig{}); err == nil {
		t.Fatal("expected error for missing file")
	}
}
