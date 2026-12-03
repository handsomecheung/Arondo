package main

import (
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/creack/pty"
)

const maxBufferSize = 100 * 1024 // 100KB scrollback
const shellIdleGrace = 500 * time.Millisecond

type TaskInfo struct {
	ID       string
	Done     bool
	ExitCode int
}

type task struct {
	id                  string
	cmd                 *exec.Cmd
	ptyFile             *os.File
	workDir             string
	buffer              []byte
	done                bool
	exitCode            int
	mu                  sync.Mutex
	onData              func([]byte)
	onExit              func(int)
	isShell             bool
	isRestarting        bool
	detectInputWait     bool
	waitingForInput     bool
	startTime           time.Time
	lastOutputTime      time.Time
	lastInputTime       time.Time
	onInputWaitChange   func(bool)
	shellBusy           bool
	shellCommand        string
	shellBusySince      int64
	onShellStatusChange func(ShellStatusUpdate)
	procDoneC           chan struct{}
	exitDoneC           chan struct{}
	retained            bool
	exiting             bool
	lastActivityInput   time.Time
}

type TaskManager struct {
	tasks    map[string]*task
	mu       sync.RWMutex
	activity taskActivity
}

func NewTaskManager() *TaskManager {
	tm := &TaskManager{
		tasks: make(map[string]*task),
	}
	go tm.monitorInputWait()
	return tm
}

type SpawnOptions struct {
	TaskID              string
	Command             string
	Args                []string
	WorkDir             string
	Env                 []string
	Cols                uint16
	Rows                uint16
	IsShell             bool
	OnData              func(data []byte)
	OnExit              func(exitCode int)
	OnInputWaitChange   func(waiting bool)
	OnShellStatusChange func(ShellStatusUpdate)
}

type SpawnPipedOptions struct {
	TaskID   string
	Command  string
	Args     []string
	WorkDir  string
	Env      []string
	OnStdout func(data []byte)
	OnStderr func(data []byte)
	OnExit   func(exitCode int)
}

func (tm *TaskManager) Spawn(opts SpawnOptions) (int, error) {
	if err := tm.activity.begin(); err != nil {
		return 0, err
	}
	defer tm.activity.end()
	tm.mu.Lock()
	if t, exists := tm.tasks[opts.TaskID]; exists {
		fmt.Printf("[task-manager] task %s already exists, cleaning up older task first\n", opts.TaskID)
		if t.ptyFile != nil {
			t.ptyFile.Close()
		}
		if t.cmd != nil && t.cmd.Process != nil {
			killTaskProcess(t.cmd, syscall.SIGKILL)
		}
		delete(tm.tasks, opts.TaskID)
	}

	cmd := execCommand(opts.Command, opts.Args...)
	cmd.Dir = opts.WorkDir
	if len(opts.Env) > 0 {
		cmd.Env = append(os.Environ(), opts.Env...)
	} else {
		cmd.Env = os.Environ()
	}
	t := &task{
		id:                  opts.TaskID,
		cmd:                 cmd,
		workDir:             opts.WorkDir,
		onData:              opts.OnData,
		onExit:              opts.OnExit,
		isShell:             opts.IsShell,
		detectInputWait:     opts.OnInputWaitChange != nil,
		onInputWaitChange:   opts.OnInputWaitChange,
		onShellStatusChange: opts.OnShellStatusChange,
		procDoneC:           make(chan struct{}),
	}
	tm.tasks[opts.TaskID] = t
	tm.mu.Unlock()

	if err := tm.launchProcess(t, opts.Cols, opts.Rows); err != nil {
		tm.mu.Lock()
		delete(tm.tasks, opts.TaskID)
		tm.mu.Unlock()
		return 0, err
	}
	return t.cmd.Process.Pid, nil
}

