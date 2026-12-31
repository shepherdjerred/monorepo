package main

import (
	"bytes"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"
)

var providers = map[string]string{
	"claude": "claude-code",
	"agy":    "antigravity",
	"grok":   "grok",
}

type limitSpec struct {
	id    string
	label string
}

var limitSpecs = []limitSpec{
	{id: "five_hour", label: "5-hour"},
	{id: "seven_day", label: "Weekly"},
	{id: "spend_limit", label: "Spend limit"},
}

var (
	labelEffortRe = regexp.MustCompile(`(?i) \((none|low|medium|high|xhigh|max)\)$`)
	terminalIDRe  = regexp.MustCompile(`^t[0-9a-z]+$`)
)

const maxSafeInteger = 9007199254740991 // 2^53 - 1

type statusInput struct {
	SessionID     any                 `json:"session_id"`
	Model         *modelInput         `json:"model"`
	Effort        *effortInput        `json:"effort"`
	Cost          *costInput          `json:"cost"`
	ContextWindow *contextWindowInput `json:"context_window"`
	RateLimits    map[string]*limitIn `json:"rate_limits"`
}

type modelInput struct {
	DisplayName any `json:"display_name"`
	ID          any `json:"id"`
	Effort      any `json:"effort"`
}

type effortInput struct {
	Level any `json:"level"`
}

type costInput struct {
	TotalUSD     *float64 `json:"total_usd"`
	TotalCostUSD *float64 `json:"total_cost_usd"`
}

type contextWindowInput struct {
	UsedPercentage *float64 `json:"used_percentage"`
}

type limitIn struct {
	ResetsAt       *float64 `json:"resets_at"`
	UsedPercentage *float64 `json:"used_percentage"`
}

type publishedLimit struct {
	ID          string   `json:"id"`
	Label       string   `json:"label"`
	UsedPercent *float64 `json:"usedPercent,omitempty"`
	ResetsAt    *int64   `json:"resetsAt,omitempty"`
}

type publishedSession struct {
	Provider           string           `json:"provider"`
	SessionID          string           `json:"sessionId,omitempty"`
	Model              string           `json:"model,omitempty"`
	ModelSource        string           `json:"modelSource,omitempty"`
	Effort             string           `json:"effort,omitempty"`
	EffortSource       string           `json:"effortSource,omitempty"`
	CostUSD            *float64         `json:"costUsd,omitempty"`
	CostKind           string           `json:"costKind,omitempty"`
	CostScope          string           `json:"costScope,omitempty"`
	ContextUsedPercent *float64         `json:"contextUsedPercent,omitempty"`
	Limits             []publishedLimit `json:"limits,omitempty"`
}

type usageEnvelope struct {
	LaunchID string           `json:"launchId"`
	Session  publishedSession `json:"session"`
}

func displayText(value any) string {
	s, ok := value.(string)
	if !ok || utf8.RuneCountInString(s) > 200 {
		return ""
	}
	for _, r := range s {
		if unicode.Is(unicode.Cc, r) {
			return ""
		}
	}
	return strings.TrimSpace(s)
}

func isFinite(v float64) bool {
	return !math.IsNaN(v) && !math.IsInf(v, 0)
}

func isPercentage(value *float64) bool {
	return value != nil && isFinite(*value) && *value >= 0 && *value <= 100
}

func parseResetMs(resetsAt *float64) *int64 {
	if resetsAt == nil || !isFinite(*resetsAt) {
		return nil
	}
	ms := *resetsAt * 1000
	if !isFinite(ms) || ms <= 0 || ms > maxSafeInteger || math.Trunc(ms) != ms {
		return nil
	}
	v := int64(ms)
	return &v
}

func buildLimit(spec limitSpec, limit *limitIn) (publishedLimit, bool) {
	if limit == nil {
		return publishedLimit{}, false
	}
	resetsAtPtr := parseResetMs(limit.ResetsAt)
	var usedPtr *float64
	if isPercentage(limit.UsedPercentage) {
		v := *limit.UsedPercentage
		usedPtr = &v
	}
	if resetsAtPtr == nil && usedPtr == nil {
		return publishedLimit{}, false
	}
	return publishedLimit{
		ID:          spec.id,
		Label:       spec.label,
		UsedPercent: usedPtr,
		ResetsAt:    resetsAtPtr,
	}, true
}

func accountLimits(rateLimits map[string]*limitIn) []publishedLimit {
	var out []publishedLimit
	for _, spec := range limitSpecs {
		if item, ok := buildLimit(spec, rateLimits[spec.id]); ok {
			out = append(out, item)
		}
	}
	return out
}

func randomUUID() (string, error) {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		return "", fmt.Errorf("read random bytes: %w", err)
	}
	b[6] = (b[6] & 0x0f) | 0x40
	b[8] = (b[8] & 0x3f) | 0x80
	return fmt.Sprintf("%08x-%04x-%04x-%04x-%012x", b[0:4], b[4:6], b[6:8], b[8:10], b[10:16]), nil
}

func marshalNoEscape(v any) ([]byte, error) {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(v); err != nil {
		return nil, fmt.Errorf("encode json: %w", err)
	}
	return bytes.TrimSuffix(buf.Bytes(), []byte("\n")), nil
}

