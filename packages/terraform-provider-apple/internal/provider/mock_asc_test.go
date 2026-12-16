package provider_test

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"testing"
)

func TestMain(m *testing.M) {
	if os.Getenv("MOCK_ASC_HELPER") == "1" {
		os.Exit(runMockASC(os.Getenv("MOCK_ASC_STATE"), os.Args[1:]))
	}
	os.Exit(m.Run())
}

type mockASCState struct {
	NextID               int                                    `json:"nextId"`
	WebAuthAuthenticated bool                                   `json:"webAuthAuthenticated"`
	WebAuthFailStderr    string                                 `json:"webAuthFailStderr,omitempty"`
	BundleIDs            map[string]*mockBundleID               `json:"bundleIds"`
	Capabilities         map[string]*mockCapability             `json:"capabilities"`
	CIProducts           []mockCIProduct                        `json:"ciProducts"`
	CIWorkflows          map[string]*mockCIWorkflow             `json:"ciWorkflows"`
	BetaGroups           map[string]*mockBetaGroup              `json:"betaGroups"`
	BetaAppLocalizations map[string]*mockBetaAppLocalization    `json:"betaAppLocalizations"`
	Apps                 map[string]*mockApp                    `json:"apps"`
	AppMetadata          map[string]map[string]*mockAppMetadata `json:"appMetadata"`
	Webhooks             map[string]*mockWebhook                `json:"webhooks"`
	Certificates         []mockCertificate                      `json:"certificates"`
	Profiles             []mockProfile                          `json:"profiles"`
	Devices              []mockDevice                           `json:"devices"`
}

type mockBundleID struct {
	ID         string `json:"id"`
	Identifier string `json:"identifier"`
	Name       string `json:"name"`
	Platform   string `json:"platform"`
	SeedID     string `json:"seedId"`
}

type mockCapability struct {
	ID             string          `json:"id"`
	BundleID       string          `json:"bundleId"`
	CapabilityType string          `json:"capabilityType"`
	Settings       json.RawMessage `json:"settings,omitempty"`
}

type mockCIProduct struct {
	ID                  string `json:"id"`
	AppID               string `json:"appId"`
	BundleID            string `json:"bundleId"`
	Name                string `json:"name"`
	ProductType         string `json:"productType"`
	PrimaryRepositoryID string `json:"primaryRepositoryId"`
}

type mockCIWorkflow struct {
	ID         string          `json:"id"`
	Attributes json.RawMessage `json:"attributes"`
}

type mockBetaGroup struct {
	ID                     string `json:"id"`
	AppID                  string `json:"appId"`
	Name                   string `json:"name"`
	IsInternalGroup        bool   `json:"isInternalGroup"`
	HasAccessToAllBuilds   bool   `json:"hasAccessToAllBuilds"`
	PublicLinkEnabled      bool   `json:"publicLinkEnabled"`
	PublicLinkLimitEnabled bool   `json:"publicLinkLimitEnabled"`
	PublicLinkLimit        int64  `json:"publicLinkLimit"`
	FeedbackEnabled        bool   `json:"feedbackEnabled"`
	PublicLink             string `json:"publicLink"`
}

type mockBetaAppLocalization struct {
	ID               string `json:"id"`
	AppID            string `json:"appId"`
	Locale           string `json:"locale"`
	Description      string `json:"description"`
	FeedbackEmail    string `json:"feedbackEmail"`
	MarketingURL     string `json:"marketingUrl"`
	PrivacyPolicyURL string `json:"privacyPolicyUrl"`
}

type mockApp struct {
	ID            string `json:"id"`
	Name          string `json:"name"`
	BundleID      string `json:"bundleId"`
	SKU           string `json:"sku"`
	PrimaryLocale string `json:"primaryLocale"`
}

type mockAppMetadata struct {
	Locale          string `json:"locale"`
	Description     string `json:"description"`
	Keywords        string `json:"keywords"`
	SupportURL      string `json:"supportUrl"`
	MarketingURL    string `json:"marketingUrl"`
	PromotionalText string `json:"promotionalText"`
	WhatsNew        string `json:"whatsNew"`
}

type mockWebhook struct {
	ID         string   `json:"id"`
	AppID      string   `json:"appId"`
	Name       string   `json:"name"`
	URL        string   `json:"url"`
	Secret     string   `json:"secret"`
	Enabled    bool     `json:"enabled"`
	EventTypes []string `json:"eventTypes"`
}

type mockCertificate struct {
	ID              string `json:"id"`
	Name            string `json:"name"`
	CertificateType string `json:"certificateType"`
	SerialNumber    string `json:"serialNumber"`
	ExpirationDate  string `json:"expirationDate"`
	DisplayName     string `json:"displayName"`
}