func (tm *TaskManager) SpawnPiped(opts SpawnPipedOptions) (int, error) {
	if err := tm.activity.begin(); err != nil {
		return 0, err
	}
	defer tm.activity.end()
	tm.mu.Lock()
	if t, exists := tm.tasks[opts.TaskID]; exists {
		fmt.Printf("[task-manager] task %s already exists, cleaning up older task first\n", opts.TaskID)
		if t.ptyFile != nil {
			t.ptyFile.Close()
		}
		if t.cmd != nil && t.cmd.Process != nil {
			killTaskProcess(t.cmd, syscall.SIGKILL)
		}
		delete(tm.tasks, opts.TaskID)
	}

	cmd := execCommand(opts.Command, opts.Args...)
	cmd.Dir = opts.WorkDir
	if len(opts.Env) > 0 {
		cmd.Env = append(os.Environ(), opts.Env...)
	} else {
		cmd.Env = os.Environ()
	}
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}

	stdout, err := cmd.StdoutPipe()
	if err != nil {
		tm.mu.Unlock()
		return 0, fmt.Errorf("stdout pipe: %w", err)
	}
	stderr, err := cmd.StderrPipe()
	if err != nil {
		tm.mu.Unlock()
		return 0, fmt.Errorf("stderr pipe: %w", err)
	}

	t := &task{
		id:        opts.TaskID,
		cmd:       cmd,
		onExit:    opts.OnExit,
		procDoneC: make(chan struct{}),
	}
	tm.tasks[opts.TaskID] = t
	tm.mu.Unlock()

	if err := cmd.Start(); err != nil {
		tm.mu.Lock()
		delete(tm.tasks, opts.TaskID)
		tm.mu.Unlock()
		return 0, fmt.Errorf("start: %w", err)
	}

	tm.activity.retainProcess()
	go func() {
		defer tm.activity.end()
		var wg sync.WaitGroup
		wg.Add(2)
		go copyPipe(stdout, opts.OnStdout, &wg)
		go copyPipe(stderr, opts.OnStderr, &wg)

		exitCode := 0
		if err := cmd.Wait(); err != nil {
			if exitErr, ok := err.(*exec.ExitError); ok {
				exitCode = exitErr.ExitCode()
			} else {
				exitCode = 1
			}
		}
		wg.Wait()

		t.mu.Lock()
		t.done = true
		t.exitCode = exitCode
		isRestarting := t.isRestarting
		onExit := t.onExit
		t.mu.Unlock()

		close(t.procDoneC)

		if !isRestarting {
			if onExit != nil {
				onExit(exitCode)
			}
		}
	}()

	return cmd.Process.Pid, nil
}

func copyPipe(r io.Reader, onData func([]byte), wg *sync.WaitGroup) {
	defer wg.Done()
	buf := make([]byte, 4096)
	for {
		n, err := r.Read(buf)
		if n > 0 && onData != nil {
			data := make([]byte, n)
			copy(data, buf[:n])
			onData(data)
		}
		if err != nil {
			break
		}
	}
}

// launchProcess starts a new process with a PTY for the given task.
// The task must already have cmd, onData, onExit, and procDoneC set.
func (tm *TaskManager) launchProcess(t *task, cols, rows uint16) error {
	winSize := &pty.Winsize{Cols: cols, Rows: rows}
	if winSize.Cols == 0 {
		winSize.Cols = 120
	}
	if winSize.Rows == 0 {
		winSize.Rows = 30
	}

	ptmx, err := pty.StartWithSize(t.cmd, winSize)
	if err != nil {
		return fmt.Errorf("pty start: %w", err)
	}
	t.ptyFile = ptmx

	// Capture per-launch values so the goroutine is not affected by future restarts.
	procDoneC := t.procDoneC
	exitDoneC := make(chan struct{})
	t.mu.Lock()
	t.startTime = time.Now()
	t.exitDoneC = exitDoneC
	t.mu.Unlock()

	tm.activity.retainTask(t)
	go func() {
		defer func() {
			close(exitDoneC)
			tm.activity.releaseTask(t)
		}()
		buf := make([]byte, 4096)
		for {
			n, err := ptmx.Read(buf)
			if n > 0 {
				data := make([]byte, n)
				copy(data, buf[:n])

				t.mu.Lock()
				t.buffer = append(t.buffer, data...)
				if len(t.buffer) > maxBufferSize {
					t.buffer = t.buffer[len(t.buffer)-maxBufferSize:]
				}
				t.lastOutputTime = time.Now()
				onData := t.onData
				t.mu.Unlock()

				if onData != nil {
					onData(data)
				}
			}
			if err != nil {
				break
			}
		}

		exitCode := 0
		if err := t.cmd.Wait(); err != nil {
			if exitErr, ok := err.(*exec.ExitError); ok {
				exitCode = exitErr.ExitCode()
			} else {
				exitCode = 1
			}
		}

		t.mu.Lock()
		t.done = true
		t.shellBusy = false
		t.shellCommand = ""
		t.shellBusySince = 0
		t.exitCode = exitCode
		isRestarting := t.isRestarting
		onExit := t.onExit
		t.mu.Unlock()
		tm.activity.markTaskExiting(t)

		ptmx.Close()

		// Signal that this process instance is finished.
		close(procDoneC)

		if !isRestarting {
			if onExit != nil {
				onExit(exitCode)
			}
		}
	}()

	return nil
}

