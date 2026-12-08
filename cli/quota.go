package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"sort"
	"strings"
	"time"
)

const getQuotaUsage = `List the recorded quota usage for all accessible runners.

Plain output renders remaining quota ratios as progress bars. Use --output json
to read the raw values.

Usage:
  cli/arondo-cli get-quota \
    --server http://localhost:3251 \
    --client-token <client_access_token>

Options:
  --server <url>      Arondo server base URL (overrides ARONDO_SERVER and cli.server in arondo.json)
  --client-token <token> Client access token (overrides ARONDO_CLIENT_TOKEN and cli.clientToken in arondo.json)
  --output <format>   Output format: plain or json (default: plain)
  --help              Show this help message`

const updateQuotaUsage = `Force an asynchronous quota refresh for all accessible runners.

Usage:
  cli/arondo-cli update-quota \
    --server http://localhost:3251 \
    --client-token <client_access_token>

The command returns after refresh requests have been queued. Use get-quota to read the updated values.

Options:
  --server <url>      Arondo server base URL (overrides ARONDO_SERVER and cli.server in arondo.json)
  --client-token <token> Client access token (overrides ARONDO_CLIENT_TOKEN and cli.clientToken in arondo.json)
  --output <format>   Output format: plain or json (default: plain)
  --help              Show this help message`

type quotaArguments struct {
	server, token, output string
}

func parseQuotaArgs(argv []string, config cliConfig) (quotaArguments, error) {
	server, token := configuredServerAndToken(config)
	args := quotaArguments{server: server, token: token, output: "plain"}
	valueOptions := map[string]*string{"--server": &args.server, "--client-token": &args.token, "--output": &args.output}

	for index := 0; index < len(argv); index++ {
		option := argv[index]
		if option == "--help" {
			return quotaArguments{}, errHelp
		}
		if !strings.HasPrefix(option, "--") {
			return quotaArguments{}, fmt.Errorf("unexpected argument: %s", option)
		}
		name, value, inline := strings.Cut(option, "=")
		destination, ok := valueOptions[name]
		if !ok {
			return quotaArguments{}, fmt.Errorf("unknown option: %s", option)
		}
		if !inline {
			index++
			if index >= len(argv) {
				return quotaArguments{}, fmt.Errorf("option %s requires a value", name)
			}
			value = argv[index]
		}
		if value == "" || strings.HasPrefix(value, "--") {
			return quotaArguments{}, fmt.Errorf("option %s requires a value", name)
		}
		*destination = value
	}
	if args.output != "plain" && args.output != "json" {
		return quotaArguments{}, errors.New("--output must be plain or json")
	}
	return args, validateServerAndToken(args.server, args.token)
}

func humanReadableQuotaValue(key string, value any) any {
	if !strings.HasSuffix(key, "At") || value == nil {
		return value
	}
	t, ok := quotaTimeFromValue(value)
	if !ok {
		return value
	}
	return t.Local().Format("2006-01-02 15:04:05 MST")
}

func quotaTimeFromValue(value any) (time.Time, bool) {
	switch v := value.(type) {
	case float64:
		return timeFromQuotaTimestamp(int64(v)), true
	case int64:
		return timeFromQuotaTimestamp(v), true
	case int:
		return timeFromQuotaTimestamp(int64(v)), true
	case json.Number:
		parsed, err := v.Int64()
		if err != nil {
			return time.Time{}, false
		}
		return timeFromQuotaTimestamp(parsed), true
	case string:
		parsed, err := time.Parse(time.RFC3339, v)
		if err != nil {
			return time.Time{}, false
		}
		return parsed, true
	}
	return time.Time{}, false
}

func timeFromQuotaTimestamp(value int64) time.Time {
	if absInt64(value) >= 1e12 {
		return time.UnixMilli(value)
	}
	return time.Unix(value, 0)
}

func absInt64(value int64) int64 {
	if value < 0 {
		return -value
	}
	return value
}

func humanReadableQuotaTimes(quota map[string]any) map[string]any {
	formatted := make(map[string]any, len(quota))
	for key, value := range quota {
		if nested, ok := value.(map[string]any); ok {
			formatted[key] = humanReadableQuotaTimes(nested)
			continue
		}
		formatted[key] = humanReadableQuotaValue(key, value)
	}
	return formatted
}

func (c *client) updateQuota() (map[string]any, error) {
	result := map[string]any{}
	return result, c.request(http.MethodPost, "/api/agents/quota", map[string]any{}, &result)
}

type quotaMetric struct {
	label, remainKey, resetKey string
}

var quotaMetrics = []quotaMetric{
	{"Hour", "HourRemain", "HourResetAt"},
	{"Week", "WeekRemain", "WeekResetsAt"},
	{"5-Hour", "FiveHourRemain", "FiveHourResetAt"},
	{"Weekly", "WeeklyRemain", "WeeklyResetAt"},
	{"Monthly", "MonthlyRemain", "MonthlyResetAt"},
	{"Gemini Hour", "GeminiHourRemain", "GeminiHourResetsAt"},
	{"Gemini Weekly", "GeminiWeeklyRemain", "GeminiWeeklyResetsAt"},
	{"Other Hour", "OtherHourRemain", "OtherHourResetsAt"},
	{"Other Weekly", "OtherWeeklyRemain", "OtherWeeklyResetsAt"},
}

