package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"testing"
)

func TestValidateScriptItemsWithShell(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("POSIX shell validation is not available on Windows")
	}
	if _, err := exec.LookPath("bash"); err != nil {
		t.Skip("bash is not available")
	}
	t.Setenv("SHELL", "/bin/bash")

	dir := t.TempDir()
	okPath := filepath.Join(dir, "ok.sh")
	if err := os.WriteFile(okPath, []byte("#!/usr/bin/env bash\nexit 0\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	badPath := filepath.Join(dir, "bad.sh")
	if err := os.WriteFile(badPath, []byte("#!/usr/bin/env bash\nexit 0\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(filepath.Join(dir, "dir"), 0o755); err != nil {
		t.Fatal(err)
	}

	items := []scriptCheckItem{
		{Kind: "path", Value: "./ok.sh"},
		{Kind: "path", Value: "./bad.sh"},
		{Kind: "path", Value: "./missing.sh"},
		{Kind: "path", Value: "./dir"},
		{Kind: "dir", Value: "."},
		{Kind: "command", Value: "bash"},
		{Kind: "command", Value: "cd"},
		{Kind: "command", Value: "arondo-definitely-not-a-real-command"},
	}

	results, err := validateScriptItems(dir, items)
	if err != nil {
		t.Fatalf("validateScriptItems failed: %v", err)
	}
	want := []bool{true, false, false, false, true, true, true, false}
	if len(results) != len(want) {
		t.Fatalf("got %d results, want %d", len(results), len(want))
	}
	for i := range want {
		if results[i] != want[i] {
			t.Errorf("result[%d] = %v, want %v (item %+v)", i, results[i], want[i], items[i])
		}
	}
}

func TestValidateScriptItemsWithZsh(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("POSIX shell validation is not available on Windows")
	}
	zsh, err := exec.LookPath("zsh")
	if err != nil {
		t.Skip("zsh is not available")
	}
	t.Setenv("SHELL", zsh)

	dir := t.TempDir()
	items := []scriptCheckItem{
		{Kind: "dir", Value: "."},
		{Kind: "command", Value: "cd"},
		{Kind: "command", Value: "arondo-definitely-not-a-real-command"},
	}

	results, err := validateScriptItems(dir, items)
	if err != nil {
		t.Fatalf("validateScriptItems failed: %v", err)
	}
	want := []bool{true, true, false}
	if len(results) != len(want) {
		t.Fatalf("got %d results, want %d", len(results), len(want))
	}
	for i := range want {
		if results[i] != want[i] {
			t.Errorf("result[%d] = %v, want %v (item %+v)", i, results[i], want[i], items[i])
		}
	}
}
