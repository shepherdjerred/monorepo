package provider_test

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strings"
)

type mockPortalApp struct {
	ID                    string   `json:"id"`
	Name                  string   `json:"name"`
	BundleID              string   `json:"bundleId"`
	SKU                   string   `json:"sku"`
	Platform              string   `json:"platform"`
	PrimaryLocale         string   `json:"primaryLocale"`
	Version               string   `json:"version"`
	CompanyName           string   `json:"companyName,omitempty"`
	AutoRenameFalse       bool     `json:"autoRenameFalse"`
	IOSAppOnMac           *bool    `json:"iosAppOnMac,omitempty"`
	IOSAppOnVisionPro     *bool    `json:"iosAppOnVisionPro,omitempty"`
	DistributionMethod    string   `json:"distributionMethod,omitempty"`
	EducationDiscount     string   `json:"educationDiscount,omitempty"`
	TaxCategory           string   `json:"taxCategory,omitempty"`
	TaxConditions         []string `json:"taxConditions,omitempty"`
	MedicalDeviceDeclared *bool    `json:"medicalDeviceDeclared,omitempty"`
}

type mockAppPrivacy struct {
	AppID            string `json:"appId"`
	DeclarationJSON  string `json:"declarationJson"`
	Published        bool   `json:"published"`
	LastAllowDeletes bool   `json:"lastAllowDeletes"`
	PublishCount     int    `json:"publishCount"`
}

type mockPortalAuthKey struct {
	ID          string `json:"id"`
	Kind        string `json:"kind"`
	Name        string `json:"name"`
	BundleID    string `json:"bundleId,omitempty"`
	CanDownload bool   `json:"canDownload"`
}

type mockServiceID struct {
	ID         string   `json:"id"`
	Identifier string   `json:"identifier"`
	Name       string   `json:"name"`
	Domains    []string `json:"domains,omitempty"`
	ReturnURLs []string `json:"returnUrls,omitempty"`
}

type mockWebsitePushID struct {
	ID         string `json:"id"`
	Identifier string `json:"identifier"`
	Name       string `json:"name"`
}

type mockWebAPIKey struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Role    string `json:"role"`
	Active  bool   `json:"active"`
	Revoked bool   `json:"revoked"`
}

type mockSandboxTester struct {
	ID        string `json:"id"`
	FirstName string `json:"firstName"`
	LastName  string `json:"lastName"`
	Email     string `json:"email"`
	Password  string `json:"password"`
	Territory string `json:"territory"`
}

type mockCloudKitKey struct {
	KeyID            string `json:"keyId"`
	Name             string `json:"name"`
	PublicKeyPEM     string `json:"publicKey,omitempty"`
	CreatedAt        string `json:"createdAt"`
	GeneratedPrivate bool   `json:"generatedPrivate"`
}

type mockCloudKitTok struct {
	TokenID        string   `json:"tokenId"`
	Name           string   `json:"name"`
	AllowedOrigins []string `json:"allowedOrigins,omitempty"`
	CallbackURL    string   `json:"callbackUrl,omitempty"`
	Token          string   `json:"token,omitempty"`
	CreatedAt      string   `json:"createdAt"`
}

type mockCloudKitSub struct {
	ID               string   `json:"id"`
	RecordType       string   `json:"recordType"`
	FiresOn          []string `json:"firesOn"`
	Filters          []string `json:"filters,omitempty"`
	AlertBody        string   `json:"alertBody,omitempty"`
	Sound            string   `json:"sound,omitempty"`
	Badge            bool     `json:"badge"`
	ContentAvailable bool     `json:"contentAvailable"`
	FiresOnce        bool     `json:"firesOnce"`
	KeyID            string   `json:"keyId"`
}

type mockWorkflowEnv struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	Value    string `json:"value"`
	IsSecret bool   `json:"isSecret"`
}

func ensurePortalExtStateMaps(st *mockASCState) {
	if st.PortalApps == nil {
		st.PortalApps = make(map[string]*mockPortalApp)
	}
	if st.AppPrivacy == nil {
		st.AppPrivacy = make(map[string]*mockAppPrivacy)
	}
	if st.SandboxEntitlements == nil {
		st.SandboxEntitlements = make(map[string]map[string]string)
	}
	if st.PortalAuthKeys == nil {
		st.PortalAuthKeys = make(map[string]*mockPortalAuthKey)
	}
	if st.ServiceIDs == nil {
		st.ServiceIDs = make(map[string]*mockServiceID)
	}
	if st.WebsitePushIDs == nil {
		st.WebsitePushIDs = make(map[string]*mockWebsitePushID)
	}
	if st.WebAPIKeys == nil {
		st.WebAPIKeys = make(map[string]*mockWebAPIKey)
	}
	if st.SandboxTesters == nil {
		st.SandboxTesters = make(map[string]*mockSandboxTester)
	}
	if st.CloudKitKeys == nil {
		st.CloudKitKeys = make(map[string]map[string]*mockCloudKitKey)
	}
	if st.CloudKitTokens == nil {
		st.CloudKitTokens = make(map[string]map[string]*mockCloudKitTok)
	}
	if st.CloudKitSubscriptions == nil {
		st.CloudKitSubscriptions = make(map[string]map[string]*mockCloudKitSub)
	}
	if st.WorkflowCIEnvVars == nil {
		st.WorkflowCIEnvVars = make(map[string]map[string]*mockWorkflowEnv)
	}
}

