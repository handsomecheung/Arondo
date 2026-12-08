package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"
)

const genUsage = `Ask the Gen Main Agent to plan and delegate a task, or print its conversation.

Usage:
  cli/arondo-cli gen [options] "<message>"
  cli/arondo-cli gen [options]

Examples:
  cli/arondo-cli gen "Fix the failing tests in the checkout project"

  # Delegate without waiting for the Sub Agent to finish
  cli/arondo-cli gen --no-wait "Refactor the auth middleware"

  # Print the Gen conversation and memory
  cli/arondo-cli gen

Options:
  --server <url>               Arondo server base URL (overrides ARONDO_SERVER and cli.server in arondo.json)
  --client-token <token>       Client access token (overrides ARONDO_CLIENT_TOKEN and cli.clientToken in arondo.json)
  --runner-id <id>             Restrict Gen to this Runner when inferring the target project
  --runner-name <name>         Restrict Gen to this Runner by name
  --no-wait                    Return after the Sub Agent is dispatched (default: false)
  --poll-interval <seconds>    Seconds between status polls while waiting (default: 3)
  --timeout <seconds>          Maximum seconds to wait for completion (default: 600)
  --output <format>            Output format: plain or json (default: plain)
  --help                       Show this help message`

type genArguments struct {
	server, token, runnerID, runnerName, output, message string
	pollInterval, timeout                                float64
	noWait                                               bool
}

func parseGenArgs(argv []string, config cliConfig) (genArguments, error) {
	server, token := configuredServerAndToken(config)
	args := genArguments{server: server, token: token, output: "plain", pollInterval: 3, timeout: 600}
	valueOptions := map[string]*string{
		"--server": &args.server, "--client-token": &args.token,
		"--runner-id": &args.runnerID, "--runner-name": &args.runnerName,
		"--output": &args.output,
	}

	for index := 0; index < len(argv); index++ {
		option := argv[index]
		if option == "--help" || option == "-h" {
			return genArguments{}, errHelp
		}
		if option == "--no-wait" {
			args.noWait = true
			continue
		}
		if !strings.HasPrefix(option, "--") {
			if args.message != "" {
				return genArguments{}, errors.New("only one message may be provided")
			}
			args.message = option
			continue
		}

		name, value, inline := strings.Cut(option, "=")
		if name == "--poll-interval" || name == "--timeout" {
			if !inline {
				index++
				if index >= len(argv) {
					return genArguments{}, fmt.Errorf("option %s requires a value", name)
				}
				value = argv[index]
			}
			if value == "" || strings.HasPrefix(value, "--") {
				return genArguments{}, fmt.Errorf("option %s requires a value", name)
			}
			parsed, err := strconv.ParseFloat(value, 64)
			if err != nil || math.IsNaN(parsed) || math.IsInf(parsed, 0) || parsed < 0 {
				return genArguments{}, fmt.Errorf("%s must be a non-negative number", name)
			}
			if name == "--poll-interval" {
				args.pollInterval = parsed
			} else {
				args.timeout = parsed
			}
			continue
		}

		destination, ok := valueOptions[name]
		if !ok {
			return genArguments{}, fmt.Errorf("unknown option: %s", option)
		}
		if !inline {
			index++
			if index >= len(argv) {
				return genArguments{}, fmt.Errorf("option %s requires a value", name)
			}
			value = argv[index]
		}
		if value == "" || strings.HasPrefix(value, "--") {
			return genArguments{}, fmt.Errorf("option %s requires a value", name)
		}
		*destination = value
	}

	if args.runnerID != "" && args.runnerName != "" {
		return genArguments{}, errors.New("--runner-id cannot be used with --runner-name")
	}
	if args.output != "plain" && args.output != "json" {
		return genArguments{}, errors.New("--output must be plain or json")
	}
	if err := validateServerAndToken(args.server, args.token); err != nil {
		return genArguments{}, err
	}
	return args, nil
}

