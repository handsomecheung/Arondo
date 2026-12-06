package main

import (
	"encoding/base64"
	"os"
	"regexp"
	"strconv"
	"strings"
	"syscall"
)

type execAgentRequest struct {
	TaskID       string   `json:"taskId"`
	Command      string   `json:"command"`
	Args         []string `json:"args,omitempty"`
	WorkDir      string   `json:"workDir"`
	Env          []string `json:"env,omitempty"`
	Prompt       string   `json:"prompt,omitempty"`
	PromptEnvVar string   `json:"promptEnvVar,omitempty"`
	AgentType    string   `json:"agentType,omitempty"`
}

type execScriptRequest struct {
	TaskID  string `json:"taskId"`
	Command string `json:"command"`
	WorkDir string `json:"workDir"`
	Cols    uint16 `json:"cols,omitempty"`
	Rows    uint16 `json:"rows,omitempty"`
}

type execCancelRequest struct {
	TaskID string `json:"taskId"`
	Signal string `json:"signal,omitempty"`
}

type execStartResponse struct {
	OK     bool   `json:"ok"`
	TaskID string `json:"taskId"`
	PID    int    `json:"pid"`
}

func (h *Handler) handleExecAgent(msg *Message) {
	req, err := parsePayload[execAgentRequest](msg)
	if err != nil {
		h.sendError(msg.ID, "INTERNAL", "invalid payload: "+err.Error())
		return
	}

	command := req.Command
	args := req.Args
	if len(args) == 0 && command != "" {
		args = []string{"-c", command}
		command = "bash"
	}

	env := req.Env
	var promptFile string
	if req.Prompt != "" && req.PromptEnvVar != "" {
		f, err := os.CreateTemp("", "arondo-prompt-*.txt")
		if err != nil {
			h.sendError(msg.ID, "INTERNAL", "failed to create prompt file: "+err.Error())
			return
		}
		if _, err := f.WriteString(req.Prompt); err != nil {
			f.Close()
			os.Remove(f.Name())
			h.sendError(msg.ID, "INTERNAL", "failed to write prompt file: "+err.Error())
			return
		}
		f.Close()
		promptFile = f.Name()
		env = append(env, req.PromptEnvVar+"="+promptFile)
	}

	var agyLogFile string
	if req.AgentType == "antigravity" {
		f, err := os.CreateTemp("", "arondo-agy-*.log")
		if err != nil {
			if promptFile != "" {
				os.Remove(promptFile)
			}
			h.sendError(msg.ID, "INTERNAL", "failed to create agy log file: "+err.Error())
			return
		}
		agyLogFile = f.Name()
		f.Close()
		if len(req.Args) == 0 {
			args[1] += " --log-file " + strconv.Quote(agyLogFile)
		} else {
			args = append(args, "--log-file", agyLogFile)
		}
	}

	var pid int
	pid, err = h.taskManager.SpawnPiped(SpawnPipedOptions{
		TaskID:  req.TaskID,
		Command: command,
		Args:    args,
		WorkDir: req.WorkDir,
		Env:     env,
		OnStdout: func(data []byte) {
			h.sendStream("exec.output", map[string]string{
				"taskId":   req.TaskID,
				"data":     base64.StdEncoding.EncodeToString(data),
				"encoding": "base64",
				"stream":   "stdout",
			})
		},
		OnStderr: func(data []byte) {
			h.sendStream("exec.output", map[string]string{
				"taskId":   req.TaskID,
				"data":     base64.StdEncoding.EncodeToString(data),
				"encoding": "base64",
				"stream":   "stderr",
			})
		},
		OnExit: func(exitCode int) {
			if promptFile != "" {
				os.Remove(promptFile)
			}
			agyConvID := extractAgyConversationID(agyLogFile)
			if agyLogFile != "" {
				os.Remove(agyLogFile)
			}
			payload := map[string]any{
				"taskId":   req.TaskID,
				"exitCode": exitCode,
			}
			if agyConvID != "" {
				payload["agyConversationId"] = agyConvID
			}
			h.sendEvent("exec.exit", payload)
		},
	})

	if err != nil {
		if agyLogFile != "" {
			os.Remove(agyLogFile)
		}
		if promptFile != "" {
			os.Remove(promptFile)
		}
		h.sendError(msg.ID, "INTERNAL", "failed to start agent: "+err.Error())
		return
	}

	logDebugf("started agent task %s (pid=%d): %s", req.TaskID, pid, req.Command)
	h.sendResponse(msg.ID, execStartResponse{OK: true, TaskID: req.TaskID, PID: pid})
}

var convIDRe = regexp.MustCompile(`Created conversation ([0-9a-f-]{36})`)

func extractAgyConversationID(logFile string) string {
	if logFile == "" {
		return ""
	}
	content, err := os.ReadFile(logFile)
	if err != nil {
		return ""
	}
	match := convIDRe.FindStringSubmatch(string(content))
	if len(match) > 1 {
		return match[1]
	}
	return ""
}

