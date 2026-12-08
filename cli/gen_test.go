package main

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestParseGenArgs(t *testing.T) {
	args, err := parseGenArgs([]string{
		"--server", "http://localhost", "--client-token", "secret",
		"--runner-name", "runner-a", "--output", "json",
		"--poll-interval", "0.5", "--timeout", "12", "Do work",
	}, cliConfig{})
	if err != nil {
		t.Fatal(err)
	}
	if args.server != "http://localhost" || args.token != "secret" || args.runnerName != "runner-a" || args.output != "json" || args.pollInterval != 0.5 || args.timeout != 12 || args.message != "Do work" {
		t.Fatalf("unexpected arguments: %#v", args)
	}
	if args.noWait {
		t.Fatal("expected no-wait to be disabled by default")
	}
}

func TestParseGenArgsAllowsHistoryWithoutMessage(t *testing.T) {
	args, err := parseGenArgs([]string{"--server", "http://localhost", "--client-token", "secret"}, cliConfig{})
	if err != nil {
		t.Fatal(err)
	}
	if args.message != "" || args.output != "plain" || args.pollInterval != 3 || args.timeout != 600 {
		t.Fatalf("unexpected arguments: %#v", args)
	}
}

func TestParseGenArgsRejectsInvalidInput(t *testing.T) {
	base := []string{"--server", "http://localhost", "--client-token", "secret"}
	cases := []struct {
		argv []string
		want string
	}{
		{append(append([]string{}, base...), "one", "two"), "only one message may be provided"},
		{append(append([]string{}, base...), "--runner-id", "a", "--runner-name", "b", "work"), "--runner-id cannot be used with --runner-name"},
		{append(append([]string{}, base...), "--output", "html", "work"), "--output must be plain or json"},
		{append(append([]string{}, base...), "--timeout", "-1", "work"), "--timeout must be a non-negative number"},
		{[]string{"--server", "http://localhost", "work"}, "missing configuration:"},
	}
	for _, tc := range cases {
		_, err := parseGenArgs(tc.argv, cliConfig{})
		if err == nil || !strings.HasPrefix(err.Error(), tc.want) {
			t.Fatalf("argv=%v: expected %q, got %v", tc.argv, tc.want, err)
		}
	}
}

func TestParseGenArgsReturnsHelp(t *testing.T) {
	_, err := parseGenArgs([]string{"--help"}, cliConfig{})
	if !errors.Is(err, errHelp) {
		t.Fatalf("expected help, got %v", err)
	}
}

func TestPostGenForwardsRunnerHint(t *testing.T) {
	var payload map[string]any
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.URL.Path != "/api/gen" {
			t.Fatalf("unexpected request: %s %s", r.Method, r.URL.Path)
		}
		if r.Header.Get("x-arondo-token") != "secret" {
			t.Fatalf("unexpected token: %s", r.Header.Get("x-arondo-token"))
		}
		if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
			t.Fatal(err)
		}
		_ = json.NewEncoder(w).Encode(genPostResult{
			OK:          true,
			UserMessage: genMessage{ID: "u1", Role: "user", Content: "Do work"},
			GenMessage:  genMessage{ID: "g1", Role: "gen", Content: "Delegating"},
		})
	}))
	defer server.Close()

	c := &client{server: server.URL, token: "secret", http: server.Client()}
	result, err := c.postGen("Do work", "runner-1")
	if err != nil {
		t.Fatal(err)
	}
	if payload["message"] != "Do work" || payload["runnerId"] != "runner-1" {
		t.Fatalf("unexpected payload: %#v", payload)
	}
	if result.GenMessage.ID != "g1" {
		t.Fatalf("unexpected result: %#v", result)
	}
}

func TestWaitForGenSubAgentReturnsCompletionReply(t *testing.T) {
	var calls int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/gen" {
			t.Fatalf("unexpected path: %s", r.URL.Path)
		}
		state := genState{Messages: []genMessage{
			{ID: "g1", Role: "gen", Content: "Delegating", SubAgent: &genSubAgent{SubSessionID: "sub-1", Status: "running"}},
		}}
		if atomic.AddInt32(&calls, 1) > 1 {
			state.Messages[0].SubAgent.Status = "done"
			state.Messages = append(state.Messages, genMessage{ID: "g2", Role: "gen", Content: "All done"})
		}
		_ = json.NewEncoder(w).Encode(state)
	}))
	defer server.Close()

	c := &client{server: server.URL, token: "secret", http: server.Client()}
	target, reply, err := c.waitForGenSubAgent("g1", time.Millisecond, time.Second)
	if err != nil {
		t.Fatal(err)
	}
	if target.SubAgent == nil || target.SubAgent.Status != "done" || reply.ID != "g2" || reply.Content != "All done" {
		t.Fatalf("unexpected result: target=%#v reply=%#v", target, reply)
	}
}

func TestWaitForGenSubAgentTimesOut(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(genState{Messages: []genMessage{
			{ID: "g1", Role: "gen", Content: "Delegating", SubAgent: &genSubAgent{SubSessionID: "sub-1", Status: "running"}},
		}})
	}))
	defer server.Close()

	c := &client{server: server.URL, token: "secret", http: server.Client()}
	_, _, err := c.waitForGenSubAgent("g1", time.Millisecond, 5*time.Millisecond)
	if err == nil {
		t.Fatal("expected a timeout error")
	}
}