func emitExitError(code int, msg string) int {
	_, _ = fmt.Fprintln(os.Stderr, msg)
	return code
}

func handleMockWebBundleIDCapabilitySyncAppClip(st *mockASCState, bid string, flags parsedFlags) (int, bool) {
	capID := flags.vals["capability"]
	parentID := flags.vals["parent-bundle-id"]
	if parentID == "" {
		return emitError("missing --parent-bundle-id for sync-app-clip"), false
	}
	if st.PortalCapabilities[bid] == nil {
		st.PortalCapabilities[bid] = make(map[string]*mockPortalCap)
	}
	entry := &mockPortalCap{
		CapabilityID:     capID,
		Enabled:          true,
		ParentBundleID:   parentID,
		SyncedViaAppClip: true,
	}
	if raw := strings.TrimSpace(flags.vals["settings-json"]); raw != "" {
		entry.Settings = json.RawMessage(raw)
	}
	st.PortalCapabilities[bid][capID] = entry
	return emitJSON(map[string]any{
		"synced":         true,
		"parentBundleId": parentID,
	}), true
}

func handleMockWebXCWorkflowEnvVars(st *mockASCState, args []string) (int, bool) {
	if len(args) == 0 {
		return emitError("missing web xcode-cloud env-vars subcommand"), false
	}
	flags := parseMockFlags(args[1:])
	productID := flags.vals["product-id"]
	workflowID := flags.vals["workflow-id"]
	if productID == "" || workflowID == "" {
		return emitError("missing --product-id or --workflow-id for workflow env-vars"), false
	}
	scope := productID + "/" + workflowID

	switch args[0] {
	case "list":
		byName := st.WorkflowCIEnvVars[scope]
		names := make([]string, 0, len(byName))
		for n := range byName {
			names = append(names, n)
		}
		sort.Strings(names)
		out := make([]map[string]any, 0, len(names))
		for _, n := range names {
			item := byName[n]
			val := item.Value
			if item.IsSecret {
				val = "(redacted)"
			}
			out = append(out, map[string]any{
				"id":         item.ID,
				"name":       item.Name,
				"value":      val,
				"isSecret":   item.IsSecret,
				"isRedacted": item.IsSecret,
			})
		}
		return emitJSON(map[string]any{"variables": out}), false
	case "set":
		if !flags.bools["value-stdin"] {
			return emitError("expected --value-stdin for workflow env-vars set"), false
		}
		rawVal, err := io.ReadAll(os.Stdin)
		if err != nil {
			return emitError(fmt.Sprintf("read workflow env var stdin: %v", err)), false
		}
		name := flags.vals["name"]
		if st.WorkflowCIEnvVars[scope] == nil {
			st.WorkflowCIEnvVars[scope] = make(map[string]*mockWorkflowEnv)
		}
		id := st.nextID("wfenv")
		if existing, ok := st.WorkflowCIEnvVars[scope][name]; ok {
			id = existing.ID
		}
		entry := &mockWorkflowEnv{
			ID:       id,
			Name:     name,
			Value:    string(rawVal),
			IsSecret: flags.bools["secret"],
		}
		st.WorkflowCIEnvVars[scope][name] = entry
		respVal := entry.Value
		if entry.IsSecret {
			respVal = "(redacted)"
		}
		return emitJSON(map[string]any{
			"variable": map[string]any{
				"id":         entry.ID,
				"name":       entry.Name,
				"value":      respVal,
				"isSecret":   entry.IsSecret,
				"isRedacted": entry.IsSecret,
			},
		}), true
	case "delete":
		name := flags.vals["name"]
		if st.WorkflowCIEnvVars[scope] == nil || st.WorkflowCIEnvVars[scope][name] == nil {
			return emitError("404 not found: workflow env var " + name), false
		}
		delete(st.WorkflowCIEnvVars[scope], name)
		return emitJSON(map[string]any{}), true
	default:
		return emitError("unknown web xcode-cloud env-vars subcommand: " + args[0]), false
	}
}

