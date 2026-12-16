package ascrunner

import (
	"context"
	"encoding/json"
	"fmt"
	"strconv"
	"strings"
)

// BundleID represents an App Store Connect Bundle ID resource.
type BundleID struct {
	ID         string `json:"id"`
	Identifier string `json:"identifier"`
	Name       string `json:"name"`
	Platform   string `json:"platform"`
	SeedID     string `json:"seedId"`
}

type bundleIDResource struct {
	ID         string `json:"id"`
	Attributes struct {
		Identifier string `json:"identifier"`
		Name       string `json:"name"`
		Platform   string `json:"platform"`
		SeedID     string `json:"seedId"`
	} `json:"attributes"`
}

func (r *bundleIDResource) toBundleID() BundleID {
	return BundleID{
		ID:         r.ID,
		Identifier: r.Attributes.Identifier,
		Name:       r.Attributes.Name,
		Platform:   r.Attributes.Platform,
		SeedID:     r.Attributes.SeedID,
	}
}

// ListBundleIDs lists Bundle IDs, optionally filtered by exact identifier prefix.
func (c *Client) ListBundleIDs(ctx context.Context, identifier string) ([]BundleID, error) {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return nil, err
	}
	args := []string{"bundle-ids", "list", "--paginate", "--output", "json"}
	if identifier != "" {
		args = append(args, "--identifier", identifier)
	}
	var resp struct {
		Data []bundleIDResource `json:"data"`
	}
	if err := c.RunJSON(ctx, args, &resp); err != nil {
		return nil, err
	}
	out := make([]BundleID, 0, len(resp.Data))
	for i := range resp.Data {
		out = append(out, resp.Data[i].toBundleID())
	}
	return out, nil
}

// GetBundleID fetches one Bundle ID by opaque App Store Connect resource ID.
func (c *Client) GetBundleID(ctx context.Context, id string) (*BundleID, error) {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return nil, err
	}
	var resp struct {
		Data bundleIDResource `json:"data"`
	}
	if err := c.RunJSON(ctx, []string{"bundle-ids", "view", "--id", id, "--output", "json"}, &resp); err != nil {
		return nil, err
	}
	if resp.Data.ID == "" {
		return nil, fmt.Errorf("%w: bundle id %q", ErrNotFound, id)
	}
	b := resp.Data.toBundleID()
	return &b, nil
}

// FindBundleIDByIdentifier resolves a Bundle ID by exact identifier string.
func (c *Client) FindBundleIDByIdentifier(ctx context.Context, identifier string) (*BundleID, error) {
	items, err := c.ListBundleIDs(ctx, identifier)
	if err != nil {
		return nil, err
	}
	for i := range items {
		if items[i].Identifier == identifier {
			return &items[i], nil
		}
	}
	return nil, fmt.Errorf("%w: bundle identifier %q", ErrNotFound, identifier)
}

// CreateBundleID registers a new Bundle ID.
func (c *Client) CreateBundleID(ctx context.Context, identifier, name, platform string) (*BundleID, error) {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return nil, err
	}
	var resp struct {
		Data bundleIDResource `json:"data"`
	}
	args := []string{
		"bundle-ids", "create",
		"--identifier", identifier,
		"--name", name,
		"--platform", platform,
		"--output", "json",
	}
	if err := c.RunJSON(ctx, args, &resp); err != nil {
		return nil, err
	}
	b := resp.Data.toBundleID()
	return &b, nil
}

// UpdateBundleID renames an existing Bundle ID.
func (c *Client) UpdateBundleID(ctx context.Context, id, name string) (*BundleID, error) {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return nil, err
	}
	var resp struct {
		Data bundleIDResource `json:"data"`
	}
	args := []string{"bundle-ids", "update", "--id", id, "--name", name, "--output", "json"}
	if err := c.RunJSON(ctx, args, &resp); err != nil {
		return nil, err
	}
	b := resp.Data.toBundleID()
	return &b, nil
}

// DeleteBundleID deletes a Bundle ID by resource ID.
func (c *Client) DeleteBundleID(ctx context.Context, id string) error {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return err
	}
	_, err := c.Run(ctx, []string{"bundle-ids", "delete", "--id", id, "--confirm", "--output", "json"})
	return err
}

