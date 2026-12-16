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
	NextID                     int                                      `json:"nextId"`
	WebAuthAuthenticated       bool                                     `json:"webAuthAuthenticated"`
	WebAuthFailStderr          string                                   `json:"webAuthFailStderr,omitempty"`
	BundleIDs                  map[string]*mockBundleID                 `json:"bundleIds"`
	Capabilities               map[string]*mockCapability               `json:"capabilities"`
	CIProducts                 []mockCIProduct                          `json:"ciProducts"`
	CIWorkflows                map[string]*mockCIWorkflow               `json:"ciWorkflows"`
	BetaGroups                 map[string]*mockBetaGroup                `json:"betaGroups"`
	BetaAppLocalizations       map[string]*mockBetaAppLocalization      `json:"betaAppLocalizations"`
	Apps                       map[string]*mockApp                      `json:"apps"`
	AppMetadata                map[string]map[string]*mockAppMetadata   `json:"appMetadata"`
	Webhooks                   map[string]*mockWebhook                  `json:"webhooks"`
	Certificates               []mockCertificate                        `json:"certificates"`
	Profiles                   []mockProfile                            `json:"profiles"`
	Devices                    []mockDevice                             `json:"devices"`
	AppGroups                  map[string]*mockAppGroup                 `json:"appGroups"`
	ICloudContainers           map[string]*mockICloudContainer          `json:"icloudContainers"`
	PortalBundleIDs            map[string]*mockPortalBundleID           `json:"portalBundleIds"`
	PortalCapabilities         map[string]map[string]*mockPortalCap     `json:"portalCapabilities"`
	SharedCIEnvVars            map[string]map[string]*mockSharedEnv     `json:"sharedCIEnvVars"`
	PortalCIWorkflows          map[string]json.RawMessage               `json:"portalCIWorkflows"`
	CINextBuildNumbers         map[string]int64                         `json:"ciNextBuildNumbers"`
	CIVersionAliases           map[string]map[string]*mockCIVerAlias    `json:"ciVersionAliases"`
	CloudKitSchemas            map[string]*mockCloudKitSchema           `json:"cloudKitSchemas"`
	MerchantIDs                map[string]*mockMerchantID               `json:"merchantIds"`
	PassTypeIDs                map[string]*mockPassTypeID               `json:"passTypeIds"`
	BetaTesters                map[string]*mockBetaTester               `json:"betaTesters"`
	BetaAppReviewDetails       map[string]*mockBetaAppReviewDetail      `json:"betaAppReviewDetails"`
	BetaLicenseAgreements      map[string]*mockBetaLicenseAgreement     `json:"betaLicenseAgreements"`
	Users                      map[string]*mockUser                     `json:"users"`
	UserInvitations            map[string]*mockUserInvitation           `json:"userInvitations"`
	AgeRatings                 map[string]*mockAgeRating                `json:"ageRatings"`
	AppCategories              map[string]*mockAppCategories            `json:"appCategories"`
	EULAs                      map[string]*mockEULA                     `json:"eulas"`
	AccessibilityDeclarations  map[string]*mockAccessibilityDeclaration `json:"accessibilityDeclarations"`
	AppAvailabilities          map[string]*mockAppAvailability          `json:"appAvailabilities"`
	AppPriceSchedules          map[string]*mockAppPriceSchedule         `json:"appPriceSchedules"`
	SubscriptionGroups         map[string]*mockSubscriptionGroup        `json:"subscriptionGroups"`
	Subscriptions              map[string]*mockSubscription             `json:"subscriptions"`
	SubscriptionGracePeriods   map[string]*mockSubscriptionGracePeriod  `json:"subscriptionGracePeriods"`
	InAppPurchases             map[string]*mockInAppPurchase            `json:"inAppPurchases"`
	PortalApps                 map[string]*mockPortalApp                `json:"portalApps"`
	AppPrivacy                 map[string]*mockAppPrivacy               `json:"appPrivacy"`
	SandboxEntitlements        map[string]map[string]string             `json:"sandboxEntitlements"`
	DeletedSandboxEntitlements []string                                 `json:"deletedSandboxEntitlements,omitempty"`
	PortalAuthKeys             map[string]*mockPortalAuthKey            `json:"portalAuthKeys"`
	ServiceIDs                 map[string]*mockServiceID                `json:"serviceIds"`
	WebsitePushIDs             map[string]*mockWebsitePushID            `json:"websitePushIds"`
	WebAPIKeys                 map[string]*mockWebAPIKey                `json:"webApiKeys"`
	SandboxTesters             map[string]*mockSandboxTester            `json:"sandboxTesters"`
	CloudKitKeys               map[string]map[string]*mockCloudKitKey   `json:"cloudKitKeys"`
	CloudKitTokens             map[string]map[string]*mockCloudKitTok   `json:"cloudKitTokens"`
	CloudKitSubscriptions      map[string]map[string]*mockCloudKitSub   `json:"cloudKitSubscriptions"`
	WorkflowCIEnvVars          map[string]map[string]*mockWorkflowEnv   `json:"workflowCIEnvVars"`
}

