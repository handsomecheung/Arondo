package main

import (
	"fmt"
	"sync"
	"time"
)

type taskActivity struct {
	mu       sync.Mutex
	active   int
	updating bool
}

func (a *taskActivity) begin() error {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.updating {
		return fmt.Errorf("runner is applying an update; retry after it reconnects")
	}
	a.active++
	return nil
}

// Each launched process retains activity until its exit callback has returned.
func (a *taskActivity) retainProcess() {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.active++
}

func (a *taskActivity) retainTask(t *task) {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.active++
	t.retained = true
	t.exiting = false
}

func (a *taskActivity) markTaskExiting(t *task) {
	a.mu.Lock()
	defer a.mu.Unlock()
	t.exiting = true
}

func (a *taskActivity) releaseTask(t *task) {
	a.mu.Lock()
	defer a.mu.Unlock()
	t.retained = false
	a.active--
}

func (a *taskActivity) recordInput(t *task) {
	a.mu.Lock()
	defer a.mu.Unlock()
	t.lastActivityInput = time.Now()
}

func (a *taskActivity) end() {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.active--
}

func (a *taskActivity) tryBeginUpdate() bool {
	_, ok := a.tryBeginUpdateExcluding(nil, 0)
	return ok
}

func (a *taskActivity) tryBeginUpdateExcluding(candidates []*task, inputGrace time.Duration) ([]*task, bool) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.updating {
		return nil, false
	}
	var verified []*task
	for _, t := range candidates {
		if !t.retained || t.exiting {
			continue
		}
		if !t.lastActivityInput.IsZero() && time.Since(t.lastActivityInput) < inputGrace {
			continue
		}
		verified = append(verified, t)
	}
	if a.active != len(verified) {
		return nil, false
	}
	a.updating = true
	return verified, true
}

func (a *taskActivity) finishUpdate() {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.updating = false
}
