package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"
)

const getRunnersUsage = `List all accessible runners, including offline runners.

Usage:
  cli/arondo-cli get-runners \
    --server http://localhost:3251 \
    --client-token <client_access_token>

Options:
  --server <url>      Arondo server base URL (overrides ARONDO_SERVER and cli.server in arondo.json)
  --client-token <token> Client access token (overrides ARONDO_CLIENT_TOKEN and cli.clientToken in arondo.json)
  --runner-id <id>    Only show one runner
  --output <format>   Output format: plain or json (default: plain)
  --help              Show this help message`

type getRunnersArguments struct {
	server, token, runnerID, output string
}

func parseGetRunnersArgs(argv []string, config cliConfig) (getRunnersArguments, error) {
	server, token := configuredServerAndToken(config)
	args := getRunnersArguments{server: server, token: token, output: "plain"}
	valueOptions := map[string]*string{"--server": &args.server, "--client-token": &args.token, "--runner-id": &args.runnerID, "--output": &args.output}

	for index := 0; index < len(argv); index++ {
		option := argv[index]
		if option == "--help" {
			return getRunnersArguments{}, errHelp
		}
		if !strings.HasPrefix(option, "--") {
			return getRunnersArguments{}, fmt.Errorf("unexpected argument: %s", option)
		}
		name, value, inline := strings.Cut(option, "=")
		destination, ok := valueOptions[name]
		if !ok {
			return getRunnersArguments{}, fmt.Errorf("unknown option: %s", option)
		}
		if !inline {
			index++
			if index >= len(argv) {
				return getRunnersArguments{}, fmt.Errorf("option %s requires a value", name)
			}
			value = argv[index]
		}
		if value == "" || strings.HasPrefix(value, "--") {
			return getRunnersArguments{}, fmt.Errorf("option %s requires a value", name)
		}
		*destination = value
	}
	if args.output != "plain" && args.output != "json" {
		return getRunnersArguments{}, errors.New("--output must be plain or json")
	}
	return args, validateServerAndToken(args.server, args.token)
}

func formatRunnerLastSeen(lastSeenAt int64) string {
	if lastSeenAt <= 0 {
		return ""
	}
	seen := time.UnixMilli(lastSeenAt)
	return fmt.Sprintf("%s (%s)", formatRelativeTime(seen), seen.Local().Format("2006-01-02 15:04 MST"))
}

func formatRunnerUptime(connectedAt int64) string {
	if connectedAt <= 0 {
		return ""
	}
	return shortDuration(time.Since(time.UnixMilli(connectedAt)))
}

func runnerDisplayName(r runner) string {
	if r.Name != "" {
		return r.Name
	}
	if r.Hostname != "" {
		return r.Hostname
	}
	return r.ID
}

func runnerStatusLabel(connected bool) string {
	if connected {
		return colorize("[connected]", colorGreen)
	}
	return colorize("[offline]", colorDim)
}

func getRunners(c *client, args getRunnersArguments) error {
	runners, err := c.listRunners()
	if err != nil {
		return err
	}
	var filtered []runner
	for _, r := range runners {
		if args.runnerID != "" && r.ID != args.runnerID {
			continue
		}
		filtered = append(filtered, r)
	}
	if args.runnerID != "" && len(filtered) == 0 {
		return fmt.Errorf("runner %q not found or not accessible", args.runnerID)
	}
	if args.output == "json" {
		if filtered == nil {
			filtered = []runner{}
		}
		pretty, _ := json.MarshalIndent(filtered, "", "  ")
		fmt.Println(string(pretty))
		return nil
	}
	if len(filtered) == 0 {
		fmt.Println("no runners")
		return nil
	}
	connected := 0
	for _, r := range filtered {
		if r.Connected {
			connected++
		}
	}
	fmt.Printf("%d runner(s): %d connected, %d offline\n", len(filtered), connected, len(filtered)-connected)
	for index, r := range filtered {
		if index > 0 {
			fmt.Println()
		}
		display := runnerDisplayName(r)
		if display == r.ID {
			fmt.Printf("runner: %s %s\n", display, runnerStatusLabel(r.Connected))
		} else {
			fmt.Printf("runner: %s (%s) %s\n", display, r.ID, runnerStatusLabel(r.Connected))
		}
		if r.Hostname != "" && r.Hostname != display {
			fmt.Printf("  hostname:  %s\n", r.Hostname)
		}
		if r.OS != "" || r.Arch != "" {
			fmt.Printf("  platform:  %s/%s\n", r.OS, r.Arch)
		}
		if r.Version != "" {
			fmt.Printf("  version:   %s\n", r.Version)
		}
		if r.IP != "" {
			fmt.Printf("  ip:        %s\n", r.IP)
		}
		if len(r.Agents) > 0 {
			fmt.Printf("  agents:    %s\n", strings.Join(r.Agents, ", "))
		}
		if uptime := formatRunnerUptime(r.ConnectedAt); uptime != "" && r.Connected {
			fmt.Printf("  uptime:    %s\n", uptime)
		}
		if lastSeen := formatRunnerLastSeen(r.LastSeenAt); lastSeen != "" {
			fmt.Printf("  last seen: %s\n", lastSeen)
		}
	}
	return nil
}
