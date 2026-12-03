//go:build linux

package main

import (
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

func isShellProcessIdle(pid int, shellPath string) bool {
	if pid <= 0 {
		return false
	}
	data, err := os.ReadFile(filepath.Join("/proc", strconv.Itoa(pid), "stat"))
	if err != nil {
		return false
	}
	statStr := string(data)
	firstParen := strings.IndexByte(statStr, '(')
	lastParen := strings.LastIndexByte(statStr, ')')
	if firstParen == -1 || lastParen <= firstParen || lastParen+2 >= len(statStr) {
		return false
	}
	comm := statStr[firstParen+1 : lastParen]
	// Linux /proc/<pid>/stat truncates comm to TASK_COMM_LEN - 1 (15 bytes).
	if !shellMatchesComm(shellPath, comm, 15) {
		return false
	}
	fields := strings.Fields(statStr[lastParen+2:])
	if len(fields) < 6 {
		return false
	}
	// Require interruptible sleep so pure-shell builtin loops (state 'R') still block updates.
	if fields[0] != "S" {
		return false
	}
	pgrp, err1 := strconv.Atoi(fields[2])
	tpgid, err2 := strconv.Atoi(fields[5])
	if err1 != nil || err2 != nil || pgrp <= 0 || pgrp != tpgid {
		return false
	}
	return len(getDescendantPIDs(pid)) == 0
}
