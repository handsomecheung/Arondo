package main

import (
	"fmt"
	"log"
	"os"
	"strings"
	"sync/atomic"
)

type logLevel int32

const (
	logLevelInfo logLevel = iota
	logLevelDebug
)

var activeLogLevel atomic.Int32

func initLogger(levelStr string) error {
	log.SetFlags(log.Ldate | log.Ltime | log.Lmsgprefix)
	log.SetPrefix("[runner] ")

	if levelStr == "" {
		levelStr = os.Getenv("ARONDO_LOG_LEVEL")
	}
	if levelStr == "" {
		activeLogLevel.Store(int32(logLevelInfo))
		return nil
	}

	switch strings.ToLower(strings.TrimSpace(levelStr)) {
	case "info":
		activeLogLevel.Store(int32(logLevelInfo))
	case "debug":
		activeLogLevel.Store(int32(logLevelDebug))
	default:
		return fmt.Errorf("invalid log level %q (must be info or debug)", levelStr)
	}
	return nil
}

func isDebugEnabled() bool {
	return logLevel(activeLogLevel.Load()) >= logLevelDebug
}

func logInfoln(v ...any) {
	log.Println(append([]any{"[INFO]"}, v...)...)
}

func logInfof(format string, v ...any) {
	log.Printf("[INFO] "+format, v...)
}

func logDebugf(format string, v ...any) {
	if !isDebugEnabled() {
		return
	}
	log.Printf("[DEBUG] "+format, v...)
}
