package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestParseGitLogOutputIncludesTagDecorations(t *testing.T) {
	out := "abc123|Dev|dev@example.com|2026-01-01T00:00:00Z| (HEAD -> dev, tag: v0.4.0, origin/dev)|release: v0.4.0\n" +
		"def456|Dev|dev@example.com|2025-12-01T00:00:00Z| (tag: v0.3.5, tag: nami/v0.3.5)|subject with | pipe\n" +
		"ghi789|Dev|dev@example.com|2025-11-01T00:00:00Z| |plain commit\n"

	commits := parseGitLogOutput(out)
	if len(commits) != 3 {
		t.Fatalf("expected 3 commits, got %d", len(commits))
	}

	if got := commits[0].Tags; len(got) != 1 || got[0] != "v0.4.0" {
		t.Fatalf("expected first commit tags [v0.4.0], got %v", got)
	}
	if commits[0].Subject != "release: v0.4.0" {
		t.Fatalf("unexpected subject: %q", commits[0].Subject)
	}

	if got := commits[1].Tags; len(got) != 2 || got[0] != "v0.3.5" || got[1] != "nami/v0.3.5" {
		t.Fatalf("expected two tags for second commit, got %v", got)
	}
	if commits[1].Subject != "subject with | pipe" {
		t.Fatalf("expected subject to preserve pipes, got %q", commits[1].Subject)
	}

	if len(commits[2].Tags) != 0 {
		t.Fatalf("expected no tags on undecorated commit, got %v", commits[2].Tags)
	}
}

func TestParseGitTagListTrimsEntries(t *testing.T) {
	tags := parseGitTagList(" v0.4.0 \n\nv0.3.5\n  \nnami/v0.3.5\n")
	expected := []string{"v0.4.0", "v0.3.5", "nami/v0.3.5"}
	if len(tags) != len(expected) {
		t.Fatalf("expected %d tags, got %d (%v)", len(expected), len(tags), tags)
	}
	for i := range expected {
		if tags[i] != expected[i] {
			t.Fatalf("tag %d: expected %q, got %q", i, expected[i], tags[i])
		}
	}
}

func TestGitTagOutputReadsRealRepositoryNewestFirst(t *testing.T) {
	dir := t.TempDir()
	git := func(args ...string) string {
		t.Helper()
		cmd := execCommand("git", args...)
		cmd.Dir = dir
		out, err := cmd.CombinedOutput()
		if err != nil {
			t.Fatalf("git %s failed: %v\n%s", strings.Join(args, " "), err, out)
		}
		return strings.TrimSpace(string(out))
	}

	git("init")
	git("config", "user.email", "dev@example.com")
	git("config", "user.name", "Dev")
	if err := os.WriteFile(filepath.Join(dir, "a.txt"), []byte("hello\n"), 0o644); err != nil {
		t.Fatalf("failed to write file: %v", err)
	}
	git("add", ".")
	git("commit", "-m", "init")
	git("tag", "v0.1.0")
	git("tag", "v0.2.0")
	git("tag", "v0.10.0")

	out, err := gitTagOutput(dir)
	if err != nil {
		t.Fatalf("gitTagOutput failed: %v", err)
	}

	got := parseGitTagList(string(out))
	want := []string{"v0.10.0", "v0.2.0", "v0.1.0"}
	if len(got) != len(want) {
		t.Fatalf("expected tags %v, got %v", want, got)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("tag %d: expected %q, got %q (all: %v)", i, want[i], got[i], got)
		}
	}
}

func TestIsNotGitRepoError(t *testing.T) {
	if !isNotGitRepoError("fatal: not a git repository (or any of the parent directories): .git") {
		t.Fatal("expected not-a-git-repo error to be detected")
	}
	if isNotGitRepoError("fatal: bad revision 'HEAD'") {
		t.Fatal("did not expect an unrelated git error to be treated as a non-repo")
	}
}