type mockAppGroup struct {
	ID         string `json:"id"`
	Identifier string `json:"identifier"`
	Name       string `json:"name"`
}

type mockICloudContainer struct {
	ID         string `json:"id"`
	Identifier string `json:"identifier"`
	Name       string `json:"name"`
}

type mockPortalBundleID struct {
	ID              string   `json:"id"`
	Identifier      string   `json:"identifier"`
	Name            string   `json:"name"`
	AppGroupIDs     []string `json:"appGroupIds"`
	CloudContainers []string `json:"cloudContainerIds"`
}

type mockPortalCap struct {
	CapabilityID     string          `json:"capabilityId"`
	Enabled          bool            `json:"enabled"`
	Associations     json.RawMessage `json:"associations,omitempty"`
	Settings         json.RawMessage `json:"settings,omitempty"`
	ParentBundleID   string          `json:"parentBundleId,omitempty"`
	SyncedViaAppClip bool            `json:"syncedViaAppClip,omitempty"`
}

type mockSharedEnv struct {
	ID          string   `json:"id"`
	Name        string   `json:"name"`
	Value       string   `json:"value"`
	IsSecret    bool     `json:"isSecret"`
	IsLocked    bool     `json:"isLocked"`
	WorkflowIDs []string `json:"workflowIds"`
}

type mockCIVerAlias struct {
	ID        string `json:"id"`
	AliasType string `json:"type"`
	Name      string `json:"name"`
	Build     string `json:"build"`
}

type mockCloudKitSchema struct {
	Development              string `json:"development"`
	Production               string `json:"production"`
	DevUUID                  string `json:"devUuid"`
	ProdUUID                 string `json:"prodUuid"`
	LastImportAllowDeletions bool   `json:"lastImportAllowDeletions"`
	LastDeployFailOnBreaking bool   `json:"lastDeployFailOnBreaking"`
	DeployCount              int    `json:"deployCount"`
	FailValidateStderr       string `json:"failValidateStderr,omitempty"`
	FailDeployError          string `json:"failDeployError,omitempty"`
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
	ID                 string `json:"id"`
	Name               string `json:"name"`
	CertificateType    string `json:"certificateType"`
	SerialNumber       string `json:"serialNumber"`
	ExpirationDate     string `json:"expirationDate"`
	DisplayName        string `json:"displayName"`
	CertificateContent string `json:"certificateContent,omitempty"`
	Activated          *bool  `json:"activated,omitempty"`
	PassTypeID         string `json:"passTypeId,omitempty"`
	MerchantID         string `json:"merchantId,omitempty"`
}

type mockProfile struct {
	ID             string   `json:"id"`
	Name           string   `json:"name"`
	ProfileType    string   `json:"profileType"`
	ProfileState   string   `json:"profileState"`
	UUID           string   `json:"uuid"`
	ExpirationDate string   `json:"expirationDate"`
	BundleID       string   `json:"bundleId"`
	ProfileContent string   `json:"profileContent,omitempty"`
	CertificateIDs []string `json:"certificateIds,omitempty"`
	DeviceIDs      []string `json:"deviceIds,omitempty"`
}