func handleMockWebApps(st *mockASCState, args []string) (int, bool) {
	if len(args) == 0 {
		return emitError("missing web apps subcommand"), false
	}
	switch args[0] {
	case "create":
		return handleMockWebAppsCreate(st, parseMockFlags(args[1:]))
	case "delete":
		return handleMockWebAppsDelete(st, parseMockFlags(args[1:]))
	case "compatibility":
		return handleMockWebAppsCompatibility(st, args[1:])
	case "distribution":
		return handleMockWebAppsDistribution(st, args[1:])
	case "tax-category":
		return handleMockWebAppsTaxCategory(st, args[1:])
	case "medical-device":
		return handleMockWebAppsMedicalDevice(st, args[1:])
	default:
		return emitError("unknown web apps subcommand: " + args[0]), false
	}
}

func handleMockWebAppsCreate(st *mockASCState, flags parsedFlags) (int, bool) {
	id := st.nextID("papp")
	app := &mockPortalApp{
		ID:                    id,
		Name:                  flags.vals["name"],
		BundleID:              flags.vals["bundle-id"],
		SKU:                   flags.vals["sku"],
		Platform:              flags.vals["platform"],
		PrimaryLocale:         flags.vals["primary-locale"],
		Version:               flags.vals["version"],
		CompanyName:           flags.vals["company-name"],
		AutoRenameFalse:       flags.seen["auto-rename"] && !flags.bools["auto-rename"],
		IOSAppOnMac:           boolPtr(false),
		IOSAppOnVisionPro:     boolPtr(false),
		DistributionMethod:    "APP_STORE",
		EducationDiscount:     "NOT_DISCOUNTED",
		MedicalDeviceDeclared: boolPtr(false),
	}
	st.PortalApps[id] = app
	return emitJSON(map[string]any{
		"app": map[string]any{
			"id":            app.ID,
			"name":          app.Name,
			"bundleId":      app.BundleID,
			"sku":           app.SKU,
			"platform":      app.Platform,
			"primaryLocale": app.PrimaryLocale,
			"version":       app.Version,
			"companyName":   app.CompanyName,
		},
	}), true
}

func handleMockWebAppsDelete(st *mockASCState, flags parsedFlags) (int, bool) {
	if !flags.bools["confirm"] {
		return emitError("web apps delete requires --confirm"), false
	}
	appID := flags.vals["app"]
	app, ok := st.PortalApps[appID]
	if !ok {
		return emitError("404 not found: portal app " + appID), false
	}
	if exp := flags.vals["expected-bundle-id"]; exp != "" && exp != app.BundleID {
		return emitError("expected bundle id mismatch"), false
	}
	if exp := flags.vals["expected-name"]; exp != "" && exp != app.Name {
		return emitError("expected name mismatch"), false
	}
	delete(st.PortalApps, appID)
	return emitJSON(map[string]any{"deleted": true}), true
}

func handleMockWebAppsCompatibility(st *mockASCState, args []string) (int, bool) {
	if len(args) == 0 {
		return emitError("missing web apps compatibility subcommand"), false
	}
	flags := parseMockFlags(args[1:])
	appID := flags.vals["app"]
	app, ok := st.PortalApps[appID]
	if !ok {
		return emitError("404 not found: portal app " + appID), false
	}
	switch args[0] {
	case "view":
		return emitJSON(map[string]any{
			"iosAppOnMac":       app.IOSAppOnMac,
			"iosAppOnVisionPro": app.IOSAppOnVisionPro,
		}), false
	case "edit":
		if flags.seen["ios-app-on-mac"] {
			app.IOSAppOnMac = boolPtr(flags.bools["ios-app-on-mac"])
		}
		if flags.seen["ios-app-on-vision-pro"] {
			app.IOSAppOnVisionPro = boolPtr(flags.bools["ios-app-on-vision-pro"])
		}
		return emitJSON(map[string]any{
			"iosAppOnMac":       app.IOSAppOnMac,
			"iosAppOnVisionPro": app.IOSAppOnVisionPro,
		}), true
	default:
		return emitError("unknown web apps compatibility subcommand: " + args[0]), false
	}
}

func handleMockWebAppsDistribution(st *mockASCState, args []string) (int, bool) {
	if len(args) == 0 {
		return emitError("missing web apps distribution subcommand"), false
	}
	flags := parseMockFlags(args[1:])
	appID := flags.vals["app"]
	app, ok := st.PortalApps[appID]
	if !ok {
		return emitError("404 not found: portal app " + appID), false
	}
	switch args[0] {
	case "view":
		return emitJSON(map[string]any{
			"distributionMethod":    app.DistributionMethod,
			"educationDiscountType": app.EducationDiscount,
		}), false
	case "set":
		if !flags.bools["confirm"] {
			return emitError("web apps distribution set requires --confirm"), false
		}
		switch flags.vals["method"] {
		case "public":
			app.DistributionMethod = "APP_STORE"
		case "private":
			app.DistributionMethod = "CUSTOM"
			app.EducationDiscount = ""
		default:
			app.DistributionMethod = strings.ToUpper(flags.vals["method"])
		}
		if edu := flags.vals["education-discount"]; edu != "" {
			switch edu {
			case "discounted":
				app.EducationDiscount = "DISCOUNTED"
			case "not-discounted":
				app.EducationDiscount = "NOT_DISCOUNTED"
			default:
				app.EducationDiscount = strings.ToUpper(edu)
			}
		}
		return emitJSON(map[string]any{
			"distributionMethod":    app.DistributionMethod,
			"educationDiscountType": app.EducationDiscount,
		}), true
	default:
		return emitError("unknown web apps distribution subcommand: " + args[0]), false
	}
}