func writeUsageAtomic(dir, fileName, tempName string, contents []byte) error {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return fmt.Errorf("mkdir usage dir: %w", err)
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		return fmt.Errorf("open usage root: %w", err)
	}
	defer func() { _ = root.Close() }()

	if existing, readErr := root.ReadFile(fileName); readErr == nil {
		if bytes.Equal(existing, contents) {
			return nil
		}
	} else if !errors.Is(readErr, os.ErrNotExist) {
		return fmt.Errorf("read existing usage: %w", readErr)
	}

	f, err := root.OpenFile(tempName, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return fmt.Errorf("create temp usage: %w", err)
	}
	_, writeErr := f.Write(contents)
	closeErr := f.Close()
	if writeErr != nil || closeErr != nil {
		_ = root.Remove(tempName)
		return fmt.Errorf("write temp usage: %w", errors.Join(writeErr, closeErr))
	}
	if err := root.Rename(tempName, fileName); err != nil {
		_ = root.Remove(tempName)
		return fmt.Errorf("rename usage: %w", err)
	}
	return nil
}

func publish(session *publishedSession) {
	terminal := os.Getenv("HC_TERMINAL_ID")
	launchID := os.Getenv("AGENT_LAUNCH_ID")
	if !terminalIDRe.MatchString(terminal) ||
		launchID == "" ||
		os.Getenv("HERDR_AGENT_USAGE_PROVIDER") != session.Provider {
		return
	}
	home, err := os.UserHomeDir()
	if err != nil || home == "" {
		return
	}
	uuid, err := randomUUID()
	if err != nil {
		return
	}
	contents, err := marshalNoEscape(usageEnvelope{LaunchID: launchID, Session: *session})
	if err != nil {
		return
	}
	dir := filepath.Join(home, ".local", "state", "agent-reporter", "usage")
	// Herdr usage is optional. A filesystem failure must leave the native footer usable.
	_ = writeUsageAtomic(dir, terminal+".json", terminal+"."+uuid+".tmp", contents)
}

func extractEffort(provider, rawModel string, input *statusInput) string {
	if provider != "agy" {
		if input.Effort == nil {
			return ""
		}
		return displayText(input.Effort.Level)
	}
	if input.Model != nil {
		if effort := displayText(input.Model.Effort); effort != "" {
			return effort
		}
	}
	if m := labelEffortRe.FindStringSubmatch(rawModel); len(m) == 2 {
		return strings.ToLower(m[1])
	}
	return ""
}

func extractModelAndEffort(provider string, input *statusInput) (model, effort string) {
	var rawModel string
	if input.Model != nil {
		rawModel = displayText(input.Model.DisplayName)
		if rawModel == "" {
			rawModel = displayText(input.Model.ID)
		}
	}

	effort = extractEffort(provider, rawModel, input)
	model = rawModel
	if provider == "agy" && effort != "" {
		suffix := " (" + effort + ")"
		if strings.HasSuffix(strings.ToLower(rawModel), suffix) {
			model = rawModel[:len(rawModel)-len(suffix)]
		}
	}
	return model, effort
}

func extractCost(provider string, cost *costInput) *float64 {
	if cost == nil {
		return nil
	}
	if provider == "agy" {
		return cost.TotalUSD
	}
	return cost.TotalCostUSD
}

func formatStatusLine(model, effort string, cost, used *float64) string {
	parts := []string{"Model —"}
	if model != "" {
		parts[0] = model
	}
	if effort != "" {
		parts = append(parts, "effort "+effort)
	}
	if cost != nil && isFinite(*cost) && *cost > 0 {
		if *cost < 0.01 {
			parts = append(parts, "est. <$0.01")
		} else {
			parts = append(parts, fmt.Sprintf("est. $%.2f", *cost))
		}
	}
	if isPercentage(used) {
		parts = append(parts, fmt.Sprintf("ctx %d%% used", int64(math.Floor(*used+0.5))))
	}
	return strings.Join(parts, " · ")
}

func buildSession(provider, providerName, model, effort string, cost, used *float64, input statusInput) publishedSession {
	session := publishedSession{
		Provider:  providerName,
		SessionID: displayText(input.SessionID),
	}
	if model != "" {
		session.Model = model
		session.ModelSource = "live"
	}
	if effort != "" {
		session.Effort = effort
		session.EffortSource = "live"
	}
	if cost != nil && isFinite(*cost) && *cost >= 0 {
		v := *cost
		session.CostUSD = &v
		session.CostKind = "provider-estimate"
		if provider == "grok" {
			session.CostScope = "process"
		} else {
			session.CostScope = "session"
		}
	}
	if isPercentage(used) {
		v := *used
		session.ContextUsedPercent = &v
	}
	if limits := accountLimits(input.RateLimits); len(limits) > 0 {
		session.Limits = limits
	}
	return session
}

func run(args []string, stdin io.Reader, stdout io.Writer) error {
	var provider string
	if len(args) >= 2 {
		provider = args[1]
	}
	providerName, ok := providers[provider]
	if !ok {
		return fmt.Errorf("unsupported status line provider: %s", provider)
	}

	raw, err := io.ReadAll(stdin)
	if err != nil {
		return fmt.Errorf("read stdin: %w", err)
	}
	var input statusInput
	if err := json.Unmarshal(raw, &input); err != nil {
		return fmt.Errorf("parse stdin json: %w", err)
	}

	model, effort := extractModelAndEffort(provider, &input)
	cost := extractCost(provider, input.Cost)
	var used *float64
	if input.ContextWindow != nil {
		used = input.ContextWindow.UsedPercentage
	}

	if _, err := fmt.Fprintln(stdout, formatStatusLine(model, effort, cost, used)); err != nil {
		return fmt.Errorf("write stdout: %w", err)
	}

	session := buildSession(provider, providerName, model, effort, cost, used, input)
	publish(&session)
	return nil
}

func main() {
	if err := run(os.Args, os.Stdin, os.Stdout); err != nil {
		_, _ = fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