func quotaMetricsFor(quota map[string]any) []quotaMetric {
	metrics := make([]quotaMetric, 0, len(quota))
	seen := map[string]bool{}
	for _, metric := range quotaMetrics {
		if _, ok := quota[metric.remainKey]; ok {
			metrics = append(metrics, metric)
			seen[metric.remainKey] = true
		}
	}
	var extra []string
	for key := range quota {
		if strings.HasSuffix(key, "Remain") && !seen[key] {
			extra = append(extra, key)
		}
	}
	sort.Strings(extra)
	for _, key := range extra {
		metrics = append(metrics, quotaMetric{
			label:     strings.TrimSuffix(key, "Remain"),
			remainKey: key,
			resetKey:  strings.TrimSuffix(key, "Remain") + "ResetAt",
		})
	}
	return metrics
}

func printQuotaBlock(quota map[string]any) {
	var meta []string
	for _, key := range []string{"Plan", "Account", "DefaultModel"} {
		if value, ok := quota[key].(string); ok && value != "" {
			meta = append(meta, value)
		}
	}
	if len(meta) > 0 {
		fmt.Printf("    %s\n", colorize(strings.Join(meta, " · "), colorDim))
	}

	metrics := quotaMetricsFor(quota)
	if len(metrics) == 0 {
		if isAPIKey, _ := quota["IsAPIKey"].(bool); isAPIKey {
			fmt.Println("    API key billing; no quota windows")
		}
		return
	}
	labelWidth := 0
	for _, metric := range metrics {
		if width := len(metric.label); width > labelWidth {
			labelWidth = width
		}
	}
	for _, metric := range metrics {
		value := quota[metric.remainKey]
		label := fmt.Sprintf("%-*s", labelWidth, metric.label)
		remain, ok := quotaNumber(value)
		if !ok {
			fmt.Printf("    %s  %s  no data\n", label, strings.Repeat("░", quotaBarWidth))
			continue
		}
		line := fmt.Sprintf("    %s  %s", label, renderQuotaBar(remain))
		if reset := formatQuotaReset(quota[metric.resetKey]); reset != "" {
			line += "  " + reset
		}
		fmt.Println(line)
	}
}

func getQuota(c *client, args quotaArguments) error {
	runners, err := c.listRunners()
	if err != nil {
		return err
	}
	type quotaReport struct {
		RunnerID  string                    `json:"runnerId"`
		Hostname  string                    `json:"hostname"`
		Connected bool                      `json:"connected"`
		Quotas    map[string]map[string]any `json:"quotas"`
	}
	reports := make([]quotaReport, 0, len(runners))
	for _, runner := range runners {
		quotas, err := c.getAgentInfo(runner.ID)
		if err != nil {
			return err
		}
		reports = append(reports, quotaReport{RunnerID: runner.ID, Hostname: runner.Hostname, Connected: runner.Connected, Quotas: quotas})
	}
	if args.output == "json" {
		humanized := make([]quotaReport, 0, len(reports))
		for _, report := range reports {
			copied := quotaReport{RunnerID: report.RunnerID, Hostname: report.Hostname, Connected: report.Connected}
			copied.Quotas = make(map[string]map[string]any, len(report.Quotas))
			for agentType, quota := range report.Quotas {
				if quota == nil {
					copied.Quotas[agentType] = nil
					continue
				}
				copied.Quotas[agentType] = humanReadableQuotaTimes(quota)
			}
			humanized = append(humanized, copied)
		}
		pretty, _ := json.MarshalIndent(humanized, "", "  ")
		fmt.Println(string(pretty))
		return nil
	}
	for index, report := range reports {
		if index > 0 {
			fmt.Println()
		}
		status := colorize("[offline]", colorDim)
		if report.Connected {
			status = colorize("[connected]", colorGreen)
		}
		fmt.Printf("runner: %s (%s) %s\n", report.Hostname, report.RunnerID, status)
		agentTypes := make([]string, 0, len(report.Quotas))
		for agentType, quota := range report.Quotas {
			if quota != nil {
				agentTypes = append(agentTypes, agentType)
			}
		}
		if len(agentTypes) == 0 {
			fmt.Println("  no quota data")
			continue
		}
		sort.Strings(agentTypes)
		for agentIndex, agentType := range agentTypes {
			if agentIndex > 0 {
				fmt.Println()
			}
			fmt.Printf("  %s\n", agentType)
			printQuotaBlock(report.Quotas[agentType])
		}
	}
	return nil
}

func updateQuota(c *client, args quotaArguments) error {
	result, err := c.updateQuota()
	if err != nil {
		return err
	}
	if args.output == "json" {
		pretty, _ := json.MarshalIndent(result, "", "  ")
		fmt.Println(string(pretty))
		return nil
	}
	queued, _ := result["queued"].(float64)
	fmt.Printf("Quota refresh queued for %d runner(s).\n", int(queued))
	return nil
}
