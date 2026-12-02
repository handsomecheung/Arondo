package main

import (
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

func TestSkillInstallValidation(t *testing.T) {
	valid := skillsInstallRequest{Source: "owner/repo", Skill: "OpenDesign", Agents: []string{"codex", "claude-code", "opencode", "antigravity-cli", "pi"}}
	if err := validateSkillRequest(valid); err != nil {
		t.Fatal(err)
	}
	for _, modify := range []func(*skillsInstallRequest){
		func(r *skillsInstallRequest) { r.Source = "--all" },
		func(r *skillsInstallRequest) { r.Source = "owner/repo\n--all" },
		func(r *skillsInstallRequest) { r.Skill = "../escape" },
		func(r *skillsInstallRequest) { r.Skill = "*" },
		func(r *skillsInstallRequest) { r.Agents = []string{"claude"} },
		func(r *skillsInstallRequest) { r.Agents = []string{"codex", "codex"} },
		func(r *skillsInstallRequest) { r.Agents = nil },
	} {
		invalid := valid
		modify(&invalid)
		if validateSkillRequest(invalid) == nil {
			t.Fatalf("accepted invalid request: %+v", invalid)
		}
	}
}

func skillTestEnvironment(t *testing.T) string {
	t.Helper()
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("XDG_CONFIG_HOME", filepath.Join(home, ".config"))
	t.Setenv("CLAUDE_CONFIG_DIR", filepath.Join(home, ".claude"))
	bin := t.TempDir()
	script := `#!/usr/bin/env bash
printf 'called\n' >> "$HOME/calls"
printf '%s\n' "$@" > "$HOME/args"
agent=""
while (( $# )); do
  if [[ "$1" == "--agent" ]]; then agent="$2"; fi
  shift
done
if [[ "$agent" == "claude-code" ]]; then
  printf 'fixture install failure\n' >&2
  exit 1
fi
printf '[{"name":"opendesign","status":"installed","path":"/fixture/opendesign"}]\n'
`
	if err := os.WriteFile(filepath.Join(bin, "npx"), []byte(script), 0755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	return home
}

func TestSkillInstallationUsesArgumentsAndContinuesAfterFailure(t *testing.T) {
	home := skillTestEnvironment(t)
	source := "/source with spaces/$(touch injected);repository"
	results := installSkills(skillsInstallRequest{Source: source, Skill: "OpenDesign", Agents: []string{"codex", "claude-code", "antigravity-cli"}}, make(chan struct{}))
	if len(results) != 3 || results[0].Status != "success" || results[1].Status != "failed" || results[2].Status != "success" {
		t.Fatalf("unexpected results: %+v", results)
	}
	if !strings.Contains(results[1].Output, "fixture install failure") {
		t.Fatal("lost failure output")
	}
	args, err := os.ReadFile(filepath.Join(home, "args"))
	if err != nil {
		t.Fatal(err)
	}
	expected := []string{"--yes", "skills@" + skillsCLIVersion, "add", source, "--skill", "OpenDesign", "--rename", "opendesign", "--global", "--agent", "antigravity-cli", "--yes", "--json"}
	if !reflect.DeepEqual(strings.Split(strings.TrimSuffix(string(args), "\n"), "\n"), expected) {
		t.Fatalf("unexpected arguments: %s", args)
	}
	if _, err := os.Stat(filepath.Join(home, "injected")); !os.IsNotExist(err) {
		t.Fatal("source was interpreted as shell code")
	}
}

func TestSkillInstallationPreservesExistingSkillAndSupportsReplacement(t *testing.T) {
	home := skillTestEnvironment(t)
	directory := filepath.Join(home, ".agents", "skills", "opendesign")
	if err := os.MkdirAll(directory, 0755); err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(directory, "SKILL.md")
	if err := os.WriteFile(file, []byte("keep this"), 0644); err != nil {
		t.Fatal(err)
	}
	req := skillsInstallRequest{Source: "owner/repo", Skill: "OpenDesign", Agents: []string{"codex", "pi"}}
	for _, result := range installSkills(req, make(chan struct{})) {
		if result.Status != "skipped" || !strings.Contains(result.Output, "already exists") {
			t.Fatalf("unexpected result: %+v", result)
		}
	}
	data, err := os.ReadFile(file)
	if err != nil || string(data) != "keep this" {
		t.Fatal("existing skill changed")
	}
	if _, err := os.Stat(filepath.Join(home, "args")); !os.IsNotExist(err) {
		t.Fatal("CLI ran despite existing skill")
	}
	req.Replace = true
	for _, result := range installSkills(req, make(chan struct{})) {
		if result.Status != "success" {
			t.Fatalf("replacement failed: %+v", result)
		}
	}
}

func TestSharedSkillAgentsInstallOnlyOnce(t *testing.T) {
	home := skillTestEnvironment(t)
	req := skillsInstallRequest{Source: "owner/repo", Skill: "OpenDesign", Agents: []string{"opencode", "pi", "codex"}, Replace: true}
	results := installSkills(req, make(chan struct{}))
	if len(results) != 3 {
		t.Fatalf("unexpected results: %+v", results)
	}
	for _, result := range results {
		if result.Status != "success" {
			t.Fatalf("unexpected result: %+v", result)
		}
	}
	calls, err := os.ReadFile(filepath.Join(home, "calls"))
	if err != nil || string(calls) != "called\n" {
		t.Fatalf("shared agents invoked the CLI more than once: %q, %v", calls, err)
	}
}

func TestSkillInstallationLinksExistingCopyToNewAgents(t *testing.T) {
	home := skillTestEnvironment(t)
	canonical := filepath.Join(home, ".agents", "skills", "opendesign")
	if err := os.MkdirAll(canonical, 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(canonical, "SKILL.md"), []byte("keep existing contents"), 0644); err != nil {
		t.Fatal(err)
	}
	req := skillsInstallRequest{Source: "owner/repo", Skill: "OpenDesign", Agents: []string{"codex", "claude-code", "antigravity-cli"}}
	results := installSkills(req, make(chan struct{}))
	if results[0].Status != "skipped" || results[1].Status != "success" || results[2].Status != "success" {
		t.Fatalf("unexpected results: %+v", results)
	}
	for _, agent := range req.Agents[1:] {
		link := filepath.Join(skillAgentPaths(home)[agent], "opendesign")
		target, err := os.Readlink(link)
		if err != nil || target != canonical {
			t.Fatalf("invalid link for %s: %q, %v", agent, target, err)
		}
	}
	for _, result := range installSkills(req, make(chan struct{})) {
		if result.Status != "skipped" {
			t.Fatalf("repeat installation was not skipped: %+v", result)
		}
	}
	data, err := os.ReadFile(filepath.Join(canonical, "SKILL.md"))
	if err != nil || string(data) != "keep existing contents" {
		t.Fatal("existing skill changed")
	}
	if _, err := os.Stat(filepath.Join(home, "calls")); !os.IsNotExist(err) {
		t.Fatal("CLI ran despite reusable existing skill")
	}
}

func TestExistingSkillDoesNotPreventInstallingOtherTargets(t *testing.T) {
	home := skillTestEnvironment(t)
	existing := filepath.Join(skillAgentPaths(home)["claude-code"], "opendesign")
	if err := os.MkdirAll(existing, 0755); err != nil {
		t.Fatal(err)
	}
	req := skillsInstallRequest{Source: "owner/repo", Skill: "OpenDesign", Agents: []string{"claude-code", "antigravity-cli"}}
	results := installSkills(req, make(chan struct{}))
	if results[0].Status != "skipped" || results[1].Status != "success" {
		t.Fatalf("unexpected results: %+v", results)
	}
}

func TestSkillInstallationRequiresSuccessfulCLIReport(t *testing.T) {
	skillTestEnvironment(t)
	bin := t.TempDir()
	if err := os.WriteFile(filepath.Join(bin, "npx"), []byte("#!/usr/bin/env bash\nprintf '[]\\n'\n"), 0755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	results := installSkills(skillsInstallRequest{Source: "owner/repo", Skill: "opendesign", Agents: []string{"codex"}}, make(chan struct{}))
	if results[0].Status != "failed" {
		t.Fatal("empty successful CLI exit was accepted")
	}
}

func TestListInstalledSkills(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	bin := t.TempDir()
	script := `#!/usr/bin/env bash
if [[ "$1" == "--yes" && "$3" == "list" && "$4" == "-g" && "$5" == "--json" ]]; then
  printf '[{"name":"my-test-skill","path":"/home/test/.agents/skills/my-test-skill","scope":"global","agents":["Codex"]}]\n'
  exit 0
fi
printf 'unexpected arguments: %s\n' "$*" >&2
exit 1
`
	if err := os.WriteFile(filepath.Join(bin, "npx"), []byte(script), 0755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))

	skills, raw, err := listInstalledSkills("runner-1", make(chan struct{}))
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(skills) != 1 || skills[0].Name != "my-test-skill" {
		t.Fatalf("unexpected skills result: %+v", skills)
	}
	if !strings.Contains(raw, "my-test-skill") {
		t.Fatalf("raw output missing skill: %q", raw)
	}
}

func TestListInstalledSkillsLargeOutput(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	bin := t.TempDir()
	script := `#!/usr/bin/env bash
printf '['
for i in $(seq 1 300); do
  if [[ $i -gt 1 ]]; then printf ','; fi
  printf '{"name":"skill-%d","path":"/path/to/skill-%d","scope":"global","agents":["Codex","Claude"]}' "$i" "$i"
done
printf ']\n'
`
	if err := os.WriteFile(filepath.Join(bin, "npx"), []byte(script), 0755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))

	skills, raw, err := listInstalledSkills("runner-1", make(chan struct{}))
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(skills) != 300 {
		t.Fatalf("expected 300 skills, got %d", len(skills))
	}
	if len(raw) < 25000 {
		t.Fatalf("expected large raw output, got %d bytes", len(raw))
	}
}

func TestParseSkillFrontmatterDescription(t *testing.T) {
	cases := []struct {
		name string
		md   string
		want string
	}{
		{
			name: "inline",
			md:   "---\nname: a\ndescription: Single line description.\n---\n# Body",
			want: "Single line description.",
		},
		{
			name: "block pipe",
			md:   "---\nname: b\ndescription: |\n  Line one.\n  Line two.\ntriggers:\n  - x\n---\n",
			want: "Line one. Line two.",
		},
		{
			name: "block folded",
			md:   "---\nname: c\ndescription: >\n  Folded one\n  and two.\n---\n",
			want: "Folded one and two.",
		},
		{
			name: "double quoted",
			md:   "---\nname: d\ndescription: \"Quoted \\\"value\\\" here\"\n---\n",
			want: `Quoted "value" here`,
		},
		{
			name: "single quoted",
			md:   "---\nname: e\ndescription: 'It''s working'\n---\n",
			want: "It's working",
		},
	}

	for _, tc := range cases {
		if got := parseSkillFrontmatterDescription(tc.md); got != tc.want {
			t.Fatalf("%s: got %q, want %q", tc.name, got, tc.want)
		}
	}
}

func TestSkillDescriptionCacheSkipsUnchangedFilesAndRefreshesOnChange(t *testing.T) {
	home := t.TempDir()
	t.Setenv("ARONDO_CONFIG_DIR", filepath.Join(home, ".arondo"))
	skillDir := filepath.Join(home, ".agents", "skills", "cached-skill")
	if err := os.MkdirAll(skillDir, 0755); err != nil {
		t.Fatal(err)
	}
	skillMD := filepath.Join(skillDir, "SKILL.md")
	initialContent := "---\nname: cached-skill\ndescription: Initial description\n---\n"
	if err := os.WriteFile(skillMD, []byte(initialContent), 0644); err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(skillMD)
	if err != nil {
		t.Fatal(err)
	}

	items := []installedSkillItem{{Name: "cached-skill", Path: skillDir}}
	populateSkillDescriptions(items, home, "runner-1")
	if items[0].Description != "Initial description" {
		t.Fatalf("unexpected description: %q", items[0].Description)
	}

	// Overwrite with same byte length and restore original mtime to verify cache hit skips file read.
	sameSizeContent := "---\nname: cached-skill\ndescription: Mutated description\n---\n"
	if len(sameSizeContent) != len(initialContent) {
		t.Fatalf("test setup length mismatch: %d != %d", len(sameSizeContent), len(initialContent))
	}
	if err := os.WriteFile(skillMD, []byte(sameSizeContent), 0644); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(skillMD, info.ModTime(), info.ModTime()); err != nil {
		t.Fatal(err)
	}

	cachedItems := []installedSkillItem{{Name: "cached-skill", Path: skillDir}}
	populateSkillDescriptions(cachedItems, home, "runner-1")
	if cachedItems[0].Description != "Initial description" {
		t.Fatalf("expected cached description, got %q", cachedItems[0].Description)
	}

	// Changing file size invalidates the cache entry and reads the updated SKILL.md.
	updatedContent := "---\nname: cached-skill\ndescription: Updated longer description\n---\n"
	if err := os.WriteFile(skillMD, []byte(updatedContent), 0644); err != nil {
		t.Fatal(err)
	}
	refreshedItems := []installedSkillItem{{Name: "cached-skill", Path: skillDir}}
	populateSkillDescriptions(refreshedItems, home, "runner-1")
	if refreshedItems[0].Description != "Updated longer description" {
		t.Fatalf("expected refreshed description, got %q", refreshedItems[0].Description)
	}
}

func TestSkillUninstallValidation(t *testing.T) {
	skills, err := validateSkillUninstallRequest(skillsUninstallRequest{
		Skills: []string{"skill-a", " skill-b ", "SKILL-A"},
	})
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(skills, []string{"skill-a", "skill-b"}) {
		t.Fatalf("unexpected validated skills: %+v", skills)
	}

	for _, invalid := range [][]string{
		nil,
		{},
		{""},
		{"../escape"},
		{"*"},
		{"--all"},
	} {
		if _, err := validateSkillUninstallRequest(skillsUninstallRequest{Skills: invalid}); err == nil {
			t.Fatalf("accepted invalid uninstall skills: %+v", invalid)
		}
	}
}

func TestUninstallSkillsInvokesCLIWithAllSkillsAndGlobalFlag(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	bin := t.TempDir()
	script := `#!/usr/bin/env bash
printf '%s\n' "$@" > "$HOME/remove-args"
printf 'Successfully removed 2 skill(s)\n'
`
	if err := os.WriteFile(filepath.Join(bin, "npx"), []byte(script), 0755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))

	output, err := uninstallSkills([]string{"skill-a", "skill-b"}, make(chan struct{}))
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if !strings.Contains(output, "Successfully removed") {
		t.Fatalf("unexpected output: %q", output)
	}
	args, err := os.ReadFile(filepath.Join(home, "remove-args"))
	if err != nil {
		t.Fatal(err)
	}
	expected := []string{"--yes", "skills@" + skillsCLIVersion, "remove", "--global", "--yes", "--skill", "skill-a", "--skill", "skill-b"}
	if !reflect.DeepEqual(strings.Split(strings.TrimSuffix(string(args), "\n"), "\n"), expected) {
		t.Fatalf("unexpected arguments: %s", args)
	}
}

func TestUninstallSkillsDetectsCLIFailureOutput(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	bin := t.TempDir()
	script := `#!/usr/bin/env bash
printf 'Failed to remove 1 skill(s)\n' >&2
exit 0
`
	if err := os.WriteFile(filepath.Join(bin, "npx"), []byte(script), 0755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))

	if _, err := uninstallSkills([]string{"skill-a"}, make(chan struct{})); err == nil {
		t.Fatal("expected error when CLI logs Failed to remove")
	}
}
