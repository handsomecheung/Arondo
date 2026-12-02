package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

const skillsCLIVersion = "latest"

var skillInstallMu sync.Mutex
var skillNamePattern = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$`)

type skillsInstallRequest struct {
	Source  string   `json:"source"`
	Skill   string   `json:"skill"`
	Agents  []string `json:"agents"`
	Replace bool     `json:"replace"`
}

type skillInstallResult struct {
	Agent  string `json:"agent"`
	Status string `json:"status"`
	Output string `json:"output"`
}

func skillAgentPaths(home string) map[string]string {
	claudeHome := os.Getenv("CLAUDE_CONFIG_DIR")
	if claudeHome == "" {
		claudeHome = filepath.Join(home, ".claude")
	}
	return map[string]string{
		"codex":           filepath.Join(home, ".agents", "skills"),
		"pi":              filepath.Join(home, ".agents", "skills"),
		"claude-code":     filepath.Join(claudeHome, "skills"),
		"opencode":        filepath.Join(home, ".agents", "skills"),
		"antigravity-cli": filepath.Join(home, ".gemini", "config", "skills"),
	}
}

func validateSkillRequest(req skillsInstallRequest) error {
	if strings.TrimSpace(req.Source) == "" || len(req.Source) > 2048 || strings.HasPrefix(strings.TrimSpace(req.Source), "-") || strings.ContainsAny(req.Source, "\x00\n\r\t") || !skillNamePattern.MatchString(req.Skill) {
		return fmt.Errorf("invalid skill source or name")
	}
	paths := skillAgentPaths("")
	seen := map[string]bool{}
	if len(req.Agents) == 0 || len(req.Agents) > len(paths) {
		return fmt.Errorf("select supported agents")
	}
	for _, agent := range req.Agents {
		if _, ok := paths[agent]; !ok || seen[agent] {
			return fmt.Errorf("invalid or duplicate agent: %s", agent)
		}
		seen[agent] = true
	}
	return nil
}

func skillInstallName(name string) string {
	return strings.TrimRight(strings.ToLower(name), ".-")
}

func (h *Handler) handleSkillsInstall(msg *Message) {
	req, err := parsePayload[skillsInstallRequest](msg)
	if err == nil {
		err = validateSkillRequest(req)
	}
	if err != nil {
		h.sendError(msg.ID, "BAD_REQUEST", err.Error())
		return
	}
	if !skillInstallMu.TryLock() {
		h.sendError(msg.ID, "BUSY", "Another skill installation is running on this runner.")
		return
	}
	h.taskManager.activity.retainProcess()
	go func() {
		defer skillInstallMu.Unlock()
		defer h.taskManager.activity.end()
		results := installSkills(req, h.client.done)
		h.sendResponse(msg.ID, map[string]any{"results": results})
	}()
}

func installSkills(req skillsInstallRequest, done <-chan struct{}) []skillInstallResult {
	results := make([]skillInstallResult, 0, len(req.Agents))
	home, err := os.UserHomeDir()
	paths := skillAgentPaths(home)
	canonical := filepath.Join(home, ".agents", "skills", skillInstallName(req.Skill))
	_, canonicalErr := os.Lstat(canonical)
	canonicalExists := canonicalErr == nil
	if err == nil && canonicalErr != nil && !os.IsNotExist(canonicalErr) {
		err = canonicalErr
	}
	installed := make(map[string]skillInstallResult)
	for _, agent := range req.Agents {
		destination := filepath.Join(paths[agent], skillInstallName(req.Skill))
		if previous, ok := installed[destination]; ok {
			previous.Agent = agent
			results = append(results, previous)
			continue
		}
		result := skillInstallResult{Agent: agent, Status: "failed"}
		if err != nil {
			result.Output = err.Error()
		} else {
			result.Output, result.Status = installSkillTarget(req, agent, home, destination, canonical, canonicalExists, done)
		}
		installed[destination] = result
		results = append(results, result)
	}
	return results
}

func installSkillTarget(req skillsInstallRequest, agent, home, destination, canonical string, canonicalExists bool, done <-chan struct{}) (string, string) {
	if !req.Replace {
		if _, err := os.Lstat(destination); err == nil {
			return destination + " already exists. Skipped without changing files. Enable Replace existing skill to update it.", "skipped"
		} else if !os.IsNotExist(err) {
			return err.Error(), "failed"
		}
		if canonicalExists {
			if _, err := os.Stat(filepath.Join(canonical, "SKILL.md")); err != nil {
				return "Cannot link existing shared skill: " + err.Error(), "failed"
			}
			if err := os.MkdirAll(filepath.Dir(destination), 0755); err != nil {
				return err.Error(), "failed"
			}
			if err := os.Symlink(canonical, destination); err != nil {
				return err.Error(), "failed"
			}
			return "Linked " + destination + " to the existing shared skill at " + canonical + " without replacing its contents.", "success"
		}
	}
	return runSkillInstall(req, agent, home, done)
}

func runSkillInstall(req skillsInstallRequest, agent, home string, done <-chan struct{}) (string, string) {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	go func() {
		select {
		case <-done:
			cancel()
		case <-ctx.Done():
		}
	}()
	source := strings.TrimSpace(req.Source)
	if strings.HasPrefix(source, "~/") {
		source = filepath.Join(home, source[2:])
	}
	cmd := exec.CommandContext(ctx, "npx", "--yes", "skills@"+skillsCLIVersion, "add", source, "--skill", req.Skill, "--rename", skillInstallName(req.Skill), "--global", "--agent", agent, "--yes", "--json")
	cmd.Dir = home
	cmd.Env = append(os.Environ(), "NO_COLOR=1", "DISABLE_TELEMETRY=1", "GIT_TERMINAL_PROMPT=0", "npm_config_update_notifier=false")
	cmd.WaitDelay = 2 * time.Second
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Cancel = func() error { return syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL) }
	output := &skillOutput{}
	diagnostics := &skillOutput{}
	cmd.Stdout, cmd.Stderr = output, diagnostics
	err := cmd.Run()
	log := diagnostics.text + output.text
	if err != nil {
		if ctx.Err() != nil {
			return log + "\nInstallation stopped: " + ctx.Err().Error(), "failed"
		}
		return log + "\n" + err.Error(), "failed"
	}
	var installed []struct {
		Name   string `json:"name"`
		Status string `json:"status"`
		Path   string `json:"path"`
	}
	if err := json.Unmarshal([]byte(output.text), &installed); err != nil || len(installed) != 1 || installed[0].Status != "installed" || installed[0].Name != skillInstallName(req.Skill) || installed[0].Path == "" {
		return log + "\nThe Skills CLI did not report a successful installation of the requested skill.", "failed"
	}
	return log, "success"
}

type skillOutput struct{ text string }

func (b *skillOutput) Write(p []byte) (int, error) {
	const max = 32 * 1024
	b.text += string(p)
	if len(b.text) > max {
		b.text = b.text[len(b.text)-max:]
	}
	return len(p), nil
}

type skillsUninstallRequest struct {
	Skills []string `json:"skills"`
}

func validateSkillUninstallRequest(req skillsUninstallRequest) ([]string, error) {
	if len(req.Skills) == 0 || len(req.Skills) > 500 {
		return nil, fmt.Errorf("select at least one skill")
	}
	seen := make(map[string]bool, len(req.Skills))
	skills := make([]string, 0, len(req.Skills))
	for _, raw := range req.Skills {
		name := strings.TrimSpace(raw)
		if !skillNamePattern.MatchString(name) {
			return nil, fmt.Errorf("invalid skill name: %s", raw)
		}
		key := strings.ToLower(name)
		if seen[key] {
			continue
		}
		seen[key] = true
		skills = append(skills, name)
	}
	if len(skills) == 0 {
		return nil, fmt.Errorf("select at least one skill")
	}
	return skills, nil
}

func (h *Handler) handleSkillsUninstall(msg *Message) {
	req, err := parsePayload[skillsUninstallRequest](msg)
	var skills []string
	if err == nil {
		skills, err = validateSkillUninstallRequest(req)
	}
	if err != nil {
		h.sendError(msg.ID, "BAD_REQUEST", err.Error())
		return
	}
	if !skillInstallMu.TryLock() {
		h.sendError(msg.ID, "BUSY", "Another skill operation is running on this runner.")
		return
	}
	h.taskManager.activity.retainProcess()
	go func() {
		defer skillInstallMu.Unlock()
		defer h.taskManager.activity.end()
		output, err := uninstallSkills(skills, h.client.done)
		if err != nil {
			h.sendError(msg.ID, "SKILLS_UNINSTALL_FAILED", err.Error())
			return
		}
		h.sendResponse(msg.ID, map[string]any{
			"skills": skills,
			"output": output,
		})
	}()
}

func uninstallSkills(skills []string, done <-chan struct{}) (string, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return "", err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	go func() {
		select {
		case <-done:
			cancel()
		case <-ctx.Done():
		}
	}()

	args := make([]string, 0, 5+len(skills)*2)
	args = append(args, "--yes", "skills@"+skillsCLIVersion, "remove", "--global", "--yes")
	for _, skill := range skills {
		args = append(args, "--skill", skill)
	}

	cmd := exec.CommandContext(ctx, "npx", args...)
	cmd.Dir = home
	cmd.Env = append(os.Environ(), "NO_COLOR=1", "DISABLE_TELEMETRY=1", "GIT_TERMINAL_PROMPT=0", "npm_config_update_notifier=false")
	cmd.WaitDelay = 2 * time.Second
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Cancel = func() error { return syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL) }
	output := &skillOutput{}
	diagnostics := &skillOutput{}
	cmd.Stdout, cmd.Stderr = output, diagnostics
	cmdErr := cmd.Run()
	log := diagnostics.text + output.text
	if cmdErr != nil {
		if ctx.Err() != nil {
			return log + "\nUninstallation stopped: " + ctx.Err().Error(), fmt.Errorf("failed to uninstall skills: %s", ctx.Err().Error())
		}
		errMsg := strings.TrimSpace(log)
		if errMsg == "" {
			errMsg = cmdErr.Error()
		}
		return log + "\n" + cmdErr.Error(), fmt.Errorf("failed to uninstall skills: %s", errMsg)
	}
	if strings.Contains(log, "Failed to remove") {
		return log, fmt.Errorf("failed to uninstall skills: %s", strings.TrimSpace(log))
	}
	return log, nil
}

type installedSkillItem struct {
	Name        string   `json:"name"`
	Path        string   `json:"path"`
	Description string   `json:"description,omitempty"`
	Scope       string   `json:"scope,omitempty"`
	Agents      []string `json:"agents,omitempty"`
	Source      string   `json:"source,omitempty"`
	SourceURL   string   `json:"sourceUrl,omitempty"`
	SourceType  string   `json:"sourceType,omitempty"`
	RenamedFrom *string  `json:"renamedFrom,omitempty"`
	Status      string   `json:"status,omitempty"`
}

type skillsListRequest struct {
	RunnerID string `json:"runnerId"`
}

func (h *Handler) handleSkillsList(msg *Message) {
	h.taskManager.activity.retainProcess()
	go func() {
		defer h.taskManager.activity.end()
		req, _ := parsePayload[skillsListRequest](msg)
		skills, raw, err := listInstalledSkills(req.RunnerID, h.client.done)
		if err != nil {
			h.sendError(msg.ID, "SKILLS_LIST_FAILED", err.Error())
			return
		}
		h.sendResponse(msg.ID, map[string]any{
			"skills": skills,
			"raw":    raw,
		})
	}()
}

func listInstalledSkills(runnerID string, done <-chan struct{}) ([]installedSkillItem, string, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return nil, "", err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 1*time.Minute)
	defer cancel()
	go func() {
		select {
		case <-done:
			cancel()
		case <-ctx.Done():
		}
	}()

	cmd := exec.CommandContext(ctx, "npx", "--yes", "skills@"+skillsCLIVersion, "list", "-g", "--json")
	cmd.Dir = home
	cmd.Env = append(os.Environ(), "NO_COLOR=1", "DISABLE_TELEMETRY=1", "GIT_TERMINAL_PROMPT=0", "npm_config_update_notifier=false")
	cmd.WaitDelay = 2 * time.Second
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Cancel = func() error { return syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL) }

	var output bytes.Buffer
	var diagnostics bytes.Buffer
	cmd.Stdout, cmd.Stderr = &output, &diagnostics
	cmdErr := cmd.Run()
	rawText := strings.TrimSpace(output.String())
	if rawText == "" && diagnostics.Len() > 0 {
		rawText = strings.TrimSpace(diagnostics.String())
	}

	if cmdErr != nil {
		errMsg := strings.TrimSpace(diagnostics.String() + "\n" + output.String())
		if errMsg == "" {
			errMsg = cmdErr.Error()
		}
		return nil, rawText, fmt.Errorf("failed to list skills: %s", errMsg)
	}

	rawBytes := output.Bytes()
	jsonBytes := extractJSONArray(rawBytes)

	var skills []installedSkillItem
	if err := json.Unmarshal(jsonBytes, &skills); err != nil {
		return []installedSkillItem{}, rawText, nil
	}
	if skills == nil {
		skills = []installedSkillItem{}
	}
	populateSkillDescriptions(skills, home, runnerID)
	return skills, rawText, nil
}

var skillDescCacheMu sync.Mutex

type skillDescriptionCacheEntry struct {
	ModTimeUnixNano int64  `json:"modTimeUnixNano"`
	Size            int64  `json:"size"`
	Description     string `json:"description"`
}

// skillDescriptionCachePath returns the per-runner descriptions cache path, or
// "" when runnerID is not a safe single path segment.
func skillDescriptionCachePath(home, runnerID string) string {
	if runnerID == "" || runnerID == "." || runnerID == ".." || strings.ContainsAny(runnerID, "/\\\x00") {
		return ""
	}
	configDir := os.Getenv("ARONDO_CONFIG_DIR")
	if configDir == "" {
		configDir = filepath.Join(home, ".arondo")
	}
	return filepath.Join(configDir, "cache", "skills", "runners", runnerID, "descriptions.json")
}

func populateSkillDescriptions(skills []installedSkillItem, home, runnerID string) {
	if len(skills) == 0 {
		return
	}
	skillDescCacheMu.Lock()
	defer skillDescCacheMu.Unlock()

	cachePath := skillDescriptionCachePath(home, runnerID)
	cache := make(map[string]skillDescriptionCacheEntry)
	if raw, err := readOptionalFile(cachePath); err == nil {
		_ = json.Unmarshal(raw, &cache)
	}

	dirty := false
	seen := make(map[string]bool, len(skills))

	for i := range skills {
		skillPath := strings.TrimSpace(skills[i].Path)
		if skillPath == "" {
			continue
		}
		if strings.HasPrefix(skillPath, "~/") {
			skillPath = filepath.Join(home, skillPath[2:])
		}
		seen[skillPath] = true

		skillMD := filepath.Join(skillPath, "SKILL.md")
		info, err := os.Stat(skillMD)
		if err != nil {
			if _, ok := cache[skillPath]; ok {
				delete(cache, skillPath)
				dirty = true
			}
			continue
		}

		modTime := info.ModTime().UnixNano()
		size := info.Size()
		if cached, ok := cache[skillPath]; ok && cached.ModTimeUnixNano == modTime && cached.Size == size {
			skills[i].Description = cached.Description
			continue
		}

		desc := readSkillFrontmatterDescription(skillMD)
		skills[i].Description = desc
		cache[skillPath] = skillDescriptionCacheEntry{
			ModTimeUnixNano: modTime,
			Size:            size,
			Description:     desc,
		}
		dirty = true
	}

	for pathKey := range cache {
		if !seen[pathKey] {
			delete(cache, pathKey)
			dirty = true
		}
	}

	if !dirty || cachePath == "" {
		return
	}
	if err := os.MkdirAll(filepath.Dir(cachePath), 0o755); err != nil {
		return
	}
	encoded, err := json.Marshal(cache)
	if err != nil {
		return
	}
	tmpPath := cachePath + ".tmp"
	if err := os.WriteFile(tmpPath, encoded, 0o644); err != nil {
		return
	}
	_ = os.Rename(tmpPath, cachePath)
}

func readSkillFrontmatterDescription(path string) string {
	f, err := os.Open(path)
	if err != nil {
		return ""
	}
	defer f.Close()

	// Frontmatter is always near the top; cap reads at 16 KiB to keep parsing bounded.
	data, err := io.ReadAll(io.LimitReader(f, 16*1024))
	if err != nil {
		return ""
	}
	return parseSkillFrontmatterDescription(string(data))
}

func parseSkillFrontmatterDescription(content string) string {
	content = strings.TrimPrefix(content, "\xef\xbb\xbf")
	content = strings.ReplaceAll(content, "\r\n", "\n")
	lines := strings.Split(content, "\n")
	if len(lines) == 0 || strings.TrimSpace(lines[0]) != "---" {
		return ""
	}

	endIdx := len(lines)
	for i := 1; i < len(lines); i++ {
		if strings.TrimSpace(lines[i]) == "---" {
			endIdx = i
			break
		}
	}

	fmLines := lines[1:endIdx]
	for i := 0; i < len(fmLines); i++ {
		line := fmLines[i]
		if !strings.HasPrefix(line, "description:") {
			continue
		}
		rawVal := strings.TrimSpace(strings.TrimPrefix(line, "description:"))
		if rawVal == "" || rawVal == "|" || rawVal == "|-" || rawVal == "|+" || rawVal == ">" || rawVal == ">-" || rawVal == ">+" {
			var block []string
			for j := i + 1; j < len(fmLines); j++ {
				next := fmLines[j]
				trimmed := strings.TrimSpace(next)
				if trimmed == "" {
					continue
				}
				if next[0] != ' ' && next[0] != '\t' {
					break
				}
				block = append(block, trimmed)
			}
			return strings.Join(block, " ")
		}

		if strings.HasPrefix(rawVal, "\"") && strings.HasSuffix(rawVal, "\"") && len(rawVal) >= 2 {
			if unquoted, err := strconv.Unquote(rawVal); err == nil {
				return strings.Join(strings.Fields(unquoted), " ")
			}
			return strings.Join(strings.Fields(rawVal[1:len(rawVal)-1]), " ")
		}
		if strings.HasPrefix(rawVal, "'") && strings.HasSuffix(rawVal, "'") && len(rawVal) >= 2 {
			unquoted := strings.ReplaceAll(rawVal[1:len(rawVal)-1], "''", "'")
			return strings.Join(strings.Fields(unquoted), " ")
		}

		parts := []string{rawVal}
		for j := i + 1; j < len(fmLines); j++ {
			next := fmLines[j]
			trimmed := strings.TrimSpace(next)
			if trimmed == "" {
				continue
			}
			if next[0] != ' ' && next[0] != '\t' {
				break
			}
			parts = append(parts, trimmed)
		}
		return strings.Join(parts, " ")
	}
	return ""
}

func extractJSONArray(data []byte) []byte {
	start := bytes.IndexByte(data, '[')
	end := bytes.LastIndexByte(data, ']')
	if start != -1 && end != -1 && end > start {
		return data[start : end+1]
	}
	return data
}

func readOptionalFile(path string) ([]byte, error) {
	if path == "" {
		return nil, os.ErrNotExist
	}
	return os.ReadFile(path)
}