type mockDevice struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	UDID        string `json:"udid"`
	Platform    string `json:"platform"`
	Status      string `json:"status"`
	DeviceClass string `json:"deviceClass,omitempty"`
	Model       string `json:"model"`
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
	if st.AppGroups == nil {
		st.AppGroups = make(map[string]*mockAppGroup)
	}
	if st.ICloudContainers == nil {
		st.ICloudContainers = make(map[string]*mockICloudContainer)
	}
	if st.PortalBundleIDs == nil {
		st.PortalBundleIDs = make(map[string]*mockPortalBundleID)
	}
	if st.PortalCapabilities == nil {
		st.PortalCapabilities = make(map[string]map[string]*mockPortalCap)
	}
	if st.SharedCIEnvVars == nil {
		st.SharedCIEnvVars = make(map[string]map[string]*mockSharedEnv)
	}
	if st.PortalCIWorkflows == nil {
		st.PortalCIWorkflows = make(map[string]json.RawMessage)
	}
	if st.CINextBuildNumbers == nil {
		st.CINextBuildNumbers = make(map[string]int64)
	}
	if st.CIVersionAliases == nil {
		st.CIVersionAliases = make(map[string]map[string]*mockCIVerAlias)
	}
	if st.CloudKitSchemas == nil {
		st.CloudKitSchemas = make(map[string]*mockCloudKitSchema)
	}
	ensureOfficialExtStateMaps(st)
	ensurePortalExtStateMaps(st)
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
	"overwrite":                 true,
	"locked":                    true,
	"allow-deletions":           true,
	"fail-on-breaking":          true,
	"generate-csr":              true,
	"force":                     true,
	"all-apps":                  true,
	"all-none":                  true,
	"all-territories":           true,
	"free":                      true,
	"family-sharable":           true,
	"allow-deletes":             true,
	"value-stdin":               true,
	"badge":                     true,
	"content-available":         true,
	"fires-once":                true,
}

var hybridBoolOrValueFlags = map[string]bool{
	"secret": true,
}

type parsedFlags struct {
	vals  map[string]string
	multi map[string][]string
	bools map[string]bool
	seen  map[string]bool
}