func handleMockWebAppsTaxCategory(st *mockASCState, args []string) (int, bool) {
	if len(args) == 0 {
		return emitError("missing web apps tax-category subcommand"), false
	}
	flags := parseMockFlags(args[1:])
	appID := flags.vals["app"]
	app, ok := st.PortalApps[appID]
	if !ok {
		return emitError("404 not found: portal app " + appID), false
	}
	switch args[0] {
	case "view":
		return emitJSON(map[string]any{
			"configured":          app.TaxCategory != "",
			"categoryId":          app.TaxCategory,
			"effectiveCategoryId": app.TaxCategory,
			"enabledConditionIds": app.TaxConditions,
		}), false
	case "set":
		if !flags.bools["confirm"] {
			return emitError("web apps tax-category set requires --confirm"), false
		}
		app.TaxCategory = flags.vals["category"]
		app.TaxConditions = append([]string(nil), flags.multi["condition"]...)
		return emitJSON(map[string]any{
			"configured":          true,
			"categoryId":          app.TaxCategory,
			"effectiveCategoryId": app.TaxCategory,
			"enabledConditionIds": app.TaxConditions,
		}), true
	default:
		return emitError("unknown web apps tax-category subcommand: " + args[0]), false
	}
}

func handleMockWebAppsMedicalDevice(st *mockASCState, args []string) (int, bool) {
	if len(args) == 0 {
		return emitError("missing web apps medical-device subcommand"), false
	}
	flags := parseMockFlags(args[1:])
	appID := flags.vals["app"]
	app, ok := st.PortalApps[appID]
	if !ok {
		return emitError("404 not found: portal app " + appID), false
	}
	switch args[0] {
	case "view":
		return emitJSON(map[string]any{
			"declared": app.MedicalDeviceDeclared,
		}), false
	case "set":
		declared := flags.bools["declared"]
		if declared && !flags.bools["confirm"] {
			return emitError("web apps medical-device set --declared=true requires --confirm"), false
		}
		app.MedicalDeviceDeclared = boolPtr(declared)
		return emitJSON(map[string]any{
			"declared": app.MedicalDeviceDeclared,
		}), true
	default:
		return emitError("unknown web apps medical-device subcommand: " + args[0]), false
	}
}

func handleMockWebPrivacy(st *mockASCState, args []string) (int, bool) {
	if len(args) == 0 {
		return emitError("missing web privacy subcommand"), false
	}
	flags := parseMockFlags(args[1:])
	appID := flags.vals["app"]
	switch args[0] {
	case "pull":
		entry, ok := st.AppPrivacy[appID]
		if !ok {
			return emitError("404 not found: app privacy " + appID), false
		}
		outPath := flags.vals["out"]
		if outPath == "" {
			return emitError("missing --out for web privacy pull"), false
		}
		if err := os.WriteFile(outPath, []byte(entry.DeclarationJSON), 0o600); err != nil {
			return emitError(fmt.Sprintf("write pulled privacy json: %v", err)), false
		}
		return emitJSON(map[string]any{
			"published": entry.Published,
		}), false
	case "apply":
		filePath := flags.vals["file"]
		raw, err := os.ReadFile(filePath)
		if err != nil {
			return emitError(fmt.Sprintf("read privacy file: %v", err)), false
		}
		entry := st.AppPrivacy[appID]
		if entry == nil {
			entry = &mockAppPrivacy{AppID: appID}
			st.AppPrivacy[appID] = entry
		}
		entry.DeclarationJSON = string(raw)
		entry.LastAllowDeletes = flags.bools["allow-deletes"]
		return emitJSON(map[string]any{
			"published": entry.Published,
		}), true
	case "publish":
		if !flags.bools["confirm"] {
			return emitError("web privacy publish requires --confirm"), false
		}
		entry, ok := st.AppPrivacy[appID]
		if !ok {
			return emitError("404 not found: app privacy " + appID), false
		}
		entry.Published = true
		entry.PublishCount++
		return emitJSON(map[string]any{
			"published": true,
		}), true
	default:
		return emitError("unknown web privacy subcommand: " + args[0]), false
	}
}

