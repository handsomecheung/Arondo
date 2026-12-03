//go:build linux

package main

import (
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

func isShellProcessIdle(pid int, shellPath string) bool {
	idle, _ := inspectShellProcess(pid, shellPath)
	return idle
}

func inspectShellProcess(pid int, shellPath string) (bool, string) {
	if pid <= 0 {
		return false, ""
	}
	data, err := os.ReadFile(filepath.Join("/proc", strconv.Itoa(pid), "stat"))
	if err != nil {
		return false, ""
	}
	statStr := string(data)
	firstParen := strings.IndexByte(statStr, '(')
	lastParen := strings.LastIndexByte(statStr, ')')
	if firstParen == -1 || lastParen <= firstParen || lastParen+2 >= len(statStr) {
		return false, ""
	}
	comm := statStr[firstParen+1 : lastParen]
	fields := strings.Fields(statStr[lastParen+2:])
	if len(fields) < 6 {
		return false, ""
	}
	state := fields[0]
	pgrp, err1 := strconv.Atoi(fields[2])
	tpgid, err2 := strconv.Atoi(fields[5])
	if err1 != nil || err2 != nil || pgrp <= 0 {
		return false, ""
	}
	descendants := getDescendantPIDs(pid)
	// Linux /proc/<pid>/stat truncates comm to TASK_COMM_LEN - 1 (15 bytes).
	isShellComm := shellMatchesComm(shellPath, comm, 15)
	// Require interruptible sleep so pure-shell builtin loops (state 'R') still block updates.
	if isShellComm && state == "S" && pgrp == tpgid && len(descendants) == 0 {
		return true, ""
	}

	targetPid := pid
	if tpgid > 0 && tpgid != pgrp {
		targetPid = tpgid
	} else if !isShellComm {
		targetPid = pid
	} else if len(descendants) > 0 {
		targetPid = descendants[0]
	}
	return false, readProcCommand(targetPid, comm)
}

func readProcCommand(pid int, fallback string) string {
	if cmdline, err := os.ReadFile(filepath.Join("/proc", strconv.Itoa(pid), "cmdline")); err == nil && len(cmdline) > 0 {
		text := strings.TrimSpace(strings.ReplaceAll(string(cmdline), "\x00", " "))
		if text != "" {
			return truncateShellCommand(text)
		}
	}
	if comm, err := os.ReadFile(filepath.Join("/proc", strconv.Itoa(pid), "comm")); err == nil {
		if text := strings.TrimSpace(string(comm)); text != "" {
			return truncateShellCommand(text)
		}
	}
	return truncateShellCommand(fallback)
}
