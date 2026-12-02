package main

import (
	"context"
	"flag"
	"fmt"
	"os"
	"os/signal"
	"syscall"
)

func main() {
	serverURL := flag.String("server", "ws://localhost:3251/runner", "Server WebSocket URL")
	token := flag.String("token", "", "Runner access token (optional, can also set ARONDO_RUNNER_TOKEN)")
	check := flag.Bool("check-connection", false, "Check server authentication and WebSocket Ping/Pong without registering, then exit")
	version := flag.Bool("version", false, "Print the runner version and exit")
	autoUpdate := flag.Bool("auto-update", false, "Automatically download and apply runner updates (default: log update notices only)")
	logLevelFlag := flag.String("log-level", "", "Log level: info or debug (default: info, can also set ARONDO_LOG_LEVEL)")
	flag.Parse()
	if *version {
		fmt.Println(Version)
		return
	}

	runnerToken := *token
	if runnerToken == "" {
		runnerToken = os.Getenv("ARONDO_RUNNER_TOKEN")
	}

	if err := initLogger(*logLevelFlag); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}

	if *check {
		logInfof("checking connection to %s", *serverURL)
		if err := checkConnection(context.Background(), *serverURL, runnerToken); err != nil {
			logInfof("connection check failed: %v", err)
			os.Exit(1)
		}
		logInfoln("connection check succeeded")
		return
	}

	logInfof("starting runner, connecting to %s", *serverURL)

	client := NewClient(*serverURL, runnerToken)
	client.handler.autoUpdate = *autoUpdate

	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, syscall.SIGINT, syscall.SIGTERM)

	defer signal.Stop(sigCh)
	runRunner(client, sigCh)
}