// BundleIDCapability represents an official App Store Connect capability on a Bundle ID.
type BundleIDCapability struct {
	ID             string          `json:"id"`
	CapabilityType string          `json:"capabilityType"`
	SettingsJSON   json.RawMessage `json:"settings"`
}

type capabilityResource struct {
	ID         string `json:"id"`
	Attributes struct {
		CapabilityType string          `json:"capabilityType"`
		Settings       json.RawMessage `json:"settings"`
	} `json:"attributes"`
}

func (r capabilityResource) toCapability() BundleIDCapability {
	return BundleIDCapability{
		ID:             r.ID,
		CapabilityType: r.Attributes.CapabilityType,
		SettingsJSON:   r.Attributes.Settings,
	}
}

// ListBundleIDCapabilities lists official capabilities enabled on a Bundle ID resource.
func (c *Client) ListBundleIDCapabilities(ctx context.Context, bundleResourceID string) ([]BundleIDCapability, error) {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return nil, err
	}
	var resp struct {
		Data []capabilityResource `json:"data"`
	}
	args := []string{"bundle-ids", "capabilities", "list", "--bundle", bundleResourceID, "--output", "json"}
	if err := c.RunJSON(ctx, args, &resp); err != nil {
		return nil, err
	}
	out := make([]BundleIDCapability, 0, len(resp.Data))
	for _, item := range resp.Data {
		out = append(out, item.toCapability())
	}
	return out, nil
}

// AddBundleIDCapability enables a capability on a Bundle ID resource.
func (c *Client) AddBundleIDCapability(ctx context.Context, bundleResourceID, capabilityType, settingsJSON string) (*BundleIDCapability, error) {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return nil, err
	}
	args := []string{
		"bundle-ids", "capabilities", "add",
		"--bundle", bundleResourceID,
		"--capability", capabilityType,
		"--output", "json",
	}
	if strings.TrimSpace(settingsJSON) != "" {
		args = append(args, "--settings", settingsJSON)
	}
	var resp struct {
		Data capabilityResource `json:"data"`
	}
	if err := c.RunJSON(ctx, args, &resp); err != nil {
		return nil, err
	}
	capRes := resp.Data.toCapability()
	return &capRes, nil
}

// UpdateBundleIDCapability updates settings on an existing Bundle ID capability.
func (c *Client) UpdateBundleIDCapability(ctx context.Context, capabilityID, settingsJSON string) (*BundleIDCapability, error) {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return nil, err
	}
	var resp struct {
		Data capabilityResource `json:"data"`
	}
	args := []string{
		"bundle-ids", "capabilities", "update",
		"--id", capabilityID,
		"--settings", settingsJSON,
		"--output", "json",
	}
	if err := c.RunJSON(ctx, args, &resp); err != nil {
		return nil, err
	}
	capRes := resp.Data.toCapability()
	return &capRes, nil
}

// RemoveBundleIDCapability disables a capability on a Bundle ID.
func (c *Client) RemoveBundleIDCapability(ctx context.Context, capabilityID string) error {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return err
	}
	_, err := c.Run(ctx, []string{"bundle-ids", "capabilities", "remove", "--id", capabilityID, "--confirm", "--output", "json"})
	return err
}

// CIWorkflow represents an Xcode Cloud workflow managed via the official API.
type CIWorkflow struct {
	ID                string          `json:"id"`
	Name              string          `json:"name"`
	Description       string          `json:"description"`
	IsEnabled         bool            `json:"isEnabled"`
	Clean             bool            `json:"clean"`
	ContainerFilePath string          `json:"containerFilePath"`
	RawAttributes     json.RawMessage `json:"rawAttributes"`
}

type ciWorkflowResource struct {
	ID         string          `json:"id"`
	Attributes json.RawMessage `json:"attributes"`
}