type genSubAgent struct {
	SubSessionID string `json:"subSessionId"`
	RunnerID     string `json:"runnerId"`
	RunnerName   string `json:"runnerName,omitempty"`
	RepoPath     string `json:"repoPath"`
	NoProject    bool   `json:"noProject,omitempty"`
	AgentType    string `json:"agentType"`
	Model        string `json:"model,omitempty"`
	Status       string `json:"status"`
	Prompt       string `json:"prompt"`
	StartedAt    string `json:"startedAt"`
	CompletedAt  string `json:"completedAt,omitempty"`
	ErrorMessage string `json:"errorMessage,omitempty"`
	TurnNumber   int    `json:"turnNumber,omitempty"`
}

type genMessage struct {
	ID        string       `json:"id"`
	Role      string       `json:"role"`
	Content   string       `json:"content"`
	CreatedAt string       `json:"createdAt"`
	UserName  string       `json:"userName,omitempty"`
	SubAgent  *genSubAgent `json:"subAgent,omitempty"`
}

type genMemory struct {
	Summary               string   `json:"summary"`
	Facts                 []string `json:"facts"`
	LastRunnerID          string   `json:"lastRunnerId,omitempty"`
	LastRepoPath          string   `json:"lastRepoPath,omitempty"`
	CompactedMessageCount int      `json:"compactedMessageCount"`
	UpdatedAt             string   `json:"updatedAt"`
}

type genState struct {
	Messages []genMessage `json:"messages"`
	Memory   genMemory    `json:"memory"`
}

type genPostResult struct {
	OK          bool       `json:"ok"`
	UserMessage genMessage `json:"userMessage"`
	GenMessage  genMessage `json:"genMessage"`
}

func (c *client) getGenState() (genState, error) {
	var state genState
	return state, c.request(http.MethodGet, "/api/gen", nil, &state)
}

func (c *client) postGen(message, runnerID string) (genPostResult, error) {
	payload := map[string]any{"message": message}
	if runnerID != "" {
		payload["runnerId"] = runnerID
	}
	var result genPostResult
	return result, c.request(http.MethodPost, "/api/gen", payload, &result)
}

func formatGenTimestamp(value string) string {
	parsed, err := time.Parse(time.RFC3339, value)
	if err != nil {
		return value
	}
	return parsed.Local().Format("2006-01-02 15:04:05")
}

func genSubAgentTarget(sub genSubAgent) string {
	if sub.NoProject {
		return "(no project)"
	}
	return sub.RepoPath
}

func formatGenSubAgent(sub genSubAgent) string {
	agent := sub.AgentType
	if sub.Model != "" {
		agent += " / " + sub.Model
	}
	return fmt.Sprintf("%s on %s · %s · session %s", agent, sub.RunnerName, genSubAgentTarget(sub), sub.SubSessionID)
}

func printGenMessage(msg genMessage) {
	if msg.ID == "" && msg.Content == "" {
		return
	}
	separator := strings.Repeat("─", 60)
	sender := "Gen"
	if msg.Role == "user" {
		sender = "User"
		if msg.UserName != "" {
			sender = msg.UserName
		}
	}
	fmt.Printf("\n%s\n[%s] %s\n%s\n", separator, formatGenTimestamp(msg.CreatedAt), sender, separator)
	fmt.Println(msg.Content)
	if sub := msg.SubAgent; sub != nil {
		fmt.Printf("\nSub Agent: %s · %s\n", sub.Status, formatGenSubAgent(*sub))
		if sub.ErrorMessage != "" {
			fmt.Printf("Error: %s\n", sub.ErrorMessage)
		}
	}
}

func printGenState(state genState) {
	if len(state.Messages) == 0 {
		fmt.Println("The Gen conversation is empty.")
	} else {
		for _, msg := range state.Messages {
			printGenMessage(msg)
		}
	}

	if state.Memory.Summary != "" || len(state.Memory.Facts) > 0 {
		fmt.Printf("\n%s\nMemory\n%s\n", strings.Repeat("─", 60), strings.Repeat("─", 60))
		if state.Memory.Summary != "" {
			fmt.Println(state.Memory.Summary)
		}
		for _, fact := range state.Memory.Facts {
			fmt.Printf("- %s\n", fact)
		}
	}
}

func outputGenJSON(value any) error {
	pretty, err := json.MarshalIndent(value, "", "  ")
	if err != nil {
		return err
	}
	fmt.Println(string(pretty))
	return nil
}

