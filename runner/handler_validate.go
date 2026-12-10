package main

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

const (
	scriptValidationSentinel = "__ARONDO_CHECK__"
	scriptValidationTimeout  = 8 * time.Second
	scriptValidationMaxItems = 500
)

type scriptCheckItem struct {
	Kind  string `json:"kind"`
	Value string `json:"value"`
}

type execValidateRequest struct {
	WorkDir string            `json:"workDir"`
	Items   []scriptCheckItem `json:"items"`
}

type execValidateResponse struct {
	OK      bool   `json:"ok"`
	Results []bool `json:"results"`
}

func (h *Handler) handleExecValidate(msg *Message) {
	req, err := parsePayload[execValidateRequest](msg)
	if err != nil {
		h.sendError(msg.ID, "INTERNAL", "invalid payload: "+err.Error())
		return
	}
	if len(req.Items) > scriptValidationMaxItems {
		h.sendError(msg.ID, "BAD_REQUEST", "too many validation items")
		return
	}

	results, err := validateScriptItems(req.WorkDir, req.Items)
	if err != nil {
		h.sendError(msg.ID, "INTERNAL", "failed to validate script items: "+err.Error())
		return
	}

	h.sendResponse(msg.ID, execValidateResponse{OK: true, Results: results})
}

func validateScriptItems(workDir string, items []scriptCheckItem) ([]bool, error) {
	if len(items) == 0 {
		return []bool{}, nil
	}

	shell := defaultShell()
	switch filepath.Base(shell) {
	case "zsh", "bash", "sh", "dash", "ksh":
		return validateWithPOSIXShell(shell, workDir, items)
	default:
		// Unknown shells may use a different syntax. Validate paths directly
		// and conservatively keep command names so valid entries are not hidden.
		return validateWithoutShell(workDir, items)
	}
}

func validateWithPOSIXShell(shell, workDir string, items []scriptCheckItem) ([]bool, error) {
	script := `
while [ "$#" -ge 2 ]; do
  kind=$1
  value=$2
  shift 2
  case "$kind" in
    path)
      case "$value" in "~/"*) value="$HOME/${value#\~/}" ;; esac
      if [ -f "$value" ] && [ -x "$value" ]; then ok=1; else ok=0; fi
      ;;
    dir)
      case "$value" in "~/"*) value="$HOME/${value#\~/}" ;; esac
      if [ -d "$value" ]; then ok=1; else ok=0; fi
      ;;
    *)
      if command -v -- "$value" >/dev/null 2>&1; then ok=1; else ok=0; fi
      ;;
  esac
  printf '__ARONDO_CHECK__%s\n' "$ok"
done
`

	flag := "-c"
	if filepath.Base(shell) == "zsh" {
		flag = "-ic"
	}
	args := []string{flag, script, "arondo-check"}
	for _, item := range items {
		args = append(args, item.Kind, item.Value)
	}

	ctx, cancel := context.WithTimeout(context.Background(), scriptValidationTimeout)
	defer cancel()

	cmd := exec.CommandContext(ctx, shell, args...)
	if workDir != "" {
		cmd.Dir = workDir
	}
	out, err := cmd.Output()
	if err != nil {
		if ctx.Err() != nil {
			return nil, fmt.Errorf("validation timed out")
		}
		return nil, fmt.Errorf("validation shell failed: %w", err)
	}

	results := make([]bool, 0, len(items))
	for _, line := range strings.Split(string(out), "\n") {
		line = strings.TrimSpace(line)
		if !strings.HasPrefix(line, scriptValidationSentinel) {
			continue
		}
		results = append(results, strings.TrimPrefix(line, scriptValidationSentinel) == "1")
	}
	if len(results) != len(items) {
		return nil, fmt.Errorf("validation returned %d results for %d items", len(results), len(items))
	}
	return results, nil
}

func validateWithoutShell(workDir string, items []scriptCheckItem) ([]bool, error) {
	results := make([]bool, len(items))
	for i, item := range items {
		value := item.Value
		if strings.HasPrefix(value, "~/") {
			home, err := os.UserHomeDir()
			if err != nil {
				return nil, fmt.Errorf("resolve home directory: %w", err)
			}
			value = filepath.Join(home, value[2:])
		}
		if !filepath.IsAbs(value) && workDir != "" {
			value = filepath.Join(workDir, value)
		}

		switch item.Kind {
		case "dir":
			info, err := os.Stat(value)
			results[i] = err == nil && info.IsDir()
		case "path":
			info, err := os.Stat(value)
			results[i] = err == nil && info.Mode().IsRegular() && isExecutableMode(info.Mode())
		default:
			// Keep commands when the shell semantics are unknown.
			results[i] = true
		}
	}
	return results, nil
}

func isExecutableMode(mode os.FileMode) bool {
	if runtime.GOOS == "windows" {
		return true
	}
	return mode.Perm()&0111 != 0
}
