package ascrunner

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
)

func (c *Client) appendWebAppleIDFlag(args []string) []string {
	if c.cfg.AppleID != "" {
		args = append(args, "--apple-id", c.cfg.AppleID)
	}
	return args
}

func writeFileInDir(dir, name string, data []byte) error {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return fmt.Errorf("open temp root: %w", err)
	}
	defer func() { _ = root.Close() }()
	if err := root.WriteFile(name, data, 0o600); err != nil {
		return fmt.Errorf("write %s: %w", name, err)
	}
	return nil
}

// PortalAppCreateInput defines inputs for creating an App Store Connect app via web session.
type PortalAppCreateInput struct {
	Name          string
	BundleID      string
	SKU           string
	Platform      string
	PrimaryLocale string
	Version       string
	CompanyName   string
}

// PortalApp represents an App Store Connect app returned by web apps create.
type PortalApp struct {
	ID            string
	Name          string
	BundleID      string
	SKU           string
	Platform      string
	PrimaryLocale string
	Version       string
	CompanyName   string
}

type portalAppPayload struct {
	ID            string `json:"id"`
	AppID         string `json:"appId"`
	Name          string `json:"name"`
	BundleID      string `json:"bundleId"`
	SKU           string `json:"sku"`
	Platform      string `json:"platform"`
	PrimaryLocale string `json:"primaryLocale"`
	Version       string `json:"version"`
	CompanyName   string `json:"companyName"`
}

// CreatePortalApp creates an App Store Connect app through Apple's web session API.
func (c *Client) CreatePortalApp(ctx context.Context, in *PortalAppCreateInput) (*PortalApp, error) {
	if err := c.RequireAuthMode(AuthModeWebSession); err != nil {
		return nil, err
	}
	if in == nil {
		return nil, errors.New("portal app create input is required")
	}

	args := []string{
		"web", "apps", "create",
		"--name", in.Name,
		"--bundle-id", in.BundleID,
		"--sku", in.SKU,
		"--platform", in.Platform,
		"--primary-locale", in.PrimaryLocale,
		"--version", in.Version,
		"--auto-rename=false",
		"--output", "json",
	}
	if in.CompanyName != "" {
		args = append(args, "--company-name", in.CompanyName)
	}
	args = c.appendWebAppleIDFlag(args)

	var resp struct {
		portalAppPayload
		App  *portalAppPayload `json:"app"`
		Data *struct {
			ID         string           `json:"id"`
			Attributes portalAppPayload `json:"attributes"`
		} `json:"data"`
	}
	if err := c.RunJSON(ctx, args, &resp); err != nil {
		return nil, err
	}

	app := extractPortalApp(&resp.portalAppPayload, resp.App, resp.Data)
	if app.ID == "" {
		return nil, errors.New("asc web apps create returned empty app ID")
	}
	fillPortalAppDefaults(app, in)
	return app, nil
}

func extractPortalApp(
	root *portalAppPayload,
	nested *portalAppPayload,
	data *struct {
		ID         string           `json:"id"`
		Attributes portalAppPayload `json:"attributes"`
	},
) *PortalApp {
	src := root
	var fallbackID string
	if nested != nil {
		src = nested
	} else if data != nil {
		src = &data.Attributes
		fallbackID = data.ID
	}

	id := firstNonEmpty(src.ID, src.AppID, root.ID, root.AppID, fallbackID)
	return &PortalApp{
		ID:            id,
		Name:          src.Name,
		BundleID:      src.BundleID,
		SKU:           src.SKU,
		Platform:      src.Platform,
		PrimaryLocale: src.PrimaryLocale,
		Version:       src.Version,
		CompanyName:   src.CompanyName,
	}
}

func fillPortalAppDefaults(app *PortalApp, in *PortalAppCreateInput) {
	if app.Name == "" {
		app.Name = in.Name
	}
	if app.BundleID == "" {
		app.BundleID = in.BundleID
	}
	if app.SKU == "" {
		app.SKU = in.SKU
	}
	if app.Platform == "" {
		app.Platform = in.Platform
	}
	if app.PrimaryLocale == "" {
		app.PrimaryLocale = in.PrimaryLocale
	}
	if app.Version == "" {
		app.Version = in.Version
	}
	if app.CompanyName == "" {
		app.CompanyName = in.CompanyName
	}
}