func parseMockFlags(args []string) parsedFlags {
	pf := parsedFlags{
		vals:  make(map[string]string),
		multi: make(map[string][]string),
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
			pf.multi[k] = append(pf.multi[k], v)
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
		if hybridBoolOrValueFlags[trimmed] && (i+1 >= len(args) || strings.HasPrefix(args[i+1], "--")) {
			pf.bools[trimmed] = true
			continue
		}
		if i+1 < len(args) {
			i++
			pf.vals[trimmed] = args[i]
			pf.multi[trimmed] = append(pf.multi[trimmed], args[i])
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
		return handleMockWeb(st, args[1:])
	case "cloudkit":
		return handleMockCloudKit(st, args[1:])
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
		return handleMockCertificates(st, args[1:])
	case "profiles":
		return handleMockProfiles(st, args[1:])
	case "devices":
		return handleMockDevices(st, args[1:])
	case "merchant-ids":
		return handleMockMerchantIDs(st, args[1:])
	case "pass-type-ids":
		return handleMockPassTypeIDs(st, args[1:])
	case "users":
		return handleMockUsers(st, args[1:])
	case "age-rating":
		return handleMockAgeRating(st, args[1:])
	case "categories":
		return handleMockCategories(st, args[1:])
	case "eula":
		return handleMockEULA(st, args[1:])
	case "accessibility":
		return handleMockAccessibility(st, args[1:])
	case "pricing":
		return handleMockPricing(st, args[1:])
	case "subscriptions":
		return handleMockSubscriptions(st, args[1:])
	case "iap":
		return handleMockIAP(st, args[1:])
	default:
		return emitError("unknown mock asc command: " + strings.Join(args, " ")), false
	}
}

func handleMockWeb(st *mockASCState, args []string) (int, bool) {
	if len(args) == 0 {
		return emitError("missing web subcommand"), false
	}
	switch args[0] {
	case "auth":
		return handleMockWebAuth(st, args[1:]), false
	case "app-groups":
		return handleMockWebAppGroups(st, args[1:])
	case "icloud-containers":
		return handleMockWebICloudContainers(st, args[1:])
	case "bundle-ids":
		return handleMockWebBundleIDs(st, args[1:])
	case "xcode-cloud":
		return handleMockWebXcodeCloud(st, args[1:])
	case "apps":
		return handleMockWebApps(st, args[1:])
	case "privacy":
		return handleMockWebPrivacy(st, args[1:])
	case "review":
		return handleMockWebReview(st, args[1:])
	case "push-keys":
		return handleMockWebPushKeys(st, args[1:])
	case "sign-in-keys":
		return handleMockWebSignInKeys(st, args[1:])
	case "service-ids":
		return handleMockWebServiceIDs(st, args[1:])
	case "website-push-ids":
		return handleMockWebWebsitePushIDs(st, args[1:])
	case "api-keys":
		return handleMockWebAPIKeys(st, args[1:])
	case "sandbox":
		return handleMockWebSandbox(st, args[1:])
	default:
		return emitError("unknown web subcommand: " + strings.Join(args, " ")), false
	}
}

func handleMockWebAuth(st *mockASCState, args []string) int {
	if len(args) == 0 {
		return emitError("missing web auth subcommand")
	}
	switch args[0] {
	case "status":
		if st.WebAuthFailStderr != "" {
			return emitError(st.WebAuthFailStderr)
		}
		return emitJSON(map[string]bool{
			"authenticated": st.WebAuthAuthenticated,
			"valid":         st.WebAuthAuthenticated,
		})
	case "export":
		flags := parseMockFlags(args[1:])
		outPath := flags.vals["output-path"]
		if outPath == "" {
			return emitError("missing --output-path for web auth export")
		}
		bundle := `{"cookies":[{"name":"myacinfo","value":"test-cookie","domain":"127.0.0.1","path":"/"}]}`
		if err := os.WriteFile(outPath, []byte(bundle), 0o600); err != nil {
			return emitError(fmt.Sprintf("write web session bundle: %v", err))
		}
		return emitJSON(map[string]any{"exported": true})
	default:
		return emitError("unknown web auth subcommand: " + args[0])
	}
}

func handleMockWebAppGroups(st *mockASCState, args []string) (int, bool) {
	if len(args) == 0 {
		return emitError("missing web app-groups subcommand"), false
	}
	flags := parseMockFlags(args[1:])
	switch args[0] {
	case "list":
		keys := make([]string, 0, len(st.AppGroups))
		for k := range st.AppGroups {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		groups := make([]*mockAppGroup, 0, len(keys))
		for _, k := range keys {
			groups = append(groups, st.AppGroups[k])
		}
		return emitJSON(map[string]any{"groups": groups}), false
	case "create":
		id := st.nextID("ag")
		g := &mockAppGroup{
			ID:         id,
			Identifier: flags.vals["identifier"],
			Name:       flags.vals["name"],
		}
		st.AppGroups[id] = g
		return emitJSON(map[string]any{"group": g}), true
	case "set":
		bid := flags.vals["bundle-id"]
		b, ok := st.PortalBundleIDs[bid]
		if !ok {
			return emitError("404 not found: portal bundle id " + bid), false
		}
		groups := append([]string{}, flags.multi["group"]...)
		b.AppGroupIDs = groups
		return emitJSON(map[string]any{"bundleId": bid, "appGroupIds": groups}), true
	case "delete":
		gid := flags.vals["group-id"]
		if _, ok := st.AppGroups[gid]; !ok {
			return emitError("404 not found: app group " + gid), false
		}
		delete(st.AppGroups, gid)
		return emitJSON(map[string]any{}), true
	default:
		return emitError("unknown web app-groups subcommand: " + args[0]), false
	}
}

func handleMockWebICloudContainers(st *mockASCState, args []string) (int, bool) {
	if len(args) == 0 {
		return emitError("missing web icloud-containers subcommand"), false
	}
	flags := parseMockFlags(args[1:])
	switch args[0] {
	case "list":
		keys := make([]string, 0, len(st.ICloudContainers))
		for k := range st.ICloudContainers {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		containers := make([]*mockICloudContainer, 0, len(keys))
		for _, k := range keys {
			containers = append(containers, st.ICloudContainers[k])
		}
		return emitJSON(map[string]any{"containers": containers}), false
	case "create":
		id := st.nextID("ic")
		c := &mockICloudContainer{
			ID:         id,
			Identifier: flags.vals["identifier"],
			Name:       flags.vals["name"],
		}
		st.ICloudContainers[id] = c
		return emitJSON(map[string]any{"container": c}), true
	default:
		return emitError("unknown web icloud-containers subcommand: " + args[0]), false
	}
}

func handleMockWebBundleIDs(st *mockASCState, args []string) (int, bool) {
	if len(args) == 0 {
		return emitError("missing web bundle-ids subcommand"), false
	}
	if args[0] == "capabilities" {
		return handleMockWebBundleIDCapabilities(st, args[1:])
	}
	flags := parseMockFlags(args[1:])
	switch args[0] {
	case "list":
		keys := make([]string, 0, len(st.PortalBundleIDs))
		for k := range st.PortalBundleIDs {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		items := make([]*mockPortalBundleID, 0, len(keys))
		for _, k := range keys {
			items = append(items, st.PortalBundleIDs[k])
		}
		return emitJSON(map[string]any{"bundleIds": items}), false
	case "view":
		bid := flags.vals["bundle-id"]
		b, ok := st.PortalBundleIDs[bid]
		if !ok {
			return emitError("404 not found: portal bundle id " + bid), false
		}
		return emitJSON(b), false
	default:
		return emitError("unknown web bundle-ids subcommand: " + args[0]), false
	}
}

func handleMockWebBundleIDCapabilities(st *mockASCState, args []string) (int, bool) {
	if len(args) == 0 {
		return emitError("missing web bundle-ids capabilities subcommand"), false
	}
	flags := parseMockFlags(args[1:])
	bid := flags.vals["bundle-id"]
	b, ok := st.PortalBundleIDs[bid]
	if !ok {
		return emitError("404 not found: portal bundle id " + bid), false
	}
	switch args[0] {
	case "list":
		capsMap := st.PortalCapabilities[bid]
		keys := make([]string, 0, len(capsMap))
		for k := range capsMap {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		caps := make([]*mockPortalCap, 0, len(keys))
		for _, k := range keys {
			caps = append(caps, capsMap[k])
		}
		return emitJSON(map[string]any{"capabilities": caps}), false
	case "enable":
		capID := flags.vals["capability"]
		if st.PortalCapabilities[bid] == nil {
			st.PortalCapabilities[bid] = make(map[string]*mockPortalCap)
		}
		entry := &mockPortalCap{
			CapabilityID: capID,
			Enabled:      true,
		}
		if raw := strings.TrimSpace(flags.vals["associations-json"]); raw != "" {
			entry.Associations = json.RawMessage(raw)
			if capID == "ICLOUD" {
				var assoc struct {
					CloudContainers []string `json:"cloudContainers"`
				}
				if err := json.Unmarshal([]byte(raw), &assoc); err == nil {
					b.CloudContainers = assoc.CloudContainers
				}
			}
		}
		if raw := strings.TrimSpace(flags.vals["settings-json"]); raw != "" {
			entry.Settings = json.RawMessage(raw)
		}
		st.PortalCapabilities[bid][capID] = entry
		return emitJSON(map[string]any{"enabled": true}), true
	case "sync-app-clip":
		return handleMockWebBundleIDCapabilitySyncAppClip(st, bid, flags)
	case "disable":
		capID := flags.vals["capability"]
		if st.PortalCapabilities[bid] != nil {
			delete(st.PortalCapabilities[bid], capID)
		}
		if capID == "ICLOUD" {
			b.CloudContainers = nil
		}
		return emitJSON(map[string]any{"disabled": true}), true
	default:
		return emitError("unknown web bundle-ids capabilities subcommand: " + args[0]), false
	}
}

func handleMockWebXcodeCloud(st *mockASCState, args []string) (int, bool) {
	if len(args) == 0 {
		return emitError("missing web xcode-cloud subcommand"), false
	}
	switch args[0] {
	case "env-vars":
		return handleMockWebXCEnvVars(st, args[1:])
	case "workflows":
		return handleMockWebXCWorkflows(st, args[1:])
	case "settings":
		return handleMockWebXCSettings(st, args[1:])
	default:
		return emitError("unknown web xcode-cloud subcommand: " + args[0]), false
	}
}

func handleMockWebXCEnvVars(st *mockASCState, args []string) (int, bool) {
	if len(args) == 0 {
		return emitError("missing web xcode-cloud env-vars subcommand"), false
	}
	if args[0] != "shared" {
		return handleMockWebXCWorkflowEnvVars(st, args)
	}
	if len(args) < 2 {
		return emitError("unknown web xcode-cloud env-vars subcommand: " + strings.Join(args, " ")), false
	}
	flags := parseMockFlags(args[2:])
	productID := flags.vals["product-id"]
	switch args[1] {
	case "list":
		byName := st.SharedCIEnvVars[productID]
		names := make([]string, 0, len(byName))
		for n := range byName {
			names = append(names, n)
		}
		sort.Strings(names)
		out := make([]mockSharedEnv, 0, len(names))
		for _, n := range names {
			item := *byName[n]
			if item.IsSecret {
				// Simulate Apple never returning secret env var values on Read.
				item.Value = ""
			}
			out = append(out, item)
		}
		return emitJSON(map[string]any{"envVars": out}), false
	case "set":
		name := flags.vals["name"]
		if st.SharedCIEnvVars[productID] == nil {
			st.SharedCIEnvVars[productID] = make(map[string]*mockSharedEnv)
		}
		id := st.nextID("env")
		if existing, ok := st.SharedCIEnvVars[productID][name]; ok {
			id = existing.ID
		}
		entry := &mockSharedEnv{
			ID:          id,
			Name:        name,
			Value:       flags.vals["value"],
			IsSecret:    flags.bools["secret"],
			IsLocked:    flags.bools["locked"],
			WorkflowIDs: splitEvents(flags.vals["workflow-ids"]),
		}
		st.SharedCIEnvVars[productID][name] = entry
		respItem := *entry
		if respItem.IsSecret {
			respItem.Value = ""
		}
		return emitJSON(respItem), true
	case "delete":
		name := flags.vals["name"]
		if st.SharedCIEnvVars[productID] == nil || st.SharedCIEnvVars[productID][name] == nil {
			return emitError("404 not found: shared env var " + name), false
		}
		delete(st.SharedCIEnvVars[productID], name)
		return emitJSON(map[string]any{}), true
	default:
		return emitError("unknown web xcode-cloud env-vars shared subcommand: " + args[1]), false
	}
}

func jsonMergePatch(target, patch any) any {
	patchMap, ok := patch.(map[string]any)
	if !ok {
		return patch
	}
	targetMap, ok := target.(map[string]any)
	if !ok || targetMap == nil {
		targetMap = make(map[string]any)
	}
	for k, v := range patchMap {
		if v == nil {
			delete(targetMap, k)
		} else {
			targetMap[k] = jsonMergePatch(targetMap[k], v)
		}
	}
	return targetMap
}

func handleMockWebXCWorkflows(st *mockASCState, args []string) (int, bool) {
	if len(args) == 0 {
		return emitError("missing web xcode-cloud workflows subcommand"), false
	}
	flags := parseMockFlags(args[1:])
	key := flags.vals["product-id"] + "/" + flags.vals["workflow-id"]
	switch args[0] {
	case "describe":
		doc, ok := st.PortalCIWorkflows[key]
		if !ok {
			return emitError("404 not found: portal ci workflow " + key), false
		}
		_, _ = os.Stdout.Write(doc)
		_, _ = os.Stdout.Write([]byte("\n"))
		return 0, false
	case "edit":
		doc, ok := st.PortalCIWorkflows[key]
		if !ok {
			return emitError("404 not found: portal ci workflow " + key), false
		}
		patchRaw, err := os.ReadFile(flags.vals["patch-file"])
		if err != nil {
			return emitError(fmt.Sprintf("read patch-file: %v", err)), false
		}
		var baseObj, patchObj any
		if err := json.Unmarshal(doc, &baseObj); err != nil {
			return emitError(fmt.Sprintf("decode base workflow: %v", err)), false
		}
		if err := json.Unmarshal(patchRaw, &patchObj); err != nil {
			return emitError(fmt.Sprintf("decode patch workflow: %v", err)), false
		}
		merged := jsonMergePatch(baseObj, patchObj)
		encoded, err := json.Marshal(merged)
		if err != nil {
			return emitError(fmt.Sprintf("encode merged workflow: %v", err)), false
		}
		st.PortalCIWorkflows[key] = encoded
		_, _ = os.Stdout.Write(encoded)
		_, _ = os.Stdout.Write([]byte("\n"))
		return 0, true
	default:
		return emitError("unknown web xcode-cloud workflows subcommand: " + args[0]), false
	}
}

func handleMockWebXCSettings(st *mockASCState, args []string) (int, bool) {
	if len(args) < 2 {
		return emitError("missing web xcode-cloud settings subcommand"), false
	}
	switch args[0] {
	case "next-build-number":
		return handleMockWebXCNextBuildNumber(st, args[1:])
	case "version-aliases":
		return handleMockWebXCVersionAliases(st, args[1:])
	default:
		return emitError("unknown web xcode-cloud settings subcommand: " + args[0]), false
	}
}

func handleMockWebXCNextBuildNumber(st *mockASCState, args []string) (int, bool) {
	flags := parseMockFlags(args[1:])
	pid := flags.vals["product-id"]
	switch args[0] {
	case "show":
		val, ok := st.CINextBuildNumbers[pid]
		if !ok {
			return emitError("404 not found: ci product " + pid), false
		}
		return emitJSON(map[string]int64{"nextBuildNumber": val}), false
	case "set":
		n, err := strconv.ParseInt(flags.vals["value"], 10, 64)
		if err != nil {
			return emitError(fmt.Sprintf("invalid next build number: %v", err)), false
		}
		st.CINextBuildNumbers[pid] = n
		return emitJSON(map[string]int64{"nextBuildNumber": n}), true
	default:
		return emitError("unknown next-build-number subcommand: " + args[0]), false
	}
}

func handleMockWebXCVersionAliases(st *mockASCState, args []string) (int, bool) {
	flags := parseMockFlags(args[1:])
	pid := flags.vals["product-id"]
	switch args[0] {
	case "list":
		byID := st.CIVersionAliases[pid]
		ids := make([]string, 0, len(byID))
		for id := range byID {
			ids = append(ids, id)
		}
		sort.Strings(ids)
		aliases := make([]*mockCIVerAlias, 0, len(ids))
		for _, id := range ids {
			aliases = append(aliases, byID[id])
		}
		return emitJSON(map[string]any{"aliases": aliases}), false
	case "create":
		if st.CIVersionAliases[pid] == nil {
			st.CIVersionAliases[pid] = make(map[string]*mockCIVerAlias)
		}
		id := st.nextID("va")
		a := &mockCIVerAlias{
			ID:        id,
			AliasType: flags.vals["type"],
			Name:      flags.vals["name"],
			Build:     flags.vals["build"],
		}
		st.CIVersionAliases[pid][id] = a
		return emitJSON(a), true
	case "update":
		id := flags.vals["id"]
		if st.CIVersionAliases[pid] == nil || st.CIVersionAliases[pid][id] == nil {
			return emitError("404 not found: version alias " + id), false
		}
		a := st.CIVersionAliases[pid][id]
		if name := flags.vals["name"]; name != "" {
			a.Name = name
		}
		if build := flags.vals["build"]; build != "" {
			a.Build = build
		}
		return emitJSON(a), true
	case "delete":
		id := flags.vals["id"]
		if st.CIVersionAliases[pid] == nil || st.CIVersionAliases[pid][id] == nil {
			return emitError("404 not found: version alias " + id), false
		}
		delete(st.CIVersionAliases[pid], id)
		return emitJSON(map[string]any{}), true
	default:
		return emitError("unknown version-aliases subcommand: " + args[0]), false
	}
}

func handleMockCloudKit(st *mockASCState, args []string) (int, bool) {
	if len(args) < 2 {
		return emitError("unknown cloudkit subcommand: " + strings.Join(args, " ")), false
	}
	switch args[0] {
	case "keys":
		return handleMockCloudKitKeys(st, args[1:])
	case "tokens":
		return handleMockCloudKitTokens(st, args[1:])
	case "subscriptions":
		return handleMockCloudKitSubscriptions(st, args[1:])
	case "schema":
		// handled below
	default:
		return emitError("unknown cloudkit subcommand: " + strings.Join(args, " ")), false
	}
	flags := parseMockFlags(args[2:])
	cid := flags.vals["container"]
	switch args[1] {
	case "export":
		sc, ok := st.CloudKitSchemas[cid]
		if !ok {
			return emitError("404 not found: cloudkit container " + cid), false
		}
		content := sc.Development
		if flags.vals["environment"] == "production" {
			content = sc.Production
		}
		if err := os.WriteFile(flags.vals["out"], []byte(content), 0o600); err != nil {
			return emitError(fmt.Sprintf("write exported ckdb: %v", err)), false
		}
		return emitJSON(map[string]any{}), false
	case "validate":
		if sc, ok := st.CloudKitSchemas[cid]; ok && sc.FailValidateStderr != "" {
			return emitError(sc.FailValidateStderr), false
		}
		raw, err := os.ReadFile(flags.vals["file"])
		if err != nil {
			return emitError(fmt.Sprintf("read ckdb file: %v", err)), false
		}
		if strings.TrimSpace(string(raw)) == "" || strings.Contains(string(raw), "INVALID_CKDB") {
			return emitError("cloudkit schema validation failed: invalid ckdb syntax"), false
		}
		return emitJSON(map[string]any{"valid": true}), false
	case "import":
		raw, err := os.ReadFile(flags.vals["file"])
		if err != nil {
			return emitError(fmt.Sprintf("read ckdb file: %v", err)), false
		}
		sc := st.CloudKitSchemas[cid]
		if sc == nil {
			sc = &mockCloudKitSchema{}
			st.CloudKitSchemas[cid] = sc
		}
		sc.Development = string(raw)
		sc.DevUUID = st.nextID("ckdev")
		sc.LastImportAllowDeletions = flags.bools["allow-deletions"]
		return emitJSON(map[string]any{"imported": true}), true
	case "deploy":
		sc, ok := st.CloudKitSchemas[cid]
		if !ok {
			return emitError("404 not found: cloudkit container " + cid), false
		}
		if sc.FailDeployError != "" {
			return emitJSON(map[string]any{"error": sc.FailDeployError}), false
		}
		sc.Production = sc.Development
		sc.ProdUUID = sc.DevUUID
		sc.DeployCount++
		sc.LastDeployFailOnBreaking = flags.bools["fail-on-breaking"]
		return emitJSON(map[string]any{
			"teamId":                flags.vals["team-id"],
			"developmentSchemaUUID": sc.DevUUID,
			"productionSchemaUUID":  sc.ProdUUID,
			"deployed":              true,
			"verified":              true,
		}), true
	default:
		return emitError("unknown cloudkit schema subcommand: " + args[1]), false
	}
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
	case "testers":
		return handleMockBetaTesters(st, args[1:])
	case "review":
		return handleMockBetaAppReviewDetails(st, args[1:])
	case "agreements":
		return handleMockBetaLicenseAgreements(st, args[1:])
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
	if args[0] == "subscription-grace-period" {
		return handleMockAppsSubscriptionGracePeriod(st, args[1:]), false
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
	if args[0] == "relationships" {
		return handleMockAppsInfoRelationships(st, args[1:]), false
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