func handleMockWebReview(st *mockASCState, args []string) (int, bool) {
	if len(args) < 2 || args[0] != "sandbox-entitlements" {
		return emitError("unknown web review subcommand: " + strings.Join(args, " ")), false
	}
	flags := parseMockFlags(args[2:])
	versionID := flags.vals["version-id"]
	switch args[1] {
	case "list":
		items := st.SandboxEntitlements[versionID]
		if items == nil {
			items = map[string]string{}
		}
		return emitJSON(map[string]any{"entitlements": items}), false
	case "apply":
		if !flags.bools["confirm"] {
			return emitError("sandbox-entitlements apply requires --confirm"), false
		}
		raw, err := os.ReadFile(flags.vals["file"])
		if err != nil {
			return emitError(fmt.Sprintf("read sandbox entitlements file: %v", err)), false
		}
		var incoming map[string]string
		if err := json.Unmarshal(raw, &incoming); err != nil {
			return emitError(fmt.Sprintf("decode sandbox entitlements json: %v", err)), false
		}
		if st.SandboxEntitlements[versionID] == nil {
			st.SandboxEntitlements[versionID] = make(map[string]string)
		}
		// Upsert incoming keys without deleting absent keys so callers must explicitly delete stale entries.
		for k, v := range incoming {
			st.SandboxEntitlements[versionID][k] = v
		}
		return emitJSON(map[string]any{"applied": len(incoming)}), true
	case "delete":
		if !flags.bools["confirm"] {
			return emitError("sandbox-entitlements delete requires --confirm"), false
		}
		key := flags.vals["entitlement"]
		if st.SandboxEntitlements[versionID] == nil {
			return emitError("404 not found: sandbox entitlement " + key), false
		}
		if _, ok := st.SandboxEntitlements[versionID][key]; !ok {
			return emitError("404 not found: sandbox entitlement " + key), false
		}
		delete(st.SandboxEntitlements[versionID], key)
		st.DeletedSandboxEntitlements = append(st.DeletedSandboxEntitlements, versionID+"/"+key)
		return emitJSON(map[string]any{"deleted": true}), true
	default:
		return emitError("unknown sandbox-entitlements subcommand: " + args[1]), false
	}
}

func writeMockP8Key(outputDir, keyID, label string) error {
	if outputDir == "" {
		return fmt.Errorf("missing --output-dir for %s", label)
	}
	pem := fmt.Sprintf("-----BEGIN PRIVATE KEY-----\nMOCK-%s-%s\n-----END PRIVATE KEY-----\n", label, keyID)
	return os.WriteFile(filepath.Join(outputDir, "AuthKey_"+keyID+".p8"), []byte(pem), 0o600)
}

func handleMockWebPushKeys(st *mockASCState, args []string) (int, bool) {
	if len(args) == 0 {
		return emitError("missing web push-keys subcommand"), false
	}
	flags := parseMockFlags(args[1:])
	switch args[0] {
	case "create":
		id := st.nextID("pkey")
		if err := writeMockP8Key(flags.vals["output-dir"], id, "APNS"); err != nil {
			return emitError(err.Error()), false
		}
		key := &mockPortalAuthKey{
			ID:          id,
			Kind:        "push",
			Name:        flags.vals["name"],
			CanDownload: false,
		}
		st.PortalAuthKeys[id] = key
		return emitJSON(map[string]any{"key": key}), true
	case "revoke":
		keyID := flags.vals["key-id"]
		if _, ok := st.PortalAuthKeys[keyID]; !ok {
			return emitError("404 not found: push key " + keyID), false
		}
		delete(st.PortalAuthKeys, keyID)
		return emitJSON(map[string]any{"revoked": true}), true
	default:
		return emitError("unknown web push-keys subcommand: " + args[0]), false
	}
}

func handleMockWebSignInKeys(st *mockASCState, args []string) (int, bool) {
	if len(args) == 0 {
		return emitError("missing web sign-in-keys subcommand"), false
	}
	flags := parseMockFlags(args[1:])
	switch args[0] {
	case "create":
		id := st.nextID("skey")
		if err := writeMockP8Key(flags.vals["output-dir"], id, "SIWA"); err != nil {
			return emitError(err.Error()), false
		}
		key := &mockPortalAuthKey{
			ID:          id,
			Kind:        "sign_in",
			Name:        flags.vals["name"],
			BundleID:    flags.vals["bundle-id"],
			CanDownload: false,
		}
		st.PortalAuthKeys[id] = key
		return emitJSON(map[string]any{"key": key}), true
	case "view":
		keyID := flags.vals["key-id"]
		key, ok := st.PortalAuthKeys[keyID]
		if !ok {
			return emitError("404 not found: portal auth key " + keyID), false
		}
		return emitJSON(map[string]any{"key": key}), false
	case "revoke":
		keyID := flags.vals["key-id"]
		if _, ok := st.PortalAuthKeys[keyID]; !ok {
			return emitError("404 not found: sign-in key " + keyID), false
		}
		delete(st.PortalAuthKeys, keyID)
		return emitJSON(map[string]any{"revoked": true}), true
	default:
		return emitError("unknown web sign-in-keys subcommand: " + args[0]), false
	}
}