func (r ciWorkflowResource) toWorkflow() (CIWorkflow, error) {
	var attrs struct {
		Name              string `json:"name"`
		Description       string `json:"description"`
		IsEnabled         bool   `json:"isEnabled"`
		Clean             bool   `json:"clean"`
		ContainerFilePath string `json:"containerFilePath"`
	}
	if len(r.Attributes) > 0 {
		if err := json.Unmarshal(r.Attributes, &attrs); err != nil {
			return CIWorkflow{}, fmt.Errorf("decode ciWorkflow attributes: %w", err)
		}
	}
	return CIWorkflow{
		ID:                r.ID,
		Name:              attrs.Name,
		Description:       attrs.Description,
		IsEnabled:         attrs.IsEnabled,
		Clean:             attrs.Clean,
		ContainerFilePath: attrs.ContainerFilePath,
		RawAttributes:     r.Attributes,
	}, nil
}

// GetCIWorkflow fetches an Xcode Cloud workflow by ID.
func (c *Client) GetCIWorkflow(ctx context.Context, id string) (*CIWorkflow, error) {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return nil, err
	}
	var resp struct {
		Data ciWorkflowResource `json:"data"`
	}
	if err := c.RunJSON(ctx, []string{"xcode-cloud", "workflows", "view", "--id", id, "--output", "json"}, &resp); err != nil {
		return nil, err
	}
	if resp.Data.ID == "" {
		return nil, fmt.Errorf("%w: ci workflow %q", ErrNotFound, id)
	}
	wf, err := resp.Data.toWorkflow()
	if err != nil {
		return nil, err
	}
	return &wf, nil
}

// CreateCIWorkflow creates an Xcode Cloud workflow from a JSON payload.
func (c *Client) CreateCIWorkflow(ctx context.Context, payloadJSON string) (*CIWorkflow, error) {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return nil, err
	}
	var resp struct {
		Data ciWorkflowResource `json:"data"`
	}
	args := []string{"xcode-cloud", "workflows", "create", "--file", "__PAYLOAD__", "--output", "json"}
	if err := c.RunWithPayloadFile(ctx, args, "__PAYLOAD__", payloadJSON, &resp); err != nil {
		return nil, err
	}
	wf, err := resp.Data.toWorkflow()
	if err != nil {
		return nil, err
	}
	return &wf, nil
}

// UpdateCIWorkflow updates an Xcode Cloud workflow from a JSON payload.
func (c *Client) UpdateCIWorkflow(ctx context.Context, id, payloadJSON string) (*CIWorkflow, error) {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return nil, err
	}
	var resp struct {
		Data ciWorkflowResource `json:"data"`
	}
	args := []string{"xcode-cloud", "workflows", "update", "--id", id, "--file", "__PAYLOAD__", "--output", "json"}
	if err := c.RunWithPayloadFile(ctx, args, "__PAYLOAD__", payloadJSON, &resp); err != nil {
		return nil, err
	}
	wf, err := resp.Data.toWorkflow()
	if err != nil {
		return nil, err
	}
	return &wf, nil
}

// DeleteCIWorkflow deletes an Xcode Cloud workflow by ID.
func (c *Client) DeleteCIWorkflow(ctx context.Context, id string) error {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return err
	}
	_, err := c.Run(ctx, []string{"xcode-cloud", "workflows", "delete", "--id", id, "--confirm", "--output", "json"})
	return err
}

// BetaGroup represents a TestFlight beta group.
type BetaGroup struct {
	ID                     string
	Name                   string
	IsInternalGroup        bool
	HasAccessToAllBuilds   bool
	PublicLinkEnabled      bool
	PublicLinkLimitEnabled bool
	PublicLinkLimit        int64
	FeedbackEnabled        bool
	PublicLink             string
}

// BetaGroupInput defines mutable attributes for creating or updating a TestFlight group.
type BetaGroupInput struct {
	AppID                  string
	Name                   string
	IsInternalGroup        bool
	HasAccessToAllBuilds   bool
	PublicLinkEnabled      bool
	PublicLinkLimitEnabled bool
	PublicLinkLimit        int64
	FeedbackEnabled        bool
}

