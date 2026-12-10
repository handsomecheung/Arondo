package main

import (
	"encoding/json"
	"time"
)

type Handler struct {
	client      *Client
	taskManager *TaskManager
	updater     *runnerUpdater
	autoUpdate  bool
}

func NewHandler(client *Client) *Handler {
	return &Handler{
		client:      client,
		taskManager: NewTaskManager(),
		updater:     newRunnerUpdater(),
	}
}

func (h *Handler) HandleMessage(msg *Message) {
	switch msg.Type {
	case TypeRequest:
		h.handleRequest(msg)
	case TypeEvent:
		h.handleEvent(msg)
	default:
		logInfof("ignoring message type: %s", msg.Type)
	}
}

func (h *Handler) handleRequest(msg *Message) {
	if msg.Method != "runner.update" && msg.Method != "runner.shutdown" {
		if err := h.taskManager.activity.begin(); err != nil {
			h.sendError(msg.ID, "RUNNER_UPDATING", err.Error())
			return
		}
		defer h.taskManager.activity.end()
	}
	switch msg.Method {
	case "fs.list":
		h.handleFsList(msg)
	case "fs.mkdir":
		h.handleFsMkdir(msg)
	case "fs.read":
		h.handleFsRead(msg)
	case "fs.search":
		h.handleFsSearch(msg)
	case "fs.infos":
		h.handleFsInfos(msg)
	case "fs.upload":
		h.handleFsUpload(msg)
	case "fs.mkdtemp":
		h.handleFsMkdtemp(msg)
	case "exec.agent":
		h.handleExecAgent(msg)
	case "exec.script":
		h.handleExecScript(msg)
	case "exec.validate":
		h.handleExecValidate(msg)
	case "shell.spawn":
		h.handleShellSpawn(msg)
	case "exec.cancel":
		h.handleExecCancel(msg)
	case "exec.restart":
		h.handleExecRestart(msg)
	case "pty.input":
		h.handlePtyInput(msg)
	case "pty.resize":
		h.handlePtyResize(msg)
	case "pty.buffer":
		h.handlePtyBuffer(msg)
	case "git.status":
		h.handleGitStatus(msg)
	case "git.diff":
		h.handleGitDiff(msg)
	case "git.log":
		h.handleGitLog(msg)
	case "git.tag":
		h.handleGitTags(msg)
	case "rules.sync":
		h.handleRulesSync(msg)
	case "skills.install":
		h.handleSkillsInstall(msg)
	case "skills.list":
		h.handleSkillsList(msg)
	case "skills.uninstall":
		h.handleSkillsUninstall(msg)
	case "rules.remove":
		h.handleRulesRemove(msg)
	case "info.fetch":
		h.handleInfoFetch(msg)
	case "opencode.sessionList":
		h.handleOpencodeSessionList(msg)
	case "runner.shutdown":
		h.handleRunnerShutdown(msg)
	case "runner.update":
		h.handleRunnerUpdate(msg)
	default:
		h.sendError(msg.ID, "NOT_FOUND", "unknown method: "+msg.Method)
	}
}

func (h *Handler) handleRunnerShutdown(msg *Message) {
	var payload struct {
		Reason string `json:"reason"`
	}
	if err := parsePayloadInto(msg.Payload, &payload); err != nil {
		h.sendError(msg.ID, "INTERNAL", "invalid payload: "+err.Error())
		return
	}
	if payload.Reason == "" {
		payload.Reason = "Shutdown requested by server."
	}
	logInfof("shutdown requested: %s", payload.Reason)
	h.updater.cancel()
	h.sendResponse(msg.ID, OkResponse{OK: true})
	go func() {
		time.Sleep(50 * time.Millisecond)
		h.client.Stop()
	}()
}

func (h *Handler) handleEvent(msg *Message) {
	switch msg.Method {
	case "ping":
		pong, _ := NewEvent("pong", map[string]any{})
		h.client.Send(pong)
	case "connected":
		logInfoln("server acknowledged connection")
		// Extract queryAgents from the payload and report which ones are
		// available on this runner's PATH.
		var connPayload struct {
			QueryAgents  []string `json:"queryAgents"`
			LlmAvailable bool     `json:"llmAvailable"`
		}
		if err := parsePayloadInto(msg.Payload, &connPayload); err == nil {
			h.client.SetLlmAvailable(connPayload.LlmAvailable)
			if len(connPayload.QueryAgents) > 0 {
				if err := h.client.sendAgentStatus(connPayload.QueryAgents); err != nil {
					logInfof("warning: failed to send agent.status: %v", err)
				}
			}
		}
	default:
		logInfof("ignoring event: %s", msg.Method)
	}
}

func (h *Handler) sendResponse(reqID string, payload any) {
	msg, err := NewResponse(reqID, payload)
	if err != nil {
		logInfof("failed to marshal response: %v", err)
		return
	}
	if err := h.client.Send(msg); err != nil {
		logInfof("failed to send response: %v", err)
	}
}

func (h *Handler) sendError(reqID, code, message string) {
	msg, err := NewErrorResponse(reqID, code, message)
	if err != nil {
		logInfof("failed to marshal error response: %v", err)
		return
	}
	if err := h.client.Send(msg); err != nil {
		logInfof("failed to send error response: %v", err)
	}
}

func (h *Handler) sendStream(method string, payload any) {
	msg, err := NewStream(method, payload)
	if err != nil {
		logInfof("failed to marshal stream: %v", err)
		return
	}
	if err := h.client.Send(msg); err != nil {
		logInfof("failed to send stream: %v", err)
	}
}

func (h *Handler) sendEvent(method string, payload any) {
	msg, err := NewEvent(method, payload)
	if err != nil {
		logInfof("failed to marshal event: %v", err)
		return
	}
	if err := h.client.Send(msg); err != nil {
		logInfof("failed to send event: %v", err)
	}
}

func parsePayload[T any](msg *Message) (T, error) {
	var v T
	err := json.Unmarshal(msg.Payload, &v)
	return v, err
}

// parsePayloadInto decodes raw JSON bytes into a target value.
// Use this when you already have a json.RawMessage and no *Message wrapper.
func parsePayloadInto(raw json.RawMessage, v any) error {
	return json.Unmarshal(raw, v)
}