// DeletePortalApp deletes an app through Apple's web session API with safety checks.
func (c *Client) DeletePortalApp(ctx context.Context, appID, expectedBundleID, expectedName string) error {
	if err := c.RequireAuthMode(AuthModeWebSession); err != nil {
		return err
	}

	args := []string{
		"web", "apps", "delete",
		"--app", appID,
	}
	if expectedBundleID != "" {
		args = append(args, "--expected-bundle-id", expectedBundleID)
	}
	if expectedName != "" {
		args = append(args, "--expected-name", expectedName)
	}
	args = append(args, "--confirm", "--output", "json")
	args = c.appendWebAppleIDFlag(args)

	_, err := c.Run(ctx, args)
	return err
}

// AppCompatibility represents App Store Mac and Vision Pro compatibility opt-in settings.
type AppCompatibility struct {
	IOSAppOnMac       *bool `json:"iosAppOnMac,omitempty"`
	IOSAppOnVisionPro *bool `json:"iosAppOnVisionPro,omitempty"`
}

// GetAppCompatibility reads App Store Mac and Vision Pro compatibility opt-in settings.
func (c *Client) GetAppCompatibility(ctx context.Context, appID string) (*AppCompatibility, error) {
	if err := c.RequireAuthMode(AuthModeWebSession); err != nil {
		return nil, err
	}

	args := c.appendWebAppleIDFlag([]string{
		"web", "apps", "compatibility", "view",
		"--app", appID,
		"--output", "json",
	})
	return c.runAppCompatibility(ctx, args)
}

// EditAppCompatibility updates App Store Mac and Vision Pro compatibility opt-in settings.
func (c *Client) EditAppCompatibility(ctx context.Context, appID string, in *AppCompatibility) (*AppCompatibility, error) {
	if err := c.RequireAuthMode(AuthModeWebSession); err != nil {
		return nil, err
	}
	if in == nil {
		return nil, errors.New("app compatibility input is required")
	}

	args := []string{
		"web", "apps", "compatibility", "edit",
		"--app", appID,
	}
	if in.IOSAppOnMac != nil {
		args = append(args, "--ios-app-on-mac="+strconv.FormatBool(*in.IOSAppOnMac))
	}
	if in.IOSAppOnVisionPro != nil {
		args = append(args, "--ios-app-on-vision-pro="+strconv.FormatBool(*in.IOSAppOnVisionPro))
	}
	args = append(args, "--output", "json")
	args = c.appendWebAppleIDFlag(args)

	return c.runAppCompatibility(ctx, args)
}

func (c *Client) runAppCompatibility(ctx context.Context, args []string) (*AppCompatibility, error) {
	var resp struct {
		AppCompatibility
		Compatibility *AppCompatibility `json:"compatibility"`
		Data          *struct {
			Attributes AppCompatibility `json:"attributes"`
		} `json:"data"`
	}
	if err := c.RunJSON(ctx, args, &resp); err != nil {
		return nil, err
	}
	if resp.Compatibility != nil {
		return resp.Compatibility, nil
	}
	if resp.Data != nil {
		out := resp.Data.Attributes
		return &out, nil
	}
	return &resp.AppCompatibility, nil
}

// AppDistribution represents app-level App Store distribution settings.
type AppDistribution struct {
	Method            string
	EducationDiscount string
}

type appDistributionPayload struct {
	DistributionMethod    string `json:"distributionMethod"`
	Method                string `json:"method"`
	EducationDiscountType string `json:"educationDiscountType"`
	EducationDiscount     string `json:"educationDiscount"`
}

// GetAppDistribution reads the app-level App Store distribution method via web session.
func (c *Client) GetAppDistribution(ctx context.Context, appID string) (*AppDistribution, error) {
	if err := c.RequireAuthMode(AuthModeWebSession); err != nil {
		return nil, err
	}

	args := c.appendWebAppleIDFlag([]string{
		"web", "apps", "distribution", "view",
		"--app", appID,
		"--output", "json",
	})
	return c.runAppDistribution(ctx, args)
}

