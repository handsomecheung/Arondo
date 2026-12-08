package main

import (
	"bytes"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

type gitDiffRequest struct {
	WorkDir    string `json:"workDir"`
	CommitHash string `json:"commitHash,omitempty"`
}

type gitStatusResponse struct {
	OK         bool   `json:"ok"`
	HasChanges bool   `json:"hasChanges"`
	IsGitRepo  bool   `json:"isGitRepo"`
	Branch     string `json:"branch,omitempty"`
	StatusText string `json:"statusText,omitempty"`
	Error      string `json:"error,omitempty"`
}

type gitDiffResponse struct {
	OK         bool   `json:"ok"`
	HasChanges bool   `json:"hasChanges"`
	Diff       string `json:"diff"`
	HTML       string `json:"html,omitempty"`
}

type gitLogRequest struct {
	WorkDir string `json:"workDir"`
	Limit   int    `json:"limit,omitempty"`
}

type gitCommit struct {
	Hash    string   `json:"hash"`
	Author  string   `json:"author"`
	Email   string   `json:"email"`
	Date    string   `json:"date"`
	Subject string   `json:"subject"`
	Tags    []string `json:"tags,omitempty"`
}

type gitLogResponse struct {
	OK      bool        `json:"ok"`
	Commits []gitCommit `json:"commits"`
	Error   string      `json:"error,omitempty"`
}

const maxGitTags = 1000

type gitTagsRequest struct {
	WorkDir string `json:"workDir"`
	Limit   int    `json:"limit,omitempty"`
}

type gitTagsResponse struct {
	OK        bool     `json:"ok"`
	IsGitRepo bool     `json:"isGitRepo"`
	Tags      []string `json:"tags"`
	Total     int      `json:"total"`
	Truncated bool     `json:"truncated,omitempty"`
	Error     string   `json:"error,omitempty"`
}

func (h *Handler) handleGitStatus(msg *Message) {
	req, err := parsePayload[gitDiffRequest](msg)
	if err != nil {
		h.sendError(msg.ID, "INTERNAL", "invalid payload: "+err.Error())
		return
	}

	cmd := execCommand("git", "status", "--porcelain", ".")
	cmd.Dir = req.WorkDir
	out, err := cmd.CombinedOutput()

	if err != nil {
		errMsg := string(out) + err.Error()
		isNotGitRepo := strings.Contains(errMsg, "not a git repository") || strings.Contains(errMsg, "fatal:")
		h.sendResponse(msg.ID, gitStatusResponse{
			OK:         true,
			HasChanges: false,
			IsGitRepo:  !isNotGitRepo,
			Error:      errMsg,
		})
		return
	}

	statusText := strings.TrimSpace(string(out))
	const maxStatusBytes = 8192
	if len(statusText) > maxStatusBytes {
		statusText = statusText[:maxStatusBytes] + "\n... (truncated)"
	}

	branch := ""
	branchCmd := execCommand("git", "rev-parse", "--abbrev-ref", "HEAD")
	branchCmd.Dir = req.WorkDir
	if branchOut, branchErr := branchCmd.Output(); branchErr == nil {
		branch = strings.TrimSpace(string(branchOut))
	}

	h.sendResponse(msg.ID, gitStatusResponse{
		OK:         true,
		HasChanges: statusText != "",
		IsGitRepo:  true,
		Branch:     branch,
		StatusText: statusText,
	})
}

func (h *Handler) handleGitDiff(msg *Message) {
	req, err := parsePayload[gitDiffRequest](msg)
	if err != nil {
		h.sendError(msg.ID, "INTERNAL", "invalid payload: "+err.Error())
		return
	}

	var out []byte
	if req.CommitHash != "" {
		cmd := execCommand("git", "show", "--no-color", req.CommitHash, "--", ".")
		cmd.Dir = req.WorkDir
		var errShow error
		out, errShow = cmd.Output()
		if errShow != nil {
			h.sendError(msg.ID, "INTERNAL", "git show failed: "+errShow.Error())
			return
		}
	} else {
		cmd := execCommand("git", "diff", "HEAD", "--", ".")
		cmd.Dir = req.WorkDir
		var errDiff error
		out, errDiff = cmd.Output()

		if errDiff != nil {
			// Fallback: try git diff without HEAD (for repos with no commits)
			cmd2 := execCommand("git", "diff", "--", ".")
			cmd2.Dir = req.WorkDir
			out2, err2 := cmd2.Output()
			if err2 != nil {
				h.sendError(msg.ID, "INTERNAL", "git diff failed: "+errDiff.Error())
				return
			}
			out = out2
		}

		diff := string(out)

		untrackedCmd := execCommand("git", "ls-files", "--others", "--exclude-standard", ".")
		untrackedCmd.Dir = req.WorkDir
		if untrackedOut, err := untrackedCmd.Output(); err == nil {
			for _, f := range strings.Split(strings.TrimSpace(string(untrackedOut)), "\n") {
				f = strings.TrimSpace(f)
				if f == "" {
					continue
				}
				diff += buildNewFileDiff(req.WorkDir, f)
			}
		}
		out = []byte(diff)
	}

	diff := string(out)

	h.sendResponse(msg.ID, gitDiffResponse{
		OK:         true,
		HasChanges: strings.TrimSpace(diff) != "",
		Diff:       diff,
	})
}

func (h *Handler) handleGitLog(msg *Message) {
	req, err := parsePayload[gitLogRequest](msg)
	if err != nil {
		h.sendError(msg.ID, "INTERNAL", "invalid payload: "+err.Error())
		return
	}

	limit := req.Limit
	if limit <= 0 {
		limit = 50
	}

	cmd := execCommand("git", "log", "-n", fmt.Sprintf("%d", limit), "--format=%H|%an|%ae|%aI|%d|%s")
	cmd.Dir = req.WorkDir
	out, err := cmd.Output()
	if err != nil {
		h.sendResponse(msg.ID, gitLogResponse{
			OK:    false,
			Error: err.Error(),
		})
		return
	}

	h.sendResponse(msg.ID, gitLogResponse{
		OK:      true,
		Commits: parseGitLogOutput(string(out)),
	})
}

// parseGitLogOutput parses the NUL-free, pipe-delimited output produced by
// `git log --format=%H|%an|%ae|%aI|%d|%s`. Decorations (%d) come before the
// subject so that subjects containing "|" survive the SplitN boundary.
func parseGitLogOutput(out string) []gitCommit {
	commits := []gitCommit{}
	for _, line := range strings.Split(strings.TrimSpace(out), "\n") {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		parts := strings.SplitN(line, "|", 6)
		if len(parts) < 6 {
			continue
		}
		commits = append(commits, gitCommit{
			Hash:    parts[0],
			Author:  parts[1],
			Email:   parts[2],
			Date:    parts[3],
			Subject: parts[5],
			Tags:    parseDecorationTags(parts[4]),
		})
	}
	return commits
}

// parseDecorationTags extracts tag names from git's `%d` decoration, e.g.
// " (HEAD -> dev, tag: v0.4.0, origin/dev)".
func parseDecorationTags(decoration string) []string {
	decoration = strings.TrimSpace(decoration)
	decoration = strings.TrimPrefix(decoration, "(")
	decoration = strings.TrimSuffix(decoration, ")")

	tags := []string{}
	for _, ref := range strings.Split(decoration, ",") {
		ref = strings.TrimSpace(ref)
		name, ok := strings.CutPrefix(ref, "tag: ")
		if !ok {
			continue
		}
		if name = strings.TrimSpace(name); name != "" {
			tags = append(tags, name)
		}
	}
	return tags
}

func (h *Handler) handleGitTags(msg *Message) {
	req, err := parsePayload[gitTagsRequest](msg)
	if err != nil {
		h.sendError(msg.ID, "INTERNAL", "invalid payload: "+err.Error())
		return
	}

	out, err := gitTagOutput(req.WorkDir)
	if err != nil {
		errMsg := err.Error()
		h.sendResponse(msg.ID, gitTagsResponse{
			OK:        true,
			IsGitRepo: !isNotGitRepoError(errMsg),
			Tags:      []string{},
			Error:     errMsg,
		})
		return
	}

	all := parseGitTagList(string(out))
	limit := req.Limit
	if limit <= 0 || limit > maxGitTags {
		limit = maxGitTags
	}
	tags := all
	truncated := false
	if len(tags) > limit {
		tags = tags[:limit]
		truncated = true
	}

	h.sendResponse(msg.ID, gitTagsResponse{
		OK:        true,
		IsGitRepo: true,
		Tags:      tags,
		Total:     len(all),
		Truncated: truncated,
	})
}

// gitTagOutput lists tags newest-first when possible, falling back to the
// default ordering for old Git versions that reject version sorting.
func gitTagOutput(workDir string) ([]byte, error) {
	cmd := execCommand("git", "tag", "--list", "--sort=-v:refname")
	cmd.Dir = workDir
	if out, err := cmd.Output(); err == nil {
		return out, nil
	}

	fallback := execCommand("git", "tag", "--list")
	fallback.Dir = workDir
	out, err := fallback.CombinedOutput()
	if err != nil {
		msg := strings.TrimSpace(string(out))
		if msg == "" {
			msg = err.Error()
		}
		return out, fmt.Errorf("%s", msg)
	}
	return out, nil
}

func parseGitTagList(out string) []string {
	tags := []string{}
	for _, line := range strings.Split(strings.TrimSpace(out), "\n") {
		if tag := strings.TrimSpace(line); tag != "" {
			tags = append(tags, tag)
		}
	}
	return tags
}

func isNotGitRepoError(errMsg string) bool {
	return strings.Contains(errMsg, "not a git repository")
}

func buildNewFileDiff(workDir, filePath string) string {
	content, err := os.ReadFile(filepath.Join(workDir, filePath))
	if err != nil {
		return ""
	}

	if bytes.IndexByte(content, 0) >= 0 {
		return fmt.Sprintf("diff --git a/%s b/%s\nnew file mode 100644\nBinary files /dev/null and b/%s differ\n",
			filePath, filePath, filePath)
	}

	text := string(content)
	lines := strings.Split(text, "\n")
	endsWithNewline := strings.HasSuffix(text, "\n")
	if endsWithNewline && len(lines) > 0 && lines[len(lines)-1] == "" {
		lines = lines[:len(lines)-1]
	}

	var b strings.Builder
	fmt.Fprintf(&b, "diff --git a/%s b/%s\n", filePath, filePath)
	b.WriteString("new file mode 100644\n")
	b.WriteString("--- /dev/null\n")
	fmt.Fprintf(&b, "+++ b/%s\n", filePath)
	fmt.Fprintf(&b, "@@ -0,0 +1,%d @@\n", len(lines))
	for i, line := range lines {
		fmt.Fprintf(&b, "+%s\n", line)
		if i == len(lines)-1 && !endsWithNewline {
			b.WriteString("\\ No newline at end of file\n")
		}
	}
	return b.String()
}