func (h *Handler) handleExecScript(msg *Message) {
	req, err := parsePayload[execScriptRequest](msg)
	if err != nil {
		h.sendError(msg.ID, "INTERNAL", "invalid payload: "+err.Error())
		return
	}

	shell, args := scriptShell(req.Command)
	pid, err := h.taskManager.Spawn(SpawnOptions{
		TaskID:  req.TaskID,
		Command: shell,
		Args:    args,
		WorkDir: req.WorkDir,
		Cols:    req.Cols,
		Rows:    req.Rows,
		OnData: func(data []byte) {
			h.sendStream("exec.output", map[string]string{
				"taskId":   req.TaskID,
				"data":     base64.StdEncoding.EncodeToString(data),
				"encoding": "base64",
			})
		},
		OnExit: func(exitCode int) {
			h.sendEvent("exec.exit", map[string]any{
				"taskId":   req.TaskID,
				"exitCode": exitCode,
			})
		},
		OnInputWaitChange: func(waiting bool) {
			h.sendEvent("exec.inputWait", map[string]any{
				"taskId":  req.TaskID,
				"waiting": waiting,
			})
		},
	})

	if err != nil {
		h.sendError(msg.ID, "INTERNAL", "failed to start script: "+err.Error())
		return
	}

	logInfof("started script task %s (pid=%d): %s", req.TaskID, pid, req.Command)
	h.sendResponse(msg.ID, execStartResponse{OK: true, TaskID: req.TaskID, PID: pid})
}

func (h *Handler) handleExecCancel(msg *Message) {
	req, err := parsePayload[execCancelRequest](msg)
	if err != nil {
		h.sendError(msg.ID, "INTERNAL", "invalid payload: "+err.Error())
		return
	}

	sig := syscall.SIGTERM
	if strings.ToUpper(req.Signal) == "SIGKILL" {
		sig = syscall.SIGKILL
	}

	if err := h.taskManager.Kill(req.TaskID, sig); err != nil {
		h.sendError(msg.ID, "NOT_FOUND", err.Error())
		return
	}

	logInfof("cancelled task %s with signal %v", req.TaskID, sig)
	h.sendResponse(msg.ID, OkResponse{OK: true})
}

type execRestartRequest struct {
	TaskID  string `json:"taskId"`
	Command string `json:"command"`
	WorkDir string `json:"workDir"`
	Cols    uint16 `json:"cols,omitempty"`
	Rows    uint16 `json:"rows,omitempty"`
}

func (h *Handler) handleExecRestart(msg *Message) {
	req, err := parsePayload[execRestartRequest](msg)
	if err != nil {
		h.sendError(msg.ID, "INTERNAL", "invalid payload: "+err.Error())
		return
	}

	pid, err := h.taskManager.Restart(req.TaskID, req.Command, req.WorkDir, req.Cols, req.Rows)
	if err != nil {
		h.sendError(msg.ID, "INTERNAL", "failed to restart: "+err.Error())
		return
	}

	logInfof("restarted script task %s (new pid=%d)", req.TaskID, pid)
	h.sendResponse(msg.ID, execStartResponse{OK: true, TaskID: req.TaskID, PID: pid})
}

type shellSpawnRequest struct {
	TaskID  string `json:"taskId"`
	WorkDir string `json:"workDir"`
	Cols    uint16 `json:"cols,omitempty"`
	Rows    uint16 `json:"rows,omitempty"`
}

func (h *Handler) handleShellSpawn(msg *Message) {
	req, err := parsePayload[shellSpawnRequest](msg)
	if err != nil {
		h.sendError(msg.ID, "INTERNAL", "invalid payload: "+err.Error())
		return
	}

	pid, err := h.taskManager.Spawn(SpawnOptions{
		TaskID:  req.TaskID,
		Command: defaultShell(),
		Args:    []string{},
		WorkDir: req.WorkDir,
		Cols:    req.Cols,
		Rows:    req.Rows,
		IsShell: true,
		OnData: func(data []byte) {
			h.sendStream("shell.output", map[string]string{
				"taskId":   req.TaskID,
				"data":     base64.StdEncoding.EncodeToString(data),
				"encoding": "base64",
			})
		},
		OnExit: func(exitCode int) {
			h.sendEvent("shell.exit", map[string]any{
				"taskId":   req.TaskID,
				"exitCode": exitCode,
			})
		},
		OnShellStatusChange: func(status ShellStatusUpdate) {
			h.sendEvent("shell.status", status)
		},
	})

	if err != nil {
		h.sendError(msg.ID, "INTERNAL", "failed to start shell: "+err.Error())
		return
	}

	logInfof("started shell task %s (pid=%d)", req.TaskID, pid)
	h.sendResponse(msg.ID, execStartResponse{OK: true, TaskID: req.TaskID, PID: pid})
}