// Restart kills the running process for taskID and respawns it with the given
// command, all within the same task slot. The server never sees an exec.exit
// for the intermediate kill — only for the eventual exit of the new process.
func (tm *TaskManager) Restart(taskID, command, workDir string, cols, rows uint16) (int, error) {
	if err := tm.activity.begin(); err != nil {
		return 0, err
	}
	defer tm.activity.end()
	tm.mu.RLock()
	t, ok := tm.tasks[taskID]
	tm.mu.RUnlock()
	if !ok {
		return 0, fmt.Errorf("task %s not found", taskID)
	}

	// Mark as restarting and stop the current process when it is still active.
	t.mu.Lock()
	done := t.done
	t.isRestarting = true
	procDoneC := t.procDoneC
	if !done && t.cmd.Process != nil {
		killTaskProcess(t.cmd, syscall.SIGTERM)
	}
	t.mu.Unlock()

	if !done {
		select {
		case <-procDoneC:
			// Exited cleanly after SIGTERM.
		case <-time.After(5 * time.Second):
			// Escalate to SIGKILL.
			t.mu.Lock()
			if !t.done && t.cmd.Process != nil {
				killTaskProcess(t.cmd, syscall.SIGKILL)
			}
			t.mu.Unlock()
			select {
			case <-procDoneC:
			case <-time.After(2 * time.Second):
				return 0, fmt.Errorf("task %s failed to stop within timeout", taskID)
			}
		}
	}

	separator := []byte("\r\n\033[90m─── restarting ───\033[0m\r\n\r\n")
	t.mu.Lock()
	t.buffer = append(t.buffer, separator...)
	if len(t.buffer) > maxBufferSize {
		t.buffer = t.buffer[len(t.buffer)-maxBufferSize:]
	}
	onData := t.onData
	t.mu.Unlock()
	if onData != nil {
		onData(separator)
	}

	shell, args := scriptShell(command)
	cmd := execCommand(shell, args...)
	cmd.Dir = workDir
	cmd.Env = os.Environ()
	t.mu.Lock()
	t.cmd = cmd
	t.done = false
	t.exitCode = 0
	t.isRestarting = false
	t.waitingForInput = false
	t.lastOutputTime = time.Time{}
	t.lastInputTime = time.Time{}
	t.procDoneC = make(chan struct{})
	t.mu.Unlock()

	if err := tm.launchProcess(t, cols, rows); err != nil {
		// Launch failed — fire a terminal exit so the server cleans up the task.
		t.mu.Lock()
		t.done = true
		onExit := t.onExit
		t.mu.Unlock()
		if onExit != nil {
			onExit(1)
		}
		tm.mu.Lock()
		delete(tm.tasks, t.id)
		tm.mu.Unlock()
		return 0, err
	}

	return t.cmd.Process.Pid, nil
}

func (tm *TaskManager) WritePTY(taskID string, data []byte) error {
	tm.mu.RLock()
	t, ok := tm.tasks[taskID]
	tm.mu.RUnlock()
	if !ok {
		return fmt.Errorf("task %s not found", taskID)
	}
	if t.ptyFile == nil {
		return fmt.Errorf("task %s has no PTY", taskID)
	}
	t.mu.Lock()
	t.lastInputTime = time.Now()
	t.mu.Unlock()
	tm.activity.recordInput(t)
	_, err := t.ptyFile.Write(data)
	if err == nil && containsLineBreak(data) {
		tm.setInputWaiting(t, false)
	}
	return err
}

func containsLineBreak(data []byte) bool {
	for _, b := range data {
		if b == '\r' || b == '\n' {
			return true
		}
	}
	return false
}

func (tm *TaskManager) setInputWaiting(t *task, waiting bool) {
	t.mu.Lock()
	if !t.detectInputWait || t.waitingForInput == waiting {
		t.mu.Unlock()
		return
	}
	t.waitingForInput = waiting
	callback := t.onInputWaitChange
	t.mu.Unlock()
	if callback != nil {
		callback(waiting)
	}
}