// SetAppDistribution sets the app-level App Store distribution method and education discount.
func (c *Client) SetAppDistribution(ctx context.Context, appID, method, educationDiscount string) (*AppDistribution, error) {
	if err := c.RequireAuthMode(AuthModeWebSession); err != nil {
		return nil, err
	}

	args := []string{
		"web", "apps", "distribution", "set",
		"--app", appID,
		"--method", method,
	}
	if educationDiscount != "" {
		args = append(args, "--education-discount", educationDiscount)
	}
	args = append(args, "--confirm", "--output", "json")
	args = c.appendWebAppleIDFlag(args)

	return c.runAppDistribution(ctx, args)
}

func (c *Client) runAppDistribution(ctx context.Context, args []string) (*AppDistribution, error) {
	var resp struct {
		appDistributionPayload
		Data *struct {
			Attributes appDistributionPayload `json:"attributes"`
		} `json:"data"`
	}
	if err := c.RunJSON(ctx, args, &resp); err != nil {
		return nil, err
	}

	src := resp.appDistributionPayload
	if resp.Data != nil && src.DistributionMethod == "" && src.Method == "" {
		src = resp.Data.Attributes
	}
	return &AppDistribution{
		Method:            normalizeDistributionMethod(firstNonEmpty(src.DistributionMethod, src.Method)),
		EducationDiscount: normalizeEducationDiscount(firstNonEmpty(src.EducationDiscountType, src.EducationDiscount)),
	}, nil
}

func normalizeDistributionMethod(raw string) string {
	switch strings.ToUpper(strings.TrimSpace(raw)) {
	case "APP_STORE", "PUBLIC":
		return "public"
	case "CUSTOM", "PRIVATE":
		return "private"
	case "", "UNKNOWN":
		return ""
	default:
		return strings.ToLower(strings.TrimSpace(raw))
	}
}

func normalizeEducationDiscount(raw string) string {
	switch strings.ToUpper(strings.TrimSpace(raw)) {
	case "DISCOUNTED":
		return "discounted"
	case "NOT_DISCOUNTED", "NOT-DISCOUNTED":
		return "not-discounted"
	case "", "NOT_APPLICABLE", "UNKNOWN":
		return ""
	default:
		return strings.ToLower(strings.TrimSpace(raw))
	}
}

// AppTaxCategory represents an app's App Store tax category and enabled conditions.
type AppTaxCategory struct {
	Configured          bool
	CategoryID          string
	EffectiveCategoryID string
	ConditionIDs        []string
}

type appTaxCategoryPayload struct {
	Configured          bool            `json:"configured"`
	CategoryID          string          `json:"categoryId"`
	ExplicitCategoryID  string          `json:"explicitCategoryId"`
	EffectiveCategoryID string          `json:"effectiveCategoryId"`
	EnabledConditionIDs []string        `json:"enabledConditionIds"`
	Conditions          json.RawMessage `json:"conditions"`
}

// GetAppTaxCategory reads an app's App Store tax category and enabled conditions.
func (c *Client) GetAppTaxCategory(ctx context.Context, appID string) (*AppTaxCategory, error) {
	if err := c.RequireAuthMode(AuthModeWebSession); err != nil {
		return nil, err
	}

	args := c.appendWebAppleIDFlag([]string{
		"web", "apps", "tax-category", "view",
		"--app", appID,
		"--output", "json",
	})
	return c.runAppTaxCategory(ctx, args)
}

// SetAppTaxCategory sets an app's App Store tax category and complete condition set.
func (c *Client) SetAppTaxCategory(ctx context.Context, appID, categoryID string, conditionIDs []string) (*AppTaxCategory, error) {
	if err := c.RequireAuthMode(AuthModeWebSession); err != nil {
		return nil, err
	}

	args := []string{
		"web", "apps", "tax-category", "set",
		"--app", appID,
		"--category", categoryID,
	}
	sorted := slices.Clone(conditionIDs)
	slices.Sort(sorted)
	for _, cond := range sorted {
		args = append(args, "--condition", cond)
	}
	args = append(args, "--confirm", "--output", "json")
	args = c.appendWebAppleIDFlag(args)

	return c.runAppTaxCategory(ctx, args)
}

func (c *Client) runAppTaxCategory(ctx context.Context, args []string) (*AppTaxCategory, error) {
	var resp appTaxCategoryPayload
	if err := c.RunJSON(ctx, args, &resp); err != nil {
		return nil, err
	}

	conds := resp.EnabledConditionIDs
	if len(conds) == 0 && len(resp.Conditions) > 0 {
		conds = parseTaxConditionIDs(resp.Conditions)
	}
	catID := firstNonEmpty(resp.CategoryID, resp.ExplicitCategoryID)
	return &AppTaxCategory{
		Configured:          resp.Configured || catID != "",
		CategoryID:          catID,
		EffectiveCategoryID: resp.EffectiveCategoryID,
		ConditionIDs:        conds,
	}, nil
}