type betaGroupResource struct {
	ID         string `json:"id"`
	Attributes struct {
		Name                   string `json:"name"`
		IsInternalGroup        bool   `json:"isInternalGroup"`
		HasAccessToAllBuilds   bool   `json:"hasAccessToAllBuilds"`
		PublicLinkEnabled      bool   `json:"publicLinkEnabled"`
		PublicLinkLimitEnabled bool   `json:"publicLinkLimitEnabled"`
		PublicLinkLimit        int64  `json:"publicLinkLimit"`
		FeedbackEnabled        bool   `json:"feedbackEnabled"`
		PublicLink             string `json:"publicLink"`
	} `json:"attributes"`
}

func (r betaGroupResource) toBetaGroup() BetaGroup {
	return BetaGroup{
		ID:                     r.ID,
		Name:                   r.Attributes.Name,
		IsInternalGroup:        r.Attributes.IsInternalGroup,
		HasAccessToAllBuilds:   r.Attributes.HasAccessToAllBuilds,
		PublicLinkEnabled:      r.Attributes.PublicLinkEnabled,
		PublicLinkLimitEnabled: r.Attributes.PublicLinkLimitEnabled,
		PublicLinkLimit:        r.Attributes.PublicLinkLimit,
		FeedbackEnabled:        r.Attributes.FeedbackEnabled,
		PublicLink:             r.Attributes.PublicLink,
	}
}

// GetBetaGroup fetches one TestFlight group by ID.
func (c *Client) GetBetaGroup(ctx context.Context, id string) (*BetaGroup, error) {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return nil, err
	}
	var resp struct {
		Data betaGroupResource `json:"data"`
	}
	if err := c.RunJSON(ctx, []string{"testflight", "groups", "view", "--id", id, "--output", "json"}, &resp); err != nil {
		return nil, err
	}
	if resp.Data.ID == "" {
		return nil, fmt.Errorf("%w: beta group %q", ErrNotFound, id)
	}
	g := resp.Data.toBetaGroup()
	return &g, nil
}

// CreateBetaGroup creates a TestFlight beta group.
func (c *Client) CreateBetaGroup(ctx context.Context, in BetaGroupInput) (*BetaGroup, error) {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return nil, err
	}
	args := []string{
		"testflight", "groups", "create",
		"--app", in.AppID,
		"--name", in.Name,
		"--output", "json",
	}
	if in.IsInternalGroup {
		args = append(args, "--internal")
	}
	if in.HasAccessToAllBuilds {
		args = append(args, "--access-all-builds")
	}
	if in.PublicLinkEnabled {
		args = append(args, "--public-link-enabled")
	}
	if in.PublicLinkLimitEnabled {
		args = append(args, "--public-link-limit-enabled")
	}
	if in.PublicLinkLimit > 0 {
		args = append(args, "--public-link-limit", strconv.FormatInt(in.PublicLinkLimit, 10))
	}
	if in.FeedbackEnabled {
		args = append(args, "--feedback-enabled")
	}
	var resp struct {
		Data betaGroupResource `json:"data"`
	}
	if err := c.RunJSON(ctx, args, &resp); err != nil {
		return nil, err
	}
	g := resp.Data.toBetaGroup()
	return &g, nil
}

// UpdateBetaGroup edits mutable TestFlight group attributes.
func (c *Client) UpdateBetaGroup(ctx context.Context, id string, in BetaGroupInput) (*BetaGroup, error) {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return nil, err
	}
	args := []string{
		"testflight", "groups", "edit",
		"--id", id,
		"--name", in.Name,
		"--public-link-enabled=" + strconv.FormatBool(in.PublicLinkEnabled),
		"--public-link-limit-enabled=" + strconv.FormatBool(in.PublicLinkLimitEnabled),
		"--feedback-enabled=" + strconv.FormatBool(in.FeedbackEnabled),
		"--output", "json",
	}
	if in.PublicLinkLimit > 0 {
		args = append(args, "--public-link-limit", strconv.FormatInt(in.PublicLinkLimit, 10))
	}
	var resp struct {
		Data betaGroupResource `json:"data"`
	}
	if err := c.RunJSON(ctx, args, &resp); err != nil {
		return nil, err
	}
	g := resp.Data.toBetaGroup()
	return &g, nil
}

