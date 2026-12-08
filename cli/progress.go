package main

import (
	"fmt"
	"math"
	"os"
	"strings"
	"time"
)

const (
	quotaBarWidth = 20

	colorReset  = "\x1b[0m"
	colorRed    = "\x1b[31m"
	colorGreen  = "\x1b[32m"
	colorYellow = "\x1b[33m"
	colorDim    = "\x1b[2m"
)

func stdoutIsTerminal() bool {
	info, err := os.Stdout.Stat()
	return err == nil && info.Mode()&os.ModeCharDevice != 0
}

func colorEnabled() bool {
	if _, disabled := os.LookupEnv("NO_COLOR"); disabled {
		return false
	}
	return stdoutIsTerminal()
}

func colorize(text, color string) string {
	if color == "" || !colorEnabled() {
		return text
	}
	return color + text + colorReset
}

func quotaColor(remain float64) string {
	switch {
	case remain >= 0.5:
		return colorGreen
	case remain >= 0.2:
		return colorYellow
	default:
		return colorRed
	}
}

func renderQuotaBar(remain float64) string {
	remain = math.Max(0, math.Min(1, remain))
	filled := int(math.Round(remain * quotaBarWidth))
	bar := strings.Repeat("█", filled) + strings.Repeat("░", quotaBarWidth-filled)
	return fmt.Sprintf("%s %3.0f%%", colorize(bar, quotaColor(remain)), remain*100)
}

func shortDuration(duration time.Duration) string {
	if duration < 0 {
		duration = 0
	}
	if duration < time.Minute {
		return "less than a minute"
	}
	days := int(duration.Hours()) / 24
	hours := int(duration.Hours()) % 24
	minutes := int(duration.Minutes()) % 60
	var parts []string
	if days > 0 {
		parts = append(parts, pluralize(days, "day"))
	}
	if hours > 0 {
		parts = append(parts, pluralize(hours, "hour"))
	}
	if minutes > 0 && days == 0 {
		parts = append(parts, pluralize(minutes, "minute"))
	}
	return strings.Join(parts, " ")
}

func pluralize(value int, unit string) string {
	if value == 1 {
		return fmt.Sprintf("%d %s", value, unit)
	}
	return fmt.Sprintf("%d %ss", value, unit)
}

func formatRelativeTime(t time.Time) string {
	elapsed := time.Since(t)
	if elapsed < 0 {
		return "just now"
	}
	return shortDuration(elapsed) + " ago"
}

func formatQuotaReset(value any) string {
	t, ok := quotaTimeFromValue(value)
	if !ok {
		return ""
	}
	until := time.Until(t)
	if until <= 0 {
		return "reset overdue"
	}
	if until < 7*24*time.Hour {
		return "resets in " + shortDuration(until)
	}
	return "resets " + t.Local().Format("2006-01-02 15:04 MST")
}

func quotaNumber(value any) (float64, bool) {
	switch v := value.(type) {
	case float64:
		return v, true
	case float32:
		return float64(v), true
	case int:
		return float64(v), true
	case int64:
		return float64(v), true
	}
	return 0, false
}