type mockProfile struct {
	ID             string `json:"id"`
	Name           string `json:"name"`
	ProfileType    string `json:"profileType"`
	ProfileState   string `json:"profileState"`
	UUID           string `json:"uuid"`
	ExpirationDate string `json:"expirationDate"`
	BundleID       string `json:"bundleId"`
}

type mockDevice struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	UDID     string `json:"udid"`
	Platform string `json:"platform"`
	Status   string `json:"status"`
	Model    string `json:"model"`
}

type mockASC struct {
	binaryPath string
	statePath  string
}

func newMockASC(t *testing.T, initial mockASCState) *mockASC {
	t.Helper()
	ensureStateMaps(&initial)

	dir := t.TempDir()
	statePath := filepath.Join(dir, "state.json")
	if err := saveMockState(statePath, &initial); err != nil {
		t.Fatalf("write initial mock asc state: %v", err)
	}

	exe, err := os.Executable()
	if err != nil {
		t.Fatalf("resolve test executable: %v", err)
	}

	binPath := filepath.Join(dir, "asc")
	script := fmt.Sprintf(
		"#!/bin/sh\nexport MOCK_ASC_HELPER=1\nexport MOCK_ASC_STATE='%s'\nexec '%s' \"$@\"\n",
		shellSingleQuoteEscape(statePath),
		shellSingleQuoteEscape(exe),
	)
	if err := os.WriteFile(binPath, []byte(script), 0o700); err != nil {
		t.Fatalf("write mock asc wrapper: %v", err)
	}

	return &mockASC{
		binaryPath: binPath,
		statePath:  statePath,
	}
}

func (m *mockASC) BinaryPath() string {
	return m.binaryPath
}

func (m *mockASC) LoadState(t *testing.T) mockASCState {
	t.Helper()
	st, err := loadMockState(m.statePath)
	if err != nil {
		t.Fatalf("load mock asc state: %v", err)
	}
	return st
}

func (m *mockASC) SaveState(t *testing.T, st mockASCState) {
	t.Helper()
	ensureStateMaps(&st)
	if err := saveMockState(m.statePath, &st); err != nil {
		t.Fatalf("save mock asc state: %v", err)
	}
}

func shellSingleQuoteEscape(s string) string {
	return strings.ReplaceAll(s, "'", "'\"'\"'")
}

func ensureStateMaps(st *mockASCState) {
	if st.BundleIDs == nil {
		st.BundleIDs = make(map[string]*mockBundleID)
	}
	if st.Capabilities == nil {
		st.Capabilities = make(map[string]*mockCapability)
	}
	if st.CIWorkflows == nil {
		st.CIWorkflows = make(map[string]*mockCIWorkflow)
	}
	if st.BetaGroups == nil {
		st.BetaGroups = make(map[string]*mockBetaGroup)
	}
	if st.BetaAppLocalizations == nil {
		st.BetaAppLocalizations = make(map[string]*mockBetaAppLocalization)
	}
	if st.Apps == nil {
		st.Apps = make(map[string]*mockApp)
	}
	if st.AppMetadata == nil {
		st.AppMetadata = make(map[string]map[string]*mockAppMetadata)
	}
	if st.Webhooks == nil {
		st.Webhooks = make(map[string]*mockWebhook)
	}
}

func loadMockState(path string) (mockASCState, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return mockASCState{}, err
	}
	var st mockASCState
	if err := json.Unmarshal(raw, &st); err != nil {
		return mockASCState{}, err
	}
	ensureStateMaps(&st)
	return st, nil
}