func parseTaxConditionIDs(raw json.RawMessage) []string {
	var strs []string
	if err := json.Unmarshal(raw, &strs); err == nil {
		return strs
	}
	var objs []struct {
		ID string `json:"id"`
	}
	if err := json.Unmarshal(raw, &objs); err != nil {
		return nil
	}
	out := make([]string, 0, len(objs))
	for _, item := range objs {
		if item.ID != "" {
			out = append(out, item.ID)
		}
	}
	return out
}

// AppMedicalDevice represents an app's regulated medical device declaration.
type AppMedicalDevice struct {
	Declared *bool
}

// GetAppMedicalDevice reads the app's regulated medical device declaration.
func (c *Client) GetAppMedicalDevice(ctx context.Context, appID string) (*AppMedicalDevice, error) {
	if err := c.RequireAuthMode(AuthModeWebSession); err != nil {
		return nil, err
	}

	args := c.appendWebAppleIDFlag([]string{
		"web", "apps", "medical-device", "view",
		"--app", appID,
		"--output", "json",
	})
	return c.runAppMedicalDevice(ctx, args)
}

// SetAppMedicalDevice sets the app's regulated medical device declaration.
func (c *Client) SetAppMedicalDevice(ctx context.Context, appID string, declared bool) (*AppMedicalDevice, error) {
	if err := c.RequireAuthMode(AuthModeWebSession); err != nil {
		return nil, err
	}

	args := []string{
		"web", "apps", "medical-device", "set",
		"--app", appID,
		"--declared=" + strconv.FormatBool(declared),
	}
	if declared {
		args = append(args, "--confirm")
	}
	args = append(args, "--output", "json")
	args = c.appendWebAppleIDFlag(args)

	res, err := c.runAppMedicalDevice(ctx, args)
	if err != nil {
		return nil, err
	}
	if res.Declared == nil {
		v := declared
		res.Declared = &v
	}
	return res, nil
}

func (c *Client) runAppMedicalDevice(ctx context.Context, args []string) (*AppMedicalDevice, error) {
	var resp struct {
		Declared    *bool  `json:"declared"`
		Declaration string `json:"declaration"`
	}
	if err := c.RunJSON(ctx, args, &resp); err != nil {
		return nil, err
	}
	if resp.Declared != nil {
		return &AppMedicalDevice{Declared: resp.Declared}, nil
	}
	switch strings.ToLower(strings.TrimSpace(resp.Declaration)) {
	case "yes", "true":
		v := true
		return &AppMedicalDevice{Declared: &v}, nil
	case "no", "false":
		v := false
		return &AppMedicalDevice{Declared: &v}, nil
	default:
		return &AppMedicalDevice{}, nil
	}
}

// AppPrivacyState represents an app's privacy declaration pulled from Apple web endpoints.
type AppPrivacyState struct {
	DeclarationJSON string
	Published       *bool
}

// AppPrivacyResult represents the outcome of applying or publishing an app privacy declaration.
type AppPrivacyResult struct {
	Published *bool
}

type appPrivacyMetaPayload struct {
	Published    *bool `json:"published"`
	PublishState *struct {
		Published *bool `json:"published"`
	} `json:"publishState"`
}

func (p *appPrivacyMetaPayload) resolvedPublished() *bool {
	if p.Published != nil {
		return p.Published
	}
	if p.PublishState != nil {
		return p.PublishState.Published
	}
	return nil
}