func handleMockWebServiceIDs(st *mockASCState, args []string) (int, bool) {
	if len(args) == 0 {
		return emitError("missing web service-ids subcommand"), false
	}
	if args[0] == "domains" {
		return handleMockWebServiceIDDomains(st, args[1:])
	}
	flags := parseMockFlags(args[1:])
	switch args[0] {
	case "create":
		id := st.nextID("svcid")
		svc := &mockServiceID{
			ID:         id,
			Identifier: flags.vals["identifier"],
			Name:       flags.vals["name"],
		}
		st.ServiceIDs[id] = svc
		return emitJSON(map[string]any{"service": svc}), true
	case "view":
		id := flags.vals["service-id"]
		svc, ok := st.ServiceIDs[id]
		if !ok {
			return emitError("404 not found: service id " + id), false
		}
		return emitJSON(map[string]any{"service": svc}), false
	case "rename":
		id := flags.vals["service-id"]
		svc, ok := st.ServiceIDs[id]
		if !ok {
			return emitError("404 not found: service id " + id), false
		}
		svc.Name = flags.vals["name"]
		return emitJSON(map[string]any{"service": svc}), true
	case "delete":
		id := flags.vals["service-id"]
		if _, ok := st.ServiceIDs[id]; !ok {
			return emitError("404 not found: service id " + id), false
		}
		delete(st.ServiceIDs, id)
		return emitJSON(map[string]any{"deleted": true}), true
	default:
		return emitError("unknown web service-ids subcommand: " + args[0]), false
	}
}

func handleMockWebServiceIDDomains(st *mockASCState, args []string) (int, bool) {
	if len(args) == 0 || args[0] != "set" {
		return emitError("unknown web service-ids domains subcommand: " + strings.Join(args, " ")), false
	}
	flags := parseMockFlags(args[1:])
	id := flags.vals["service-id"]
	svc, ok := st.ServiceIDs[id]
	if !ok {
		return emitError("404 not found: service id " + id), false
	}
	svc.Domains = splitEvents(flags.vals["domain"])
	svc.ReturnURLs = splitEvents(flags.vals["return-url"])
	return emitJSON(map[string]any{"service": svc}), true
}

func handleMockWebWebsitePushIDs(st *mockASCState, args []string) (int, bool) {
	if len(args) == 0 {
		return emitError("missing web website-push-ids subcommand"), false
	}
	flags := parseMockFlags(args[1:])
	switch args[0] {
	case "create":
		id := st.nextID("wpid")
		item := &mockWebsitePushID{
			ID:         id,
			Identifier: flags.vals["identifier"],
			Name:       flags.vals["name"],
		}
		st.WebsitePushIDs[id] = item
		return emitJSON(item), true
	case "view":
		id := flags.vals["website-push-id"]
		item, ok := st.WebsitePushIDs[id]
		if !ok {
			return emitError("404 not found: website push id " + id), false
		}
		return emitJSON(item), false
	case "delete":
		id := flags.vals["website-push-id"]
		if _, ok := st.WebsitePushIDs[id]; !ok {
			return emitError("404 not found: website push id " + id), false
		}
		delete(st.WebsitePushIDs, id)
		return emitJSON(map[string]any{"deleted": true}), true
	default:
		return emitError("unknown web website-push-ids subcommand: " + args[0]), false
	}
}

func handleMockWebAPIKeys(st *mockASCState, args []string) (int, bool) {
	if len(args) == 0 {
		return emitError("missing web api-keys subcommand"), false
	}
	flags := parseMockFlags(args[1:])
	switch args[0] {
	case "create":
		id := st.nextID("wkey")
		if err := writeMockP8Key(flags.vals["output-dir"], id, "ASCAPI"); err != nil {
			return emitError(err.Error()), false
		}
		role := flags.vals["role"]
		if role == "" {
			role = "ADMIN"
		}
		key := &mockWebAPIKey{
			ID:     id,
			Name:   flags.vals["name"],
			Role:   role,
			Active: true,
		}
		st.WebAPIKeys[id] = key
		return emitJSON(map[string]any{"key": key}), true
	case "view":
		keyID := flags.vals["key-id"]
		key, ok := st.WebAPIKeys[keyID]
		if !ok {
			return emitError("404 not found: web api key " + keyID), false
		}
		return emitJSON(map[string]any{"key": key}), false
	case "revoke":
		if flags.vals["type"] != "team" || !flags.bools["confirm"] {
			return emitError("web api-keys revoke requires --type team --confirm"), false
		}
		keyID := flags.vals["key-id"]
		if _, ok := st.WebAPIKeys[keyID]; !ok {
			return emitError("404 not found: web api key " + keyID), false
		}
		delete(st.WebAPIKeys, keyID)
		return emitJSON(map[string]any{"revoked": true}), true
	default:
		return emitError("unknown web api-keys subcommand: " + args[0]), false
	}
}

