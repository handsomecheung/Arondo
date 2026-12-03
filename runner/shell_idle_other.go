//go:build !linux

package main

import (
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
)

func isShellProcessIdle(pid int, shellPath string) bool {
	if pid <= 0 {
		return false
	}
	out, err := exec.Command("ps", "-p", strconv.Itoa(pid), "-o", "state=,pgid=,tpgid=,comm=").Output()
	if err != nil {
		return false
	}
	fields := strings.Fields(string(out))
	if len(fields) < 4 {
		return false
	}
	state := fields[0]
	if !strings.HasPrefix(state, "S") && !strings.HasPrefix(state, "I") {
		return false
	}
	pgid, err1 := strconv.Atoi(fields[1])
	tpgid, err2 := strconv.Atoi(fields[2])
	if err1 != nil || err2 != nil || pgid <= 0 || pgid != tpgid {
		return false
	}
	comm := filepath.Base(strings.Join(fields[3:], " "))
	if !shellMatchesComm(shellPath, comm, 0) {
		return false
	}
	return len(getDescendantPIDs(pid)) == 0
}