// PullAppPrivacy fetches an app's privacy declaration JSON through an ephemeral temp file.
func (c *Client) PullAppPrivacy(ctx context.Context, appID string) (*AppPrivacyState, error) {
	if err := c.RequireAuthMode(AuthModeWebSession); err != nil {
		return nil, err
	}

	tmpDir, err := os.MkdirTemp("", "tf-apple-privacy-*")
	if err != nil {
		return nil, fmt.Errorf("create temp privacy dir: %w", err)
	}
	defer func() { _ = os.RemoveAll(tmpDir) }()

	outPath := filepath.Join(tmpDir, "pulled.json")
	args := c.appendWebAppleIDFlag([]string{
		"web", "privacy", "pull",
		"--app", appID,
		"--out", outPath,
		"--output", "json",
	})

	var meta appPrivacyMetaPayload
	if runErr := c.RunJSON(ctx, args, &meta); runErr != nil {
		return nil, runErr
	}

	data, err := readFileInDir(tmpDir, "pulled.json")
	if err != nil {
		return nil, fmt.Errorf("read pulled privacy declaration: %w", err)
	}

	return &AppPrivacyState{
		DeclarationJSON: string(data),
		Published:       meta.resolvedPublished(),
	}, nil
}

// ApplyAppPrivacy applies an app privacy declaration JSON file via Apple web endpoints.
func (c *Client) ApplyAppPrivacy(ctx context.Context, appID, declarationJSON string, allowDeletes bool) (*AppPrivacyResult, error) {
	if err := c.RequireAuthMode(AuthModeWebSession); err != nil {
		return nil, err
	}

	tmpDir, err := os.MkdirTemp("", "tf-apple-privacy-*")
	if err != nil {
		return nil, fmt.Errorf("create temp privacy dir: %w", err)
	}
	defer func() { _ = os.RemoveAll(tmpDir) }()

	if err := writeFileInDir(tmpDir, "privacy.json", []byte(declarationJSON)); err != nil {
		return nil, fmt.Errorf("stage privacy declaration file: %w", err)
	}

	filePath := filepath.Join(tmpDir, "privacy.json")
	args := []string{
		"web", "privacy", "apply",
		"--app", appID,
		"--file", filePath,
	}
	if allowDeletes {
		args = append(args, "--allow-deletes", "--confirm")
	}
	args = append(args, "--output", "json")
	args = c.appendWebAppleIDFlag(args)

	var meta appPrivacyMetaPayload
	if runErr := c.RunJSON(ctx, args, &meta); runErr != nil {
		return nil, runErr
	}
	return &AppPrivacyResult{Published: meta.resolvedPublished()}, nil
}

// PublishAppPrivacy explicitly publishes an app's privacy declaration.
func (c *Client) PublishAppPrivacy(ctx context.Context, appID string) (*AppPrivacyResult, error) {
	if err := c.RequireAuthMode(AuthModeWebSession); err != nil {
		return nil, err
	}

	args := c.appendWebAppleIDFlag([]string{
		"web", "privacy", "publish",
		"--app", appID,
		"--confirm",
		"--output", "json",
	})

	var meta appPrivacyMetaPayload
	if runErr := c.RunJSON(ctx, args, &meta); runErr != nil {
		return nil, runErr
	}
	pub := meta.resolvedPublished()
	if pub == nil {
		v := true
		pub = &v
	}
	return &AppPrivacyResult{Published: pub}, nil
}

type sandboxUsageItem struct {
	ID         string `json:"id"`
	Attributes struct {
		Entitlement      string `json:"entitlement"`
		Key              string `json:"key"`
		Justification    string `json:"justification"`
		UsageInformation string `json:"usageInformation"`
	} `json:"attributes"`
	Relationships struct {
		AppSandboxEntitlement *struct {
			Data *struct {
				ID string `json:"id"`
			} `json:"data"`
		} `json:"appSandboxEntitlement"`
	} `json:"relationships"`
}

type sandboxIncludedItem struct {
	ID         string `json:"id"`
	Attributes struct {
		Key         string `json:"key"`
		Entitlement string `json:"entitlement"`
		Name        string `json:"name"`
	} `json:"attributes"`
}

// ListAppSandboxEntitlements lists macOS App Sandbox Information rows for an App Store version.
func (c *Client) ListAppSandboxEntitlements(ctx context.Context, versionID string) (map[string]string, error) {
	if err := c.RequireAuthMode(AuthModeWebSession); err != nil {
		return nil, err
	}

	args := c.appendWebAppleIDFlag([]string{
		"web", "review", "sandbox-entitlements", "list",
		"--version-id", versionID,
		"--output", "json",
	})

	var resp struct {
		Data         []sandboxUsageItem    `json:"data"`
		Included     []sandboxIncludedItem `json:"included"`
		Entitlements json.RawMessage       `json:"entitlements"`
	}
	if err := c.RunJSON(ctx, args, &resp); err != nil {
		return nil, err
	}

	if len(resp.Data) > 0 {
		return decodeSandboxUsageItems(resp.Data, resp.Included), nil
	}
	if len(resp.Entitlements) > 0 {
		return decodeSandboxEntitlementsField(resp.Entitlements), nil
	}
	return map[string]string{}, nil
}