func handleMockWebSandbox(st *mockASCState, args []string) (int, bool) {
	if len(args) == 0 {
		return emitError("missing web sandbox subcommand"), false
	}
	flags := parseMockFlags(args[1:])
	switch args[0] {
	case "create":
		id := st.nextID("sbx")
		tester := &mockSandboxTester{
			ID:        id,
			FirstName: flags.vals["first-name"],
			LastName:  flags.vals["last-name"],
			Email:     flags.vals["email"],
			Password:  flags.vals["password"],
			Territory: flags.vals["territory"],
		}
		st.SandboxTesters[id] = tester
		return emitJSON(map[string]any{"tester": tester}), true
	case "delete":
		if !flags.bools["confirm"] {
			return emitError("web sandbox delete requires --confirm"), false
		}
		id := flags.vals["id"]
		if _, ok := st.SandboxTesters[id]; !ok {
			return emitError("404 not found: sandbox tester " + id), false
		}
		delete(st.SandboxTesters, id)
		return emitJSON(map[string]any{"deleted": true}), true
	default:
		return emitError("unknown web sandbox subcommand: " + args[0]), false
	}
}

func handleMockCloudKitKeys(st *mockASCState, args []string) (int, bool) {
	if len(args) == 0 {
		return emitError("missing cloudkit keys subcommand"), false
	}
	flags := parseMockFlags(args[1:])
	scope := flags.vals["container"] + "/" + flags.vals["environment"]
	switch args[0] {
	case "list":
		byID := st.CloudKitKeys[scope]
		ids := make([]string, 0, len(byID))
		for id := range byID {
			ids = append(ids, id)
		}
		sort.Strings(ids)
		keys := make([]*mockCloudKitKey, 0, len(ids))
		for _, id := range ids {
			keys = append(keys, byID[id])
		}
		return emitJSON(map[string]any{"keys": keys}), false
	case "create":
		if flags.vals["environment"] == "production" && !flags.bools["confirm"] {
			return emitError("cloudkit keys create in production requires --confirm"), false
		}
		id := st.nextID("ckkey")
		var pubPEM string
		generated := false
		if pubPath := flags.vals["public-key"]; pubPath != "" {
			raw, err := os.ReadFile(pubPath)
			if err != nil {
				return emitError(fmt.Sprintf("read cloudkit public key: %v", err)), false
			}
			pubPEM = string(raw)
		} else if outPath := flags.vals["out"]; outPath != "" {
			generated = true
			privPEM := "-----BEGIN EC PRIVATE KEY-----\nMOCK-CK-KEY-" + id + "\n-----END EC PRIVATE KEY-----\n"
			if err := os.WriteFile(outPath, []byte(privPEM), 0o600); err != nil {
				return emitError(fmt.Sprintf("write generated cloudkit key: %v", err)), false
			}
			pubPEM = "-----BEGIN PUBLIC KEY-----\nMOCK-CK-PUB-" + id + "\n-----END PUBLIC KEY-----\n"
		}
		if st.CloudKitKeys[scope] == nil {
			st.CloudKitKeys[scope] = make(map[string]*mockCloudKitKey)
		}
		entry := &mockCloudKitKey{
			KeyID:            id,
			Name:             flags.vals["name"],
			PublicKeyPEM:     pubPEM,
			CreatedAt:        "2026-01-01T00:00:00Z",
			GeneratedPrivate: generated,
		}
		st.CloudKitKeys[scope][id] = entry
		return emitJSON(entry), true
	case "revoke":
		if !flags.bools["confirm"] {
			return emitError("cloudkit keys revoke requires --confirm"), false
		}
		keyID := flags.vals["key-id"]
		if st.CloudKitKeys[scope] == nil || st.CloudKitKeys[scope][keyID] == nil {
			return emitError("404 not found: cloudkit key " + keyID), false
		}
		delete(st.CloudKitKeys[scope], keyID)
		return emitJSON(map[string]any{"revoked": true}), true
	default:
		return emitError("unknown cloudkit keys subcommand: " + args[0]), false
	}
}

