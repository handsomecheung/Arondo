package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"time"
)

type shellCandidate struct {
	task      *task
	id        string
	pid       int
	shellPath string
}

func (tm *TaskManager) tryBeginUpdate() ([]*task, bool) {
	tm.mu.RLock()
	var candidates []shellCandidate
	for _, t := range tm.tasks {
		t.mu.Lock()
		eligible := t.isShell && !t.done && t.cmd != nil && t.cmd.Process != nil &&
			(t.startTime.IsZero() || time.Since(t.startTime) >= shellIdleGrace) &&
			(t.lastInputTime.IsZero() || time.Since(t.lastInputTime) >= shellIdleGrace)
		var cand shellCandidate
		if eligible {
			cand = shellCandidate{
				task:      t,
				id:        t.id,
				pid:       t.cmd.Process.Pid,
				shellPath: t.cmd.Path,
			}
		}
		t.mu.Unlock()
		if eligible {
			candidates = append(candidates, cand)
		}
	}
	tm.mu.RUnlock()

	if len(candidates) == 0 {
		return nil, tm.activity.tryBeginUpdate()
	}

	var idleCandidates []*task
	for _, c := range candidates {
		if isShellProcessIdle(c.pid, c.shellPath) {
			idleCandidates = append(idleCandidates, c.task)
		}
	}
	if len(idleCandidates) == 0 {
		return nil, tm.activity.tryBeginUpdate()
	}

	tm.mu.RLock()
	defer tm.mu.RUnlock()
	var activeCandidates []*task
	for _, t := range idleCandidates {
		t.mu.Lock()
		stillEligible := tm.tasks[t.id] == t && t.isShell && !t.done
		t.mu.Unlock()
		if stillEligible {
			activeCandidates = append(activeCandidates, t)
		}
	}
	return tm.activity.tryBeginUpdateExcluding(activeCandidates, shellIdleGrace)
}

func (tm *TaskManager) closeIdleShells(shells []*task) {
	if len(shells) == 0 {
		return
	}
	type shellHandle struct {
		id        string
		cmd       *exec.Cmd
		ptyFile   *os.File
		procDoneC chan struct{}
		exitDoneC chan struct{}
	}
	var handles []shellHandle
	for _, t := range shells {
		t.mu.Lock()
		if !t.done && t.cmd != nil && t.cmd.Process != nil {
			handles = append(handles, shellHandle{
				id:        t.id,
				cmd:       t.cmd,
				ptyFile:   t.ptyFile,
				procDoneC: t.procDoneC,
				exitDoneC: t.exitDoneC,
			})
		}
		t.mu.Unlock()
	}
	for _, h := range handles {
		logInfof("[updater] closing idle shell task %s (pid=%d) before update", h.id, h.cmd.Process.Pid)
		// Interactive shells ignore SIGTERM; SIGHUP signals a clean terminal hangup.
		_ = killTaskProcess(h.cmd, syscall.SIGHUP)
	}
	deadline := time.Now().Add(time.Second)
	for _, h := range handles {
		remaining := time.Until(deadline)
		if remaining < 0 {
			remaining = 0
		}
		select {
		case <-h.procDoneC:
		case <-time.After(remaining):
			_ = killTaskProcess(h.cmd, syscall.SIGKILL)
			if h.ptyFile != nil {
				_ = h.ptyFile.Close()
			}
			select {
			case <-h.procDoneC:
			case <-time.After(time.Second):
			}
		}
	}
	exitDeadline := time.Now().Add(time.Second)
	for _, h := range handles {
		if h.exitDoneC == nil {
			continue
		}
		remaining := time.Until(exitDeadline)
		if remaining < 0 {
			remaining = 0
		}
		select {
		case <-h.exitDoneC:
		case <-time.After(remaining):
		}
	}
}

type ShellStatusUpdate struct {
	TaskID    string `json:"taskId"`
	PID       int    `json:"pid,omitempty"`
	WorkDir   string `json:"workDir,omitempty"`
	Busy      bool   `json:"busy"`
	Command   string `json:"command,omitempty"`
	BusySince int64  `json:"busySince,omitempty"`
}

func truncateShellCommand(cmd string) string {
	cmd = strings.Join(strings.Fields(cmd), " ")
	if len(cmd) > 120 {
		return cmd[:117] + "..."
	}
	return cmd
}

func (tm *TaskManager) ListBusyShells() []ShellStatusUpdate {
	tm.mu.RLock()
	defer tm.mu.RUnlock()
	shells := make([]ShellStatusUpdate, 0)
	for _, t := range tm.tasks {
		t.mu.Lock()
		if t.isShell && !t.done && t.shellBusy && t.cmd != nil && t.cmd.Process != nil {
			shells = append(shells, ShellStatusUpdate{
				TaskID:    t.id,
				PID:       t.cmd.Process.Pid,
				WorkDir:   t.workDir,
				Busy:      true,
				Command:   t.shellCommand,
				BusySince: t.shellBusySince,
			})
		}
		t.mu.Unlock()
	}
	return shells
}

func shellMatchesComm(shellPath, comm string, maxLen int) bool {
	comm = strings.TrimPrefix(strings.TrimSpace(comm), "-")
	if comm == "" || shellPath == "" {
		return false
	}
	bases := []string{filepath.Base(shellPath)}
	if resolved, err := filepath.EvalSymlinks(shellPath); err == nil {
		if base := filepath.Base(resolved); base != "" && base != bases[0] {
			bases = append(bases, base)
		}
	}
	for _, base := range bases {
		if base == "" || base == "." {
			continue
		}
		for _, candidate := range []string{base, "." + base + "-wrapped"} {
			if maxLen > 0 && len(candidate) > maxLen {
				candidate = candidate[:maxLen]
			}
			if comm == candidate {
				return true
			}
		}
	}
	return false
}
