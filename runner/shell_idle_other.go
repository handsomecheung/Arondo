//go:build !linux

package main

import (
	"os/exec"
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
	out, err := exec.Command("ps", "-p", strconv.Itoa(pid), "-o", "state=,pgid=,tpgid=,comm=").Output()
	if err != nil {
		return false, ""
	}
	fields := strings.Fields(string(out))
	if len(fields) < 4 {
		return false, ""
	}
	state := fields[0]
	pgid, err1 := strconv.Atoi(fields[1])
	tpgid, err2 := strconv.Atoi(fields[2])
	if err1 != nil || err2 != nil || pgid <= 0 {
		return false, ""
	}
	comm := filepath.Base(strings.Join(fields[3:], " "))
	isShellComm := shellMatchesComm(shellPath, comm, 0)
	descendants := getDescendantPIDs(pid)
	if (strings.HasPrefix(state, "S") || strings.HasPrefix(state, "I")) && pgid == tpgid && isShellComm && len(descendants) == 0 {
		return true, ""
	}

	targetPid := pid
	if tpgid > 0 && tpgid != pgid {
		targetPid = tpgid
	} else if !isShellComm {
		targetPid = pid
	} else if len(descendants) > 0 {
		targetPid = descendants[0]
	}
	if cmdOut, err := exec.Command("ps", "-p", strconv.Itoa(targetPid), "-o", "args=").Output(); err == nil {
		if text := strings.TrimSpace(string(cmdOut)); text != "" {
			return false, truncateShellCommand(text)
		}
	}
	return false, truncateShellCommand(comm)
}