// DeleteBetaGroup deletes a TestFlight beta group by ID.
func (c *Client) DeleteBetaGroup(ctx context.Context, id string) error {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return err
	}
	_, err := c.Run(ctx, []string{"testflight", "groups", "delete", "--id", id, "--confirm", "--output", "json"})
	return err
}

// BetaAppLocalization represents TestFlight app localization metadata.
type BetaAppLocalization struct {
	ID               string
	Locale           string
	Description      string
	FeedbackEmail    string
	MarketingURL     string
	PrivacyPolicyURL string
}

type betaAppLocalizationResource struct {
	ID         string `json:"id"`
	Attributes struct {
		Locale           string `json:"locale"`
		Description      string `json:"description"`
		FeedbackEmail    string `json:"feedbackEmail"`
		MarketingURL     string `json:"marketingUrl"`
		PrivacyPolicyURL string `json:"privacyPolicyUrl"`
	} `json:"attributes"`
}

func (r *betaAppLocalizationResource) toLocalization() BetaAppLocalization {
	return BetaAppLocalization{
		ID:               r.ID,
		Locale:           r.Attributes.Locale,
		Description:      r.Attributes.Description,
		FeedbackEmail:    r.Attributes.FeedbackEmail,
		MarketingURL:     r.Attributes.MarketingURL,
		PrivacyPolicyURL: r.Attributes.PrivacyPolicyURL,
	}
}

// GetBetaAppLocalization fetches one TestFlight app localization by ID.
func (c *Client) GetBetaAppLocalization(ctx context.Context, id string) (*BetaAppLocalization, error) {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return nil, err
	}
	var resp struct {
		Data betaAppLocalizationResource `json:"data"`
	}
	if err := c.RunJSON(ctx, []string{"testflight", "app-localizations", "view", "--id", id, "--output", "json"}, &resp); err != nil {
		return nil, err
	}
	if resp.Data.ID == "" {
		return nil, fmt.Errorf("%w: beta app localization %q", ErrNotFound, id)
	}
	loc := resp.Data.toLocalization()
	return &loc, nil
}

// CreateBetaAppLocalization creates a TestFlight app localization.
func (c *Client) CreateBetaAppLocalization(ctx context.Context, appID string, in *BetaAppLocalization) (*BetaAppLocalization, error) {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return nil, err
	}
	args := appendLocalizationFlags(
		[]string{"testflight", "app-localizations", "create", "--app", appID, "--locale", in.Locale, "--output", "json"},
		in,
	)
	var resp struct {
		Data betaAppLocalizationResource `json:"data"`
	}
	if err := c.RunJSON(ctx, args, &resp); err != nil {
		return nil, err
	}
	loc := resp.Data.toLocalization()
	return &loc, nil
}

// UpdateBetaAppLocalization updates an existing TestFlight app localization.
func (c *Client) UpdateBetaAppLocalization(ctx context.Context, id string, in *BetaAppLocalization) (*BetaAppLocalization, error) {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return nil, err
	}
	args := appendLocalizationFlags(
		[]string{"testflight", "app-localizations", "update", "--id", id, "--output", "json"},
		in,
	)
	var resp struct {
		Data betaAppLocalizationResource `json:"data"`
	}
	if err := c.RunJSON(ctx, args, &resp); err != nil {
		return nil, err
	}
	loc := resp.Data.toLocalization()
	return &loc, nil
}

// DeleteBetaAppLocalization deletes a TestFlight app localization.
func (c *Client) DeleteBetaAppLocalization(ctx context.Context, id string) error {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return err
	}
	_, err := c.Run(ctx, []string{"testflight", "app-localizations", "delete", "--id", id, "--confirm", "--output", "json"})
	return err
}

func appendLocalizationFlags(args []string, in *BetaAppLocalization) []string {
	if in.Description != "" {
		args = append(args, "--description", in.Description)
	}
	if in.FeedbackEmail != "" {
		args = append(args, "--feedback-email", in.FeedbackEmail)
	}
	if in.MarketingURL != "" {
		args = append(args, "--marketing-url", in.MarketingURL)
	}
	if in.PrivacyPolicyURL != "" {
		args = append(args, "--privacy-policy-url", in.PrivacyPolicyURL)
	}
	return args
}