func (tm *TaskManager) monitorInputWait() {
	ticker := time.NewTicker(250 * time.Millisecond)
	defer ticker.Stop()
	for range ticker.C {
		tm.mu.RLock()
		tasks := make([]*task, 0, len(tm.tasks))
		for _, t := range tm.tasks {
			tasks = append(tasks, t)
		}
		tm.mu.RUnlock()
		for _, t := range tasks {
			t.mu.Lock()
			detect := t.detectInputWait && !t.done && t.cmd != nil && t.cmd.Process != nil
			detectShell := t.isShell && !t.done && t.cmd != nil && t.cmd.Process != nil &&
				t.onShellStatusChange != nil && (t.startTime.IsZero() || time.Since(t.startTime) >= shellIdleGrace)
			pid := 0
			shellPath := ""
			var bufferTail []byte
			lastOutput := t.lastOutputTime
			lastInput := t.lastInputTime
			if detect || detectShell {
				pid = t.cmd.Process.Pid
				shellPath = t.cmd.Path
			}
			if detect {
				if len(t.buffer) > 0 {
					tailLen := 1024
					if len(t.buffer) < tailLen {
						tailLen = len(t.buffer)
					}
					bufferTail = make([]byte, tailLen)
					copy(bufferTail, t.buffer[len(t.buffer)-tailLen:])
				}
			}
			t.mu.Unlock()
			if detect {
				waiting := processTreeWaitingForTTYInput(pid)
				if !waiting && isMatchingPasswordPrompt(bufferTail) &&
					!lastOutput.IsZero() && time.Since(lastOutput) >= 300*time.Millisecond &&
					(lastInput.IsZero() || lastOutput.After(lastInput)) {
					waiting = true
				}
				tm.setInputWaiting(t, waiting)
			}
			if detectShell {
				idle, cmdName := inspectShellProcess(pid, shellPath)
				busy := !idle
				var update *ShellStatusUpdate
				var callback func(ShellStatusUpdate)
				t.mu.Lock()
				if !t.done && t.cmd != nil && t.cmd.Process != nil && t.cmd.Process.Pid == pid {
					busySince := int64(0)
					if busy {
						if t.shellBusy && t.shellBusySince > 0 {
							busySince = t.shellBusySince
						} else {
							busySince = time.Now().UnixMilli()
						}
					} else {
						cmdName = ""
					}
					if busy != t.shellBusy || (busy && cmdName != t.shellCommand) {
						t.shellBusy = busy
						t.shellCommand = cmdName
						t.shellBusySince = busySince
						callback = t.onShellStatusChange
						update = &ShellStatusUpdate{
							TaskID:    t.id,
							PID:       pid,
							WorkDir:   t.workDir,
							Busy:      busy,
							Command:   cmdName,
							BusySince: busySince,
						}
					}
				}
				t.mu.Unlock()
				if callback != nil && update != nil {
					callback(*update)
				}
			}
		}
	}
}

func (tm *TaskManager) ResizePTY(taskID string, cols, rows uint16) error {
	tm.mu.RLock()
	t, ok := tm.tasks[taskID]
	tm.mu.RUnlock()
	if !ok {
		return fmt.Errorf("task %s not found", taskID)
	}
	if t.ptyFile == nil {
		return fmt.Errorf("task %s has no PTY", taskID)
	}
	return pty.Setsize(t.ptyFile, &pty.Winsize{Cols: cols, Rows: rows})
}

func (tm *TaskManager) Kill(taskID string, signal syscall.Signal) error {
	if err := tm.activity.begin(); err != nil {
		return err
	}
	defer tm.activity.end()
	tm.mu.RLock()
	t, ok := tm.tasks[taskID]
	tm.mu.RUnlock()
	if !ok {
		return fmt.Errorf("task %s not found", taskID)
	}
	t.mu.Lock()
	done := t.done
	t.mu.Unlock()
	if done {
		return fmt.Errorf("task %s already exited", taskID)
	}
	if t.cmd.Process == nil {
		return fmt.Errorf("task %s process not started", taskID)
	}

	rootPid := t.cmd.Process.Pid
	descendants := getDescendantPIDs(rootPid)

	if err := killTaskProcess(t.cmd, signal); err != nil {
		return err
	}

	if signal != syscall.SIGKILL {
		procDoneC := t.procDoneC
		pidsToWatch := append(descendants, rootPid)
		tm.activity.retainProcess()
		go func() {
			defer tm.activity.end()
			select {
			case <-procDoneC:
				time.Sleep(100 * time.Millisecond)
			case <-time.After(1 * time.Second):
			}

			t.mu.Lock()
			cmd := t.cmd
			t.mu.Unlock()
			if cmd != nil && cmd.Process != nil {
				_ = killTaskProcess(cmd, syscall.SIGKILL)
			}
			for _, pid := range pidsToWatch {
				if err := syscall.Kill(pid, 0); err == nil {
					logInfof("[task-manager] escalating task %s process %d to SIGKILL", taskID, pid)
					if pgid, pErr := syscall.Getpgid(pid); pErr == nil && pgid > 0 {
						_ = syscall.Kill(-pgid, syscall.SIGKILL)
					}
					_ = syscall.Kill(pid, syscall.SIGKILL)
				}
			}
		}()
	}

	return nil
}

