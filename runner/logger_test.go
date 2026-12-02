package main

import (
	"bytes"
	"log"
	"regexp"
	"strings"
	"testing"
)

func TestLoggerLevelsAndFormat(t *testing.T) {
	var buf bytes.Buffer
	origOut := log.Writer()
	origFlags := log.Flags()
	origPrefix := log.Prefix()
	t.Cleanup(func() {
		log.SetOutput(origOut)
		log.SetFlags(origFlags)
		log.SetPrefix(origPrefix)
		_ = initLogger("info")
	})

	log.SetOutput(&buf)

	t.Setenv("ARONDO_LOG_LEVEL", "")
	if err := initLogger(""); err != nil {
		t.Fatalf("initLogger default failed: %v", err)
	}
	if isDebugEnabled() {
		t.Fatal("expected default log level to be info")
	}

	logInfof("info message %d", 1)
	logDebugf("hidden debug message %d", 2)

	out := buf.String()
	if !regexp.MustCompile(`^\d{4}/\d{2}/\d{2} \d{2}:\d{2}:\d{2} \[runner\] \[INFO\] info message 1\n$`).MatchString(out) {
		t.Fatalf("unexpected info log format: %q", out)
	}

	buf.Reset()
	t.Setenv("ARONDO_LOG_LEVEL", "debug")
	if err := initLogger(""); err != nil {
		t.Fatalf("initLogger env debug failed: %v", err)
	}
	if !isDebugEnabled() {
		t.Fatal("expected ARONDO_LOG_LEVEL=debug to enable debug logging")
	}

	logDebugf("visible debug %s", "ok")
	out = buf.String()
	if !strings.Contains(out, "[runner] [DEBUG] visible debug ok") {
		t.Fatalf("expected debug log output, got %q", out)
	}

	if err := initLogger("trace"); err == nil {
		t.Fatal("expected error for invalid log level")
	}
}