func decodeSandboxUsageItems(data []sandboxUsageItem, included []sandboxIncludedItem) map[string]string {
	incKeys := make(map[string]string, len(included))
	for _, inc := range included {
		key := firstNonEmpty(inc.Attributes.Key, inc.Attributes.Entitlement, inc.Attributes.Name, inc.ID)
		if inc.ID != "" && key != "" {
			incKeys[inc.ID] = key
		}
	}

	out := make(map[string]string, len(data))
	for _, item := range data {
		key := resolveSandboxEntitlementKey(&item, incKeys)
		if key == "" {
			continue
		}
		out[key] = firstNonEmpty(item.Attributes.Justification, item.Attributes.UsageInformation)
	}
	return out
}

func resolveSandboxEntitlementKey(item *sandboxUsageItem, incKeys map[string]string) string {
	if k := firstNonEmpty(item.Attributes.Entitlement, item.Attributes.Key); k != "" {
		return k
	}
	if item.Relationships.AppSandboxEntitlement == nil || item.Relationships.AppSandboxEntitlement.Data == nil {
		return ""
	}
	relID := item.Relationships.AppSandboxEntitlement.Data.ID
	if mapped, ok := incKeys[relID]; ok {
		return mapped
	}
	return relID
}

func decodeSandboxEntitlementsField(raw json.RawMessage) map[string]string {
	var asMap map[string]string
	if err := json.Unmarshal(raw, &asMap); err == nil && asMap != nil {
		return asMap
	}
	var asList []struct {
		Entitlement      string `json:"entitlement"`
		Key              string `json:"key"`
		Justification    string `json:"justification"`
		UsageInformation string `json:"usageInformation"`
	}
	if err := json.Unmarshal(raw, &asList); err != nil {
		return map[string]string{}
	}
	out := make(map[string]string, len(asList))
	for _, row := range asList {
		key := firstNonEmpty(row.Entitlement, row.Key)
		if key != "" {
			out[key] = firstNonEmpty(row.Justification, row.UsageInformation)
		}
	}
	return out
}

// ApplyAppSandboxEntitlements creates or updates macOS App Sandbox Information rows from a JSON map.
func (c *Client) ApplyAppSandboxEntitlements(ctx context.Context, versionID string, entitlements map[string]string) error {
	if err := c.RequireAuthMode(AuthModeWebSession); err != nil {
		return err
	}

	payload, err := json.Marshal(entitlements)
	if err != nil {
		return fmt.Errorf("encode sandbox entitlements JSON: %w", err)
	}

	tmpDir, err := os.MkdirTemp("", "tf-apple-sandbox-*")
	if err != nil {
		return fmt.Errorf("create temp sandbox dir: %w", err)
	}
	defer func() { _ = os.RemoveAll(tmpDir) }()

	if writeErr := writeFileInDir(tmpDir, "sandbox-entitlements.json", payload); writeErr != nil {
		return fmt.Errorf("stage sandbox entitlements file: %w", writeErr)
	}

	filePath := filepath.Join(tmpDir, "sandbox-entitlements.json")
	args := c.appendWebAppleIDFlag([]string{
		"web", "review", "sandbox-entitlements", "apply",
		"--version-id", versionID,
		"--file", filePath,
		"--confirm",
		"--output", "json",
	})
	_, err = c.Run(ctx, args)
	return err
}

// DeleteAppSandboxEntitlement removes one macOS App Sandbox Information entitlement row.
func (c *Client) DeleteAppSandboxEntitlement(ctx context.Context, versionID, entitlement string) error {
	if err := c.RequireAuthMode(AuthModeWebSession); err != nil {
		return err
	}

	args := c.appendWebAppleIDFlag([]string{
		"web", "review", "sandbox-entitlements", "delete",
		"--version-id", versionID,
		"--entitlement", entitlement,
		"--confirm",
		"--output", "json",
	})
	_, err := c.Run(ctx, args)
	return err
}