func handleMockCloudKitTokens(st *mockASCState, args []string) (int, bool) {
	if len(args) == 0 {
		return emitError("missing cloudkit tokens subcommand"), false
	}
	flags := parseMockFlags(args[1:])
	scope := flags.vals["container"] + "/" + flags.vals["environment"]
	switch args[0] {
	case "list":
		byID := st.CloudKitTokens[scope]
		ids := make([]string, 0, len(byID))
		for id := range byID {
			ids = append(ids, id)
		}
		sort.Strings(ids)
		tokens := make([]mockCloudKitTok, 0, len(ids))
		for _, id := range ids {
			item := *byID[id]
			// Apple never returns the one-time token secret on list.
			item.Token = ""
			tokens = append(tokens, item)
		}
		return emitJSON(map[string]any{"tokens": tokens}), false
	case "create":
		if flags.vals["environment"] == "production" && !flags.bools["confirm"] {
			return emitError("cloudkit tokens create in production requires --confirm"), false
		}
		id := st.nextID("cktok")
		if st.CloudKitTokens[scope] == nil {
			st.CloudKitTokens[scope] = make(map[string]*mockCloudKitTok)
		}
		entry := &mockCloudKitTok{
			TokenID:        id,
			Name:           flags.vals["name"],
			AllowedOrigins: append([]string(nil), flags.multi["allowed-origin"]...),
			CallbackURL:    flags.vals["callback-url"],
			Token:          "ck-js-secret-" + id,
			CreatedAt:      "2026-01-01T00:00:00Z",
		}
		st.CloudKitTokens[scope][id] = entry
		return emitJSON(entry), true
	case "revoke":
		if !flags.bools["confirm"] {
			return emitError("cloudkit tokens revoke requires --confirm"), false
		}
		tokenID := flags.vals["token-id"]
		if st.CloudKitTokens[scope] == nil || st.CloudKitTokens[scope][tokenID] == nil {
			return emitError("404 not found: cloudkit token " + tokenID), false
		}
		delete(st.CloudKitTokens[scope], tokenID)
		return emitJSON(map[string]any{"revoked": true}), true
	default:
		return emitError("unknown cloudkit tokens subcommand: " + args[0]), false
	}
}

func verifyCloudKitS2SKey(flags parsedFlags) error {
	if flags.vals["key-id"] == "" {
		return errors.New("missing --key-id for cloudkit subscription")
	}
	keyPath := flags.vals["private-key"]
	if keyPath == "" {
		return errors.New("missing --private-key for cloudkit subscription")
	}
	raw, err := os.ReadFile(keyPath)
	if err != nil {
		return fmt.Errorf("read cloudkit s2s private key: %w", err)
	}
	if strings.TrimSpace(string(raw)) == "" {
		return errors.New("empty cloudkit s2s private key")
	}
	return nil
}

func cloudKitSubEnvelope(s *mockCloudKitSub) map[string]any {
	return map[string]any{
		"subscription": map[string]any{
			"subscriptionID": s.ID,
			"recordType":     s.RecordType,
			"firesOn":        s.FiresOn,
			"firesOnce":      s.FiresOnce,
			"notificationInfo": map[string]any{
				"alertBody":                  s.AlertBody,
				"soundName":                  s.Sound,
				"shouldBadge":                s.Badge,
				"shouldSendContentAvailable": s.ContentAvailable,
			},
		},
	}
}

func handleMockCloudKitSubscriptions(st *mockASCState, args []string) (int, bool) {
	if len(args) == 0 {
		return emitError("missing cloudkit subscriptions subcommand"), false
	}
	flags := parseMockFlags(args[1:])
	if err := verifyCloudKitS2SKey(flags); err != nil {
		return emitError(err.Error()), false
	}
	scope := flags.vals["container"] + "/" + flags.vals["environment"]
	switch args[0] {
	case "create":
		if flags.vals["environment"] == "production" && !flags.bools["confirm"] {
			return emitError("cloudkit subscriptions create in production requires --confirm"), false
		}
		subID := flags.vals["id"]
		if subID == "" {
			subID = st.nextID("cksub")
		}
		if st.CloudKitSubscriptions[scope] == nil {
			st.CloudKitSubscriptions[scope] = make(map[string]*mockCloudKitSub)
		}
		entry := &mockCloudKitSub{
			ID:               subID,
			RecordType:       flags.vals["type"],
			FiresOn:          splitEvents(flags.vals["fires-on"]),
			Filters:          append([]string(nil), flags.multi["filter"]...),
			AlertBody:        flags.vals["alert-body"],
			Sound:            flags.vals["sound"],
			Badge:            flags.bools["badge"],
			ContentAvailable: flags.bools["content-available"],
			FiresOnce:        flags.bools["fires-once"],
			KeyID:            flags.vals["key-id"],
		}
		st.CloudKitSubscriptions[scope][subID] = entry
		return emitJSON(cloudKitSubEnvelope(entry)), true
	case "view":
		subID := flags.vals["id"]
		if st.CloudKitSubscriptions[scope] == nil || st.CloudKitSubscriptions[scope][subID] == nil {
			return emitExitError(4, "cloudkit subscription missing: "+subID), false
		}
		return emitJSON(cloudKitSubEnvelope(st.CloudKitSubscriptions[scope][subID])), false
	case "delete":
		if !flags.bools["confirm"] {
			return emitError("cloudkit subscriptions delete requires --confirm"), false
		}
		subID := flags.vals["id"]
		if st.CloudKitSubscriptions[scope] == nil || st.CloudKitSubscriptions[scope][subID] == nil {
			return emitExitError(4, "cloudkit subscription missing: "+subID), false
		}
		delete(st.CloudKitSubscriptions[scope], subID)
		return emitJSON(map[string]any{"deleted": true}), true
	default:
		return emitError("unknown cloudkit subscriptions subcommand: " + args[0]), false
	}
}