func (c *client) waitForGenSubAgent(targetID string, interval, timeout time.Duration) (genMessage, genMessage, error) {
	deadline := time.Now().Add(timeout)
	for {
		state, err := c.getGenState()
		if err != nil {
			return genMessage{}, genMessage{}, err
		}

		index := -1
		for i, msg := range state.Messages {
			if msg.ID == targetID {
				index = i
				break
			}
		}
		if index == -1 {
			return genMessage{}, genMessage{}, fmt.Errorf("Gen message %s disappeared from the conversation", targetID)
		}

		target := state.Messages[index]
		if target.SubAgent == nil || target.SubAgent.Status != "running" {
			var reply genMessage
			for _, candidate := range state.Messages[index+1:] {
				if candidate.Role == "gen" && candidate.SubAgent == nil {
					reply = candidate
					break
				}
			}
			return target, reply, nil
		}

		if !time.Now().Before(deadline) {
			return genMessage{}, genMessage{}, fmt.Errorf(
				"Gen Sub Agent %s did not finish within %s; rerun `arondo-cli gen` to check the conversation, or use --no-wait",
				target.SubAgent.SubSessionID, timeout,
			)
		}
		time.Sleep(interval)
	}
}

func outputGenOutcome(args genArguments, target, reply genMessage) error {
	if args.output == "json" {
		payload := map[string]any{"genMessageId": target.ID}
		if target.SubAgent != nil {
			payload["subSessionId"] = target.SubAgent.SubSessionID
			payload["status"] = target.SubAgent.Status
			payload["subAgent"] = target.SubAgent
		}
		if reply.ID != "" {
			payload["replyMessageId"] = reply.ID
			payload["reply"] = reply.Content
		}
		if err := outputGenJSON(payload); err != nil {
			return err
		}
	}

	if target.SubAgent == nil {
		return nil
	}
	switch target.SubAgent.Status {
	case "done":
		fmt.Fprintln(os.Stderr, "\nGen Sub Agent finished successfully.")
		return nil
	case "stopped":
		fmt.Fprintf(os.Stderr, "\nGen Sub Agent was stopped (%s).\n", target.SubAgent.SubSessionID)
		return errSession
	default:
		message := target.SubAgent.ErrorMessage
		if message == "" {
			message = "the Sub Agent failed. See the sub-session logs for details."
		}
		fmt.Fprintf(os.Stderr, "\nGen Sub Agent finished with an error: %s\n", message)
		return errSession
	}
}

func runGen(c *client, args genArguments) error {
	if args.message == "" {
		state, err := c.getGenState()
		if err != nil {
			return err
		}
		if args.output == "json" {
			return outputGenJSON(state)
		}
		printGenState(state)
		return nil
	}

	runnerID := args.runnerID
	if args.runnerName != "" {
		resolved, err := resolveRunnerIDByName(c, args.runnerName)
		if err != nil {
			return err
		}
		runnerID = resolved
	}

	result, err := c.postGen(args.message, runnerID)
	if err != nil {
		return err
	}

	if args.output == "plain" {
		printGenMessage(result.UserMessage)
		printGenMessage(result.GenMessage)
	}

	genMessageID := result.GenMessage.ID
	sub := result.GenMessage.SubAgent
	if sub == nil {
		return outputGenOutcome(args, result.GenMessage, result.GenMessage)
	}
	if sub.Status != "running" {
		return outputGenOutcome(args, result.GenMessage, genMessage{})
	}
	if args.noWait {
		fmt.Fprintf(os.Stderr, "\nGen Sub Agent is running in session %s. Rerun `arondo-cli gen` to check the conversation.\n", sub.SubSessionID)
		if args.output == "json" {
			return outputGenJSON(map[string]any{
				"genMessageId": genMessageID,
				"subSessionId": sub.SubSessionID,
				"status":       sub.Status,
				"subAgent":     sub,
			})
		}
		return nil
	}

	interval := time.Duration(args.pollInterval * float64(time.Second))
	timeout := time.Duration(args.timeout * float64(time.Second))
	target, reply, err := c.waitForGenSubAgent(genMessageID, interval, timeout)
	if err != nil {
		return err
	}

	if args.output == "plain" && reply.ID != "" {
		printGenMessage(reply)
	}
	return outputGenOutcome(args, target, reply)
}