func (tm *TaskManager) GetBuffer(taskID string) ([]byte, error) {
	tm.mu.RLock()
	t, ok := tm.tasks[taskID]
	tm.mu.RUnlock()
	if !ok {
		return nil, fmt.Errorf("task %s not found", taskID)
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	buf := make([]byte, len(t.buffer))
	copy(buf, t.buffer)
	return buf, nil
}

func (tm *TaskManager) ListTasks() []TaskInfo {
	tm.mu.RLock()
	defer tm.mu.RUnlock()
	var infos []TaskInfo
	for _, t := range tm.tasks {
		t.mu.Lock()
		infos = append(infos, TaskInfo{
			ID:       t.id,
			Done:     t.done,
			ExitCode: t.exitCode,
		})
		t.mu.Unlock()
	}
	return infos
}

func (tm *TaskManager) Cleanup(taskID string) {
	tm.mu.Lock()
	defer tm.mu.Unlock()
	if t, ok := tm.tasks[taskID]; ok {
		if t.ptyFile != nil {
			t.ptyFile.Close()
		}
		delete(tm.tasks, taskID)
	}
}

// getDescendantPIDs returns all descendant process IDs of rootPid.
func getDescendantPIDs(rootPid int) []int {
	if rootPid <= 0 {
		return nil
	}

	parentToChildren := make(map[int][]int)

	// Primary method: read /proc (Linux)
	if entries, err := os.ReadDir("/proc"); err == nil {
		for _, entry := range entries {
			if !entry.IsDir() {
				continue
			}
			pid, err := strconv.Atoi(entry.Name())
			if err != nil {
				continue
			}

			data, err := os.ReadFile(filepath.Join("/proc", entry.Name(), "stat"))
			if err != nil {
				continue
			}

			statStr := string(data)
			lastParen := strings.LastIndex(statStr, ")")
			if lastParen == -1 || lastParen+2 >= len(statStr) {
				continue
			}

			fields := strings.Fields(statStr[lastParen+2:])
			if len(fields) < 2 {
				continue
			}

			ppid, err := strconv.Atoi(fields[1])
			if err != nil {
				continue
			}

			parentToChildren[ppid] = append(parentToChildren[ppid], pid)
		}
	} else {
		// Fallback for non-Linux platforms (e.g. Darwin/macOS)
		out, err := execCommand("ps", "-A", "-o", "pid=,ppid=").Output()
		if err == nil {
			for _, line := range strings.Split(string(out), "\n") {
				fields := strings.Fields(line)
				if len(fields) >= 2 {
					pid, err1 := strconv.Atoi(fields[0])
					ppid, err2 := strconv.Atoi(fields[1])
					if err1 == nil && err2 == nil {
						parentToChildren[ppid] = append(parentToChildren[ppid], pid)
					}
				}
			}
		}
	}

	var descendants []int
	queue := []int{rootPid}
	visited := map[int]bool{rootPid: true}

	for len(queue) > 0 {
		curr := queue[0]
		queue = queue[1:]

		for _, child := range parentToChildren[curr] {
			if !visited[child] {
				visited[child] = true
				descendants = append(descendants, child)
				queue = append(queue, child)
			}
		}
	}

	return descendants
}

// killTaskProcess sends the specified signal to the command, its process group,
// and all descendant processes in the process tree.
func killTaskProcess(cmd *exec.Cmd, sig syscall.Signal) error {
	if cmd == nil || cmd.Process == nil {
		return fmt.Errorf("process not started")
	}

	rootPid := cmd.Process.Pid
	descendants := getDescendantPIDs(rootPid)

	// 1. Signal all descendant processes and their respective process groups
	for _, childPid := range descendants {
		if childPgid, err := syscall.Getpgid(childPid); err == nil && childPgid > 0 {
			_ = syscall.Kill(-childPgid, sig)
		}
		_ = syscall.Kill(childPid, sig)
	}

	// 2. Signal the main process group
	if pgid, err := syscall.Getpgid(rootPid); err == nil && pgid > 0 {
		_ = syscall.Kill(-pgid, sig)
	}

	// 3. Signal the main process directly
	if err := cmd.Process.Signal(sig); err != nil && !errors.Is(err, os.ErrProcessDone) && err != syscall.ESRCH {
		return err
	}
	return nil
}