func saveMockState(path string, st *mockASCState) error {
	raw, err := json.MarshalIndent(st, "", "  ")
	if err != nil {
		return err
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, raw, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

func (st *mockASCState) nextID(prefix string) string {
	st.NextID++
	return fmt.Sprintf("%s-%d", prefix, st.NextID)
}

var bareBoolFlags = map[string]bool{
	"confirm":                   true,
	"paginate":                  true,
	"internal":                  true,
	"access-all-builds":         true,
	"public-link-enabled":       true,
	"public-link-limit-enabled": true,
	"feedback-enabled":          true,
}

type parsedFlags struct {
	vals  map[string]string
	bools map[string]bool
	seen  map[string]bool
}

func parseMockFlags(args []string) parsedFlags {
	pf := parsedFlags{
		vals:  make(map[string]string),
		bools: make(map[string]bool),
		seen:  make(map[string]bool),
	}
	for i := 0; i < len(args); i++ {
		arg := args[i]
		if !strings.HasPrefix(arg, "--") {
			continue
		}
		trimmed := strings.TrimPrefix(arg, "--")
		if k, v, hasEq := strings.Cut(trimmed, "="); hasEq {
			pf.seen[k] = true
			pf.vals[k] = v
			if b, err := strconv.ParseBool(v); err == nil {
				pf.bools[k] = b
			}
			continue
		}
		pf.seen[trimmed] = true
		if bareBoolFlags[trimmed] {
			pf.bools[trimmed] = true
			continue
		}
		if i+1 < len(args) {
			i++
			pf.vals[trimmed] = args[i]
			if b, err := strconv.ParseBool(args[i]); err == nil {
				pf.bools[trimmed] = b
			}
		}
	}
	return pf
}

func emitJSON(v any) int {
	if err := json.NewEncoder(os.Stdout).Encode(v); err != nil {
		_, _ = fmt.Fprintf(os.Stderr, "encode json: %v\n", err)
		return 1
	}
	return 0
}

func emitError(msg string) int {
	_, _ = fmt.Fprintln(os.Stderr, msg)
	return 1
}

func runMockASC(statePath string, args []string) int {
	st, err := loadMockState(statePath)
	if err != nil {
		return emitError(fmt.Sprintf("load mock state: %v", err))
	}
	if len(args) == 0 {
		return emitError("missing asc command")
	}

	code, mutated := dispatchMockASC(&st, args)
	if code == 0 && mutated {
		if err := saveMockState(statePath, &st); err != nil {
			return emitError(fmt.Sprintf("save mock state: %v", err))
		}
	}
	return code
}

func dispatchMockASC(st *mockASCState, args []string) (int, bool) {
	switch args[0] {
	case "web":
		return handleMockWeb(st, args[1:]), false
	case "bundle-ids":
		return handleMockBundleIDs(st, args[1:])
	case "xcode-cloud":
		return handleMockXcodeCloud(st, args[1:])
	case "testflight":
		return handleMockTestFlight(st, args[1:])
	case "apps":
		return handleMockApps(st, args[1:])
	case "webhooks":
		return handleMockWebhooks(st, args[1:])
	case "certificates":
		return handleMockCertificates(st, args[1:]), false
	case "profiles":
		return handleMockProfiles(st, args[1:]), false
	case "devices":
		return handleMockDevices(st, args[1:]), false
	default:
		return emitError("unknown mock asc command: " + strings.Join(args, " ")), false
	}
}

func handleMockWeb(st *mockASCState, args []string) int {
	if len(args) >= 2 && args[0] == "auth" && args[1] == "status" {
		if st.WebAuthFailStderr != "" {
			return emitError(st.WebAuthFailStderr)
		}
		return emitJSON(map[string]bool{
			"authenticated": st.WebAuthAuthenticated,
			"valid":         st.WebAuthAuthenticated,
		})
	}
	return emitError("unknown web subcommand: " + strings.Join(args, " "))
}

func bundleIDEnvelope(b *mockBundleID) map[string]any {
	return map[string]any{
		"id": b.ID,
		"attributes": map[string]any{
			"identifier": b.Identifier,
			"name":       b.Name,
			"platform":   b.Platform,
			"seedId":     b.SeedID,
		},
	}
}

func handleMockBundleIDs(st *mockASCState, args []string) (int, bool) {
	if len(args) == 0 {
		return emitError("missing bundle-ids subcommand"), false
	}
	if args[0] == "capabilities" {
		return handleMockCapabilities(st, args[1:])
	}
	flags := parseMockFlags(args[1:])
	switch args[0] {
	case "list":
		identFilter := flags.vals["identifier"]
		keys := make([]string, 0, len(st.BundleIDs))
		for k := range st.BundleIDs {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		items := make([]map[string]any, 0, len(keys))
		for _, k := range keys {
			b := st.BundleIDs[k]
			if identFilter != "" && !strings.HasPrefix(b.Identifier, identFilter) {
				continue
			}
			items = append(items, bundleIDEnvelope(b))
		}
		return emitJSON(map[string]any{"data": items}), false
	case "view":
		b, ok := st.BundleIDs[flags.vals["id"]]
		if !ok {
			return emitError("404 not found: bundle id " + flags.vals["id"]), false
		}
		return emitJSON(map[string]any{"data": bundleIDEnvelope(b)}), false
	case "create":
		id := st.nextID("bid")
		b := &mockBundleID{
			ID:         id,
			Identifier: flags.vals["identifier"],
			Name:       flags.vals["name"],
			Platform:   flags.vals["platform"],
			SeedID:     "TEAM123456",
		}
		st.BundleIDs[id] = b
		return emitJSON(map[string]any{"data": bundleIDEnvelope(b)}), true
	case "update":
		b, ok := st.BundleIDs[flags.vals["id"]]
		if !ok {
			return emitError("404 not found: bundle id " + flags.vals["id"]), false
		}
		b.Name = flags.vals["name"]
		return emitJSON(map[string]any{"data": bundleIDEnvelope(b)}), true
	case "delete":
		id := flags.vals["id"]
		if _, ok := st.BundleIDs[id]; !ok {
			return emitError("404 not found: bundle id " + id), false
		}
		delete(st.BundleIDs, id)
		for capID, capItem := range st.Capabilities {
			if capItem.BundleID == id {
				delete(st.Capabilities, capID)
			}
		}
		return emitJSON(map[string]any{}), true
	default:
		return emitError("unknown bundle-ids subcommand: " + args[0]), false
	}
}

func capabilityEnvelope(c *mockCapability) map[string]any {
	attrs := map[string]any{
		"capabilityType": c.CapabilityType,
	}
	if len(c.Settings) > 0 {
		attrs["settings"] = c.Settings
	}
	return map[string]any{
		"id":         c.ID,
		"attributes": attrs,
	}
}

func handleMockCapabilities(st *mockASCState, args []string) (int, bool) {
	if len(args) == 0 {
		return emitError("missing capabilities subcommand"), false
	}
	flags := parseMockFlags(args[1:])
	switch args[0] {
	case "list":
		bundleID := flags.vals["bundle"]
		if _, exists := st.BundleIDs[bundleID]; !exists && len(st.BundleIDs) > 0 {
			return emitError("404 not found: bundle id " + bundleID), false
		}
		keys := make([]string, 0, len(st.Capabilities))
		for k := range st.Capabilities {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		items := make([]map[string]any, 0, len(keys))
		for _, k := range keys {
			c := st.Capabilities[k]
			if c.BundleID != bundleID {
				continue
			}
			items = append(items, capabilityEnvelope(c))
		}
		return emitJSON(map[string]any{"data": items}), false
	case "add":
		id := st.nextID("cap")
		c := &mockCapability{
			ID:             id,
			BundleID:       flags.vals["bundle"],
			CapabilityType: flags.vals["capability"],
		}
		if raw := strings.TrimSpace(flags.vals["settings"]); raw != "" {
			c.Settings = json.RawMessage(raw)
		}
		st.Capabilities[id] = c
		return emitJSON(map[string]any{"data": capabilityEnvelope(c)}), true
	case "update":
		c, ok := st.Capabilities[flags.vals["id"]]
		if !ok {
			return emitError("404 not found: capability " + flags.vals["id"]), false
		}
		if raw := strings.TrimSpace(flags.vals["settings"]); raw != "" {
			c.Settings = json.RawMessage(raw)
		}
		return emitJSON(map[string]any{"data": capabilityEnvelope(c)}), true
	case "remove":
		id := flags.vals["id"]
		if _, ok := st.Capabilities[id]; !ok {
			return emitError("404 not found: capability " + id), false
		}
		delete(st.Capabilities, id)
		return emitJSON(map[string]any{}), true
	default:
		return emitError("unknown capabilities subcommand: " + args[0]), false
	}
}

func handleMockXcodeCloud(st *mockASCState, args []string) (int, bool) {
	if len(args) == 0 {
		return emitError("missing xcode-cloud subcommand"), false
	}
	switch args[0] {
	case "products":
		return handleMockCIProducts(st, args[1:]), false
	case "workflows":
		return handleMockCIWorkflows(st, args[1:])
	default:
		return emitError("unknown xcode-cloud subcommand: " + args[0]), false
	}
}

func handleMockCIProducts(st *mockASCState, args []string) int {
	if len(args) == 0 || args[0] != "list" {
		return emitError("unknown xcode-cloud products subcommand")
	}
	flags := parseMockFlags(args[1:])
	selector := flags.vals["app"]
	items := make([]map[string]any, 0, len(st.CIProducts))
	for _, p := range st.CIProducts {
		if selector != "" && p.AppID != selector && p.BundleID != selector {
			continue
		}
		repoData := []map[string]string{}
		if p.PrimaryRepositoryID != "" {
			repoData = append(repoData, map[string]string{"id": p.PrimaryRepositoryID})
		}
		items = append(items, map[string]any{
			"id": p.ID,
			"attributes": map[string]any{
				"name":        p.Name,
				"productType": p.ProductType,
			},
			"relationships": map[string]any{
				"primaryRepositories": map[string]any{
					"data": repoData,
				},
			},
		})
	}
	return emitJSON(map[string]any{"data": items})
}

func extractWorkflowAttributes(raw []byte) (map[string]any, error) {
	var parsed map[string]any
	if err := json.Unmarshal(raw, &parsed); err != nil {
		return nil, err
	}
	if dataObj, ok := parsed["data"].(map[string]any); ok {
		if attrs, ok := dataObj["attributes"].(map[string]any); ok {
			return attrs, nil
		}
	}
	if attrs, ok := parsed["attributes"].(map[string]any); ok {
		return attrs, nil
	}
	return parsed, nil
}

func handleMockCIWorkflows(st *mockASCState, args []string) (int, bool) {
	if len(args) == 0 {
		return emitError("missing xcode-cloud workflows subcommand"), false
	}
	flags := parseMockFlags(args[1:])
	switch args[0] {
	case "view":
		wf, ok := st.CIWorkflows[flags.vals["id"]]
		if !ok {
			return emitError("404 not found: ci workflow " + flags.vals["id"]), false
		}
		return emitJSON(map[string]any{
			"data": map[string]any{"id": wf.ID, "attributes": wf.Attributes},
		}), false
	case "create":
		raw, err := os.ReadFile(flags.vals["file"])
		if err != nil {
			return emitError(fmt.Sprintf("read workflow payload: %v", err)), false
		}
		attrs, err := extractWorkflowAttributes(raw)
		if err != nil {
			return emitError(fmt.Sprintf("parse workflow payload: %v", err)), false
		}
		encoded, err := json.Marshal(attrs)
		if err != nil {
			return emitError(fmt.Sprintf("encode workflow attributes: %v", err)), false
		}
		id := st.nextID("wf")
		wf := &mockCIWorkflow{ID: id, Attributes: encoded}
		st.CIWorkflows[id] = wf
		return emitJSON(map[string]any{
			"data": map[string]any{"id": wf.ID, "attributes": wf.Attributes},
		}), true
	case "update":
		wf, ok := st.CIWorkflows[flags.vals["id"]]
		if !ok {
			return emitError("404 not found: ci workflow " + flags.vals["id"]), false
		}
		raw, err := os.ReadFile(flags.vals["file"])
		if err != nil {
			return emitError(fmt.Sprintf("read workflow payload: %v", err)), false
		}
		incoming, err := extractWorkflowAttributes(raw)
		if err != nil {
			return emitError(fmt.Sprintf("parse workflow payload: %v", err)), false
		}
		merged := map[string]any{}
		if len(wf.Attributes) > 0 {
			_ = json.Unmarshal(wf.Attributes, &merged)
		}
		for k, v := range incoming {
			merged[k] = v
		}
		encoded, err := json.Marshal(merged)
		if err != nil {
			return emitError(fmt.Sprintf("encode workflow attributes: %v", err)), false
		}
		wf.Attributes = encoded
		return emitJSON(map[string]any{
			"data": map[string]any{"id": wf.ID, "attributes": wf.Attributes},
		}), true
	case "delete":
		id := flags.vals["id"]
		if _, ok := st.CIWorkflows[id]; !ok {
			return emitError("404 not found: ci workflow " + id), false
		}
		delete(st.CIWorkflows, id)
		return emitJSON(map[string]any{}), true
	default:
		return emitError("unknown xcode-cloud workflows subcommand: " + args[0]), false
	}
}

func handleMockTestFlight(st *mockASCState, args []string) (int, bool) {
	if len(args) == 0 {
		return emitError("missing testflight subcommand"), false
	}
	switch args[0] {
	case "groups":
		return handleMockBetaGroups(st, args[1:])
	case "app-localizations":
		return handleMockBetaLocalizations(st, args[1:])
	default:
		return emitError("unknown testflight subcommand: " + args[0]), false
	}
}

func betaGroupEnvelope(g *mockBetaGroup) map[string]any {
	return map[string]any{
		"id": g.ID,
		"attributes": map[string]any{
			"name":                   g.Name,
			"isInternalGroup":        g.IsInternalGroup,
			"hasAccessToAllBuilds":   g.HasAccessToAllBuilds,
			"publicLinkEnabled":      g.PublicLinkEnabled,
			"publicLinkLimitEnabled": g.PublicLinkLimitEnabled,
			"publicLinkLimit":        g.PublicLinkLimit,
			"feedbackEnabled":        g.FeedbackEnabled,
			"publicLink":             g.PublicLink,
		},
	}
}

func handleMockBetaGroups(st *mockASCState, args []string) (int, bool) {
	if len(args) == 0 {
		return emitError("missing testflight groups subcommand"), false
	}
	flags := parseMockFlags(args[1:])
	switch args[0] {
	case "view":
		g, ok := st.BetaGroups[flags.vals["id"]]
		if !ok {
			return emitError("404 not found: beta group " + flags.vals["id"]), false
		}
		return emitJSON(map[string]any{"data": betaGroupEnvelope(g)}), false
	case "create":
		id := st.nextID("bg")
		limit, _ := strconv.ParseInt(flags.vals["public-link-limit"], 10, 64)
		g := &mockBetaGroup{
			ID:                     id,
			AppID:                  flags.vals["app"],
			Name:                   flags.vals["name"],
			IsInternalGroup:        flags.bools["internal"],
			HasAccessToAllBuilds:   flags.bools["access-all-builds"],
			PublicLinkEnabled:      flags.bools["public-link-enabled"],
			PublicLinkLimitEnabled: flags.bools["public-link-limit-enabled"],
			PublicLinkLimit:        limit,
			FeedbackEnabled:        flags.bools["feedback-enabled"],
		}
		if g.PublicLinkEnabled {
			g.PublicLink = "https://testflight.apple.com/join/" + id
		}
		st.BetaGroups[id] = g
		return emitJSON(map[string]any{"data": betaGroupEnvelope(g)}), true
	case "edit":
		g, ok := st.BetaGroups[flags.vals["id"]]
		if !ok {
			return emitError("404 not found: beta group " + flags.vals["id"]), false
		}
		if name, ok := flags.vals["name"]; ok {
			g.Name = name
		}
		if flags.seen["public-link-enabled"] {
			g.PublicLinkEnabled = flags.bools["public-link-enabled"]
		}
		if flags.seen["public-link-limit-enabled"] {
			g.PublicLinkLimitEnabled = flags.bools["public-link-limit-enabled"]
		}
		if flags.seen["feedback-enabled"] {
			g.FeedbackEnabled = flags.bools["feedback-enabled"]
		}
		if rawLimit, ok := flags.vals["public-link-limit"]; ok {
			g.PublicLinkLimit, _ = strconv.ParseInt(rawLimit, 10, 64)
		} else if !g.PublicLinkLimitEnabled {
			g.PublicLinkLimit = 0
		}
		if g.PublicLinkEnabled {
			g.PublicLink = "https://testflight.apple.com/join/" + g.ID
		} else {
			g.PublicLink = ""
		}
		return emitJSON(map[string]any{"data": betaGroupEnvelope(g)}), true
	case "delete":
		id := flags.vals["id"]
		if _, ok := st.BetaGroups[id]; !ok {
			return emitError("404 not found: beta group " + id), false
		}
		delete(st.BetaGroups, id)
		return emitJSON(map[string]any{}), true
	default:
		return emitError("unknown testflight groups subcommand: " + args[0]), false
	}
}

func betaLocEnvelope(loc *mockBetaAppLocalization) map[string]any {
	return map[string]any{
		"id": loc.ID,
		"attributes": map[string]any{
			"locale":           loc.Locale,
			"description":      loc.Description,
			"feedbackEmail":    loc.FeedbackEmail,
			"marketingUrl":     loc.MarketingURL,
			"privacyPolicyUrl": loc.PrivacyPolicyURL,
		},
	}
}

func handleMockBetaLocalizations(st *mockASCState, args []string) (int, bool) {
	if len(args) == 0 {
		return emitError("missing app-localizations subcommand"), false
	}
	flags := parseMockFlags(args[1:])
	switch args[0] {
	case "view":
		loc, ok := st.BetaAppLocalizations[flags.vals["id"]]
		if !ok {
			return emitError("404 not found: beta app localization " + flags.vals["id"]), false
		}
		return emitJSON(map[string]any{"data": betaLocEnvelope(loc)}), false
	case "create":
		id := st.nextID("bal")
		loc := &mockBetaAppLocalization{
			ID:               id,
			AppID:            flags.vals["app"],
			Locale:           flags.vals["locale"],
			Description:      flags.vals["description"],
			FeedbackEmail:    flags.vals["feedback-email"],
			MarketingURL:     flags.vals["marketing-url"],
			PrivacyPolicyURL: flags.vals["privacy-policy-url"],
		}
		st.BetaAppLocalizations[id] = loc
		return emitJSON(map[string]any{"data": betaLocEnvelope(loc)}), true
	case "update":
		loc, ok := st.BetaAppLocalizations[flags.vals["id"]]
		if !ok {
			return emitError("404 not found: beta app localization " + flags.vals["id"]), false
		}
		loc.Description = flags.vals["description"]
		loc.FeedbackEmail = flags.vals["feedback-email"]
		loc.MarketingURL = flags.vals["marketing-url"]
		loc.PrivacyPolicyURL = flags.vals["privacy-policy-url"]
		return emitJSON(map[string]any{"data": betaLocEnvelope(loc)}), true
	case "delete":
		id := flags.vals["id"]
		if _, ok := st.BetaAppLocalizations[id]; !ok {
			return emitError("404 not found: beta app localization " + id), false
		}
		delete(st.BetaAppLocalizations, id)
		return emitJSON(map[string]any{}), true
	default:
		return emitError("unknown app-localizations subcommand: " + args[0]), false
	}
}

func appEnvelope(a *mockApp) map[string]any {
	return map[string]any{
		"id": a.ID,
		"attributes": map[string]any{
			"name":          a.Name,
			"bundleId":      a.BundleID,
			"sku":           a.SKU,
			"primaryLocale": a.PrimaryLocale,
		},
	}
}

func handleMockApps(st *mockASCState, args []string) (int, bool) {
	if len(args) == 0 {
		return emitError("missing apps subcommand"), false
	}
	if args[0] == "info" {
		return handleMockAppsInfo(st, args[1:])
	}
	flags := parseMockFlags(args[1:])
	switch args[0] {
	case "view":
		a, ok := st.Apps[flags.vals["id"]]
		if !ok {
			return emitError("404 not found: app " + flags.vals["id"]), false
		}
		return emitJSON(map[string]any{"data": appEnvelope(a)}), false
	case "list":
		bundleFilter := flags.vals["bundle-id"]
		keys := make([]string, 0, len(st.Apps))
		for k := range st.Apps {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		items := make([]map[string]any, 0, len(keys))
		for _, k := range keys {
			a := st.Apps[k]
			if bundleFilter != "" && a.BundleID != bundleFilter {
				continue
			}
			items = append(items, appEnvelope(a))
		}
		return emitJSON(map[string]any{"data": items}), false
	case "update":
		a, ok := st.Apps[flags.vals["id"]]
		if !ok {
			return emitError("404 not found: app " + flags.vals["id"]), false
		}
		if loc, ok := flags.vals["primary-locale"]; ok {
			a.PrimaryLocale = loc
		}
		return emitJSON(map[string]any{"data": appEnvelope(a)}), true
	default:
		return emitError("unknown apps subcommand: " + args[0]), false
	}
}

func handleMockAppsInfo(st *mockASCState, args []string) (int, bool) {
	if len(args) == 0 {
		return emitError("missing apps info subcommand"), false
	}
	flags := parseMockFlags(args[1:])
	appID := flags.vals["app"]
	if _, ok := st.Apps[appID]; !ok {
		return emitError("404 not found: app " + appID), false
	}
	switch args[0] {
	case "view":
		byLocale := st.AppMetadata[appID]
		locales := make([]string, 0, len(byLocale))
		for loc := range byLocale {
			locales = append(locales, loc)
		}
		sort.Strings(locales)
		items := make([]map[string]any, 0, len(locales))
		for _, loc := range locales {
			m := byLocale[loc]
			items = append(items, map[string]any{
				"attributes": map[string]any{
					"locale":          m.Locale,
					"description":     m.Description,
					"keywords":        m.Keywords,
					"supportUrl":      m.SupportURL,
					"marketingUrl":    m.MarketingURL,
					"promotionalText": m.PromotionalText,
					"whatsNew":        m.WhatsNew,
				},
			})
		}
		return emitJSON(map[string]any{"data": items}), false
	case "edit":
		locale := flags.vals["locale"]
		if st.AppMetadata[appID] == nil {
			st.AppMetadata[appID] = make(map[string]*mockAppMetadata)
		}
		st.AppMetadata[appID][locale] = &mockAppMetadata{
			Locale:          locale,
			Description:     flags.vals["description"],
			Keywords:        flags.vals["keywords"],
			SupportURL:      flags.vals["support-url"],
			MarketingURL:    flags.vals["marketing-url"],
			PromotionalText: flags.vals["promotional-text"],
			WhatsNew:        flags.vals["whats-new"],
		}
		return emitJSON(map[string]any{}), true
	default:
		return emitError("unknown apps info subcommand: " + args[0]), false
	}
}

func webhookEnvelope(w *mockWebhook) map[string]any {
	return map[string]any{
		"id": w.ID,
		"attributes": map[string]any{
			"name":       w.Name,
			"url":        w.URL,
			"enabled":    w.Enabled,
			"eventTypes": w.EventTypes,
		},
	}
}

func splitEvents(csv string) []string {
	if strings.TrimSpace(csv) == "" {
		return []string{}
	}
	parts := strings.Split(csv, ",")
	out := make([]string, 0, len(parts))
	for _, p := range parts {
		if trimmed := strings.TrimSpace(p); trimmed != "" {
			out = append(out, trimmed)
		}
	}
	return out
}

func handleMockWebhooks(st *mockASCState, args []string) (int, bool) {
	if len(args) == 0 {
		return emitError("missing webhooks subcommand"), false
	}
	flags := parseMockFlags(args[1:])
	switch args[0] {
	case "view":
		w, ok := st.Webhooks[flags.vals["webhook-id"]]
		if !ok {
			return emitError("404 not found: webhook " + flags.vals["webhook-id"]), false
		}
		return emitJSON(map[string]any{"data": webhookEnvelope(w)}), false
	case "create":
		id := st.nextID("wh")
		w := &mockWebhook{
			ID:         id,
			AppID:      flags.vals["app"],
			Name:       flags.vals["name"],
			URL:        flags.vals["url"],
			Secret:     flags.vals["secret"],
			Enabled:    flags.bools["enabled"],
			EventTypes: splitEvents(flags.vals["events"]),
		}
		st.Webhooks[id] = w
		return emitJSON(map[string]any{"data": webhookEnvelope(w)}), true
	case "update":
		w, ok := st.Webhooks[flags.vals["webhook-id"]]
		if !ok {
			return emitError("404 not found: webhook " + flags.vals["webhook-id"]), false
		}
		w.Name = flags.vals["name"]
		w.URL = flags.vals["url"]
		w.Enabled = flags.bools["enabled"]
		w.EventTypes = splitEvents(flags.vals["events"])
		if sec, ok := flags.vals["secret"]; ok && sec != "" {
			w.Secret = sec
		}
		return emitJSON(map[string]any{"data": webhookEnvelope(w)}), true
	case "delete":
		id := flags.vals["webhook-id"]
		if _, ok := st.Webhooks[id]; !ok {
			return emitError("404 not found: webhook " + id), false
		}
		delete(st.Webhooks, id)
		return emitJSON(map[string]any{}), true
	default:
		return emitError("unknown webhooks subcommand: " + args[0]), false
	}
}

func handleMockCertificates(st *mockASCState, args []string) int {
	if len(args) == 0 || args[0] != "list" {
		return emitError("unknown certificates subcommand")
	}
	flags := parseMockFlags(args[1:])
	typeFilter := flags.vals["certificate-type"]
	items := make([]map[string]any, 0, len(st.Certificates))
	for _, cert := range st.Certificates {
		if typeFilter != "" && cert.CertificateType != typeFilter {
			continue
		}
		items = append(items, map[string]any{
			"id": cert.ID,
			"attributes": map[string]any{
				"name":            cert.Name,
				"certificateType": cert.CertificateType,
				"serialNumber":    cert.SerialNumber,
				"expirationDate":  cert.ExpirationDate,
				"displayName":     cert.DisplayName,
			},
		})
	}
	return emitJSON(map[string]any{"data": items})
}

func handleMockProfiles(st *mockASCState, args []string) int {
	if len(args) == 0 || args[0] != "list" {
		return emitError("unknown profiles subcommand")
	}
	flags := parseMockFlags(args[1:])
	typeFilter := flags.vals["profile-type"]
	items := make([]map[string]any, 0, len(st.Profiles))
	for _, p := range st.Profiles {
		if typeFilter != "" && p.ProfileType != typeFilter {
			continue
		}
		items = append(items, map[string]any{
			"id": p.ID,
			"attributes": map[string]any{
				"name":           p.Name,
				"profileType":    p.ProfileType,
				"profileState":   p.ProfileState,
				"uuid":           p.UUID,
				"expirationDate": p.ExpirationDate,
			},
			"relationships": map[string]any{
				"bundleId": map[string]any{
					"data": map[string]string{"id": p.BundleID},
				},
			},
		})
	}
	return emitJSON(map[string]any{"data": items})
}

func handleMockDevices(st *mockASCState, args []string) int {
	if len(args) == 0 || args[0] != "list" {
		return emitError("unknown devices subcommand")
	}
	items := make([]map[string]any, 0, len(st.Devices))
	for _, dev := range st.Devices {
		items = append(items, map[string]any{
			"id": dev.ID,
			"attributes": map[string]any{
				"name":     dev.Name,
				"udid":     dev.UDID,
				"platform": dev.Platform,
				"status":   dev.Status,
				"model":    dev.Model,
			},
		})
	}
	return emitJSON(map[string]any{"data": items})
}
