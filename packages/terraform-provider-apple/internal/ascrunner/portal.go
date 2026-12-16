package ascrunner

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
)

func (c *Client) appendWebCommonFlags(args []string) []string {
	if c.cfg.AppleID != "" {
		args = append(args, "--apple-id", c.cfg.AppleID)
	}
	if c.cfg.TeamID != "" {
		args = append(args, "--developer-team", c.cfg.TeamID)
	}
	return args
}

// AppGroup represents an Apple Developer Portal App Group.
type AppGroup struct {
	ID         string `json:"id"`
	Identifier string `json:"identifier"`
	Name       string `json:"name"`
}

// ListAppGroups lists App Groups via Developer Portal web session.
func (c *Client) ListAppGroups(ctx context.Context) ([]AppGroup, error) {
	if err := c.RequireAuthMode(AuthModeWebSession); err != nil {
		return nil, err
	}
	args := c.appendWebCommonFlags([]string{"web", "app-groups", "list", "--paginate", "--output", "json"})
	var resp struct {
		Groups []AppGroup `json:"groups"`
		Data   []struct {
			ID         string `json:"id"`
			Attributes struct {
				Identifier string `json:"identifier"`
				Name       string `json:"name"`
			} `json:"attributes"`
		} `json:"data"`
	}
	if err := c.RunJSON(ctx, args, &resp); err != nil {
		return nil, err
	}
	if len(resp.Groups) > 0 {
		return resp.Groups, nil
	}
	out := make([]AppGroup, 0, len(resp.Data))
	for _, item := range resp.Data {
		out = append(out, AppGroup{
			ID:         item.ID,
			Identifier: item.Attributes.Identifier,
			Name:       item.Attributes.Name,
		})
	}
	return out, nil
}

// FindAppGroupByIdentifier looks up an App Group by group.* identifier.
func (c *Client) FindAppGroupByIdentifier(ctx context.Context, identifier string) (*AppGroup, error) {
	groups, err := c.ListAppGroups(ctx)
	if err != nil {
		return nil, err
	}
	for i := range groups {
		if groups[i].Identifier == identifier {
			return &groups[i], nil
		}
	}
	return nil, fmt.Errorf("%w: app group %q", ErrNotFound, identifier)
}

// CreateAppGroup registers an App Group via Developer Portal.
func (c *Client) CreateAppGroup(ctx context.Context, identifier, name string) (*AppGroup, error) {
	if err := c.RequireAuthMode(AuthModeWebSession); err != nil {
		return nil, err
	}
	args := c.appendWebCommonFlags([]string{
		"web", "app-groups", "create",
		"--identifier", identifier,
		"--name", name,
		"--confirm",
		"--output", "json",
	})
	var resp struct {
		ID         string    `json:"id"`
		Identifier string    `json:"identifier"`
		Name       string    `json:"name"`
		Group      *AppGroup `json:"group"`
	}
	if err := c.RunJSON(ctx, args, &resp); err != nil {
		return nil, err
	}
	if resp.Group != nil {
		return resp.Group, nil
	}
	return &AppGroup{ID: resp.ID, Identifier: resp.Identifier, Name: resp.Name}, nil
}

// DeleteAppGroup deletes an App Group by opaque Developer Portal resource ID.
func (c *Client) DeleteAppGroup(ctx context.Context, groupResourceID string) error {
	if err := c.RequireAuthMode(AuthModeWebSession); err != nil {
		return err
	}
	args := c.appendWebCommonFlags([]string{
		"web", "app-groups", "delete",
		"--group-id", groupResourceID,
		"--confirm",
		"--output", "json",
	})
	_, err := c.Run(ctx, args)
	return err
}

// PortalBundleID represents a Developer Portal Bundle ID with capability associations.
type PortalBundleID struct {
	ID              string   `json:"id"`
	Identifier      string   `json:"identifier"`
	Name            string   `json:"name"`
	AppGroupIDs     []string `json:"appGroupIds"`
	CloudContainers []string `json:"cloudContainerIds"`
}

// FindPortalBundleID resolves a Developer Portal Bundle ID by bundle identifier.
func (c *Client) FindPortalBundleID(ctx context.Context, identifier string) (*PortalBundleID, error) {
	if err := c.RequireAuthMode(AuthModeWebSession); err != nil {
		return nil, err
	}
	args := c.appendWebCommonFlags([]string{"web", "bundle-ids", "list", "--output", "json"})
	var resp struct {
		BundleIDs []PortalBundleID `json:"bundleIds"`
		Data      []struct {
			ID         string `json:"id"`
			Attributes struct {
				Identifier string `json:"identifier"`
				Name       string `json:"name"`
			} `json:"attributes"`
		} `json:"data"`
	}
	if err := c.RunJSON(ctx, args, &resp); err != nil {
		return nil, err
	}
	for i := range resp.BundleIDs {
		if resp.BundleIDs[i].Identifier == identifier {
			return &resp.BundleIDs[i], nil
		}
	}
	for _, item := range resp.Data {
		if item.Attributes.Identifier == identifier {
			return &PortalBundleID{
				ID:         item.ID,
				Identifier: item.Attributes.Identifier,
				Name:       item.Attributes.Name,
			}, nil
		}
	}
	return nil, fmt.Errorf("%w: portal bundle id %q", ErrNotFound, identifier)
}

// GetPortalBundleID fetches one Developer Portal Bundle ID including its capability associations.
func (c *Client) GetPortalBundleID(ctx context.Context, bundleResourceID string) (*PortalBundleID, error) {
	if err := c.RequireAuthMode(AuthModeWebSession); err != nil {
		return nil, err
	}
	args := c.appendWebCommonFlags([]string{
		"web", "bundle-ids", "view",
		"--bundle-id", bundleResourceID,
		"--output", "json",
	})
	var resp PortalBundleID
	if err := c.RunJSON(ctx, args, &resp); err != nil {
		return nil, err
	}
	if resp.ID == "" {
		return nil, fmt.Errorf("%w: portal bundle id %q", ErrNotFound, bundleResourceID)
	}
	return &resp, nil
}

// SetBundleIDAppGroups reconciles the exact set of App Group resource IDs assigned to a Bundle ID.
func (c *Client) SetBundleIDAppGroups(ctx context.Context, bundleResourceID string, groupResourceIDs []string) error {
	if err := c.RequireAuthMode(AuthModeWebSession); err != nil {
		return err
	}
	args := []string{
		"web", "app-groups", "set",
		"--bundle-id", bundleResourceID,
		"--confirm",
		"--output", "json",
	}
	for _, gid := range groupResourceIDs {
		args = append(args, "--group", gid)
	}
	args = c.appendWebCommonFlags(args)
	_, err := c.Run(ctx, args)
	return err
}

// ICloudContainer represents an Apple Developer Portal iCloud container.
type ICloudContainer struct {
	ID         string `json:"id"`
	Identifier string `json:"identifier"`
	Name       string `json:"name"`
}

// ListICloudContainers lists visible iCloud containers for the team.
func (c *Client) ListICloudContainers(ctx context.Context) ([]ICloudContainer, error) {
	if err := c.RequireAuthMode(AuthModeWebSession); err != nil {
		return nil, err
	}
	args := c.appendWebCommonFlags([]string{"web", "icloud-containers", "list", "--output", "json"})
	var resp struct {
		Containers []ICloudContainer `json:"containers"`
		Data       []struct {
			ID         string `json:"id"`
			Attributes struct {
				Identifier string `json:"identifier"`
				Name       string `json:"name"`
			} `json:"attributes"`
		} `json:"data"`
	}
	if err := c.RunJSON(ctx, args, &resp); err != nil {
		return nil, err
	}
	if len(resp.Containers) > 0 {
		return resp.Containers, nil
	}
	out := make([]ICloudContainer, 0, len(resp.Data))
	for _, item := range resp.Data {
		out = append(out, ICloudContainer{
			ID:         item.ID,
			Identifier: item.Attributes.Identifier,
			Name:       item.Attributes.Name,
		})
	}
	return out, nil
}

// FindICloudContainerByIdentifier resolves an iCloud container by iCloud.* identifier.
func (c *Client) FindICloudContainerByIdentifier(ctx context.Context, identifier string) (*ICloudContainer, error) {
	items, err := c.ListICloudContainers(ctx)
	if err != nil {
		return nil, err
	}
	for i := range items {
		if items[i].Identifier == identifier {
			return &items[i], nil
		}
	}
	return nil, fmt.Errorf("%w: icloud container %q", ErrNotFound, identifier)
}

// CreateICloudContainer permanently registers a new iCloud container.
func (c *Client) CreateICloudContainer(ctx context.Context, identifier, name string) (*ICloudContainer, error) {
	if err := c.RequireAuthMode(AuthModeWebSession); err != nil {
		return nil, err
	}
	args := c.appendWebCommonFlags([]string{
		"web", "icloud-containers", "create",
		"--identifier", identifier,
		"--name", name,
		"--confirm",
		"--output", "json",
	})
	var resp struct {
		ID         string           `json:"id"`
		Identifier string           `json:"identifier"`
		Name       string           `json:"name"`
		Container  *ICloudContainer `json:"container"`
	}
	if err := c.RunJSON(ctx, args, &resp); err != nil {
		return nil, err
	}
	if resp.Container != nil {
		return resp.Container, nil
	}
	return &ICloudContainer{ID: resp.ID, Identifier: resp.Identifier, Name: resp.Name}, nil
}

// PortalCapability represents a Developer Portal capability on a Bundle ID.
type PortalCapability struct {
	CapabilityID     string          `json:"capabilityId"`
	Enabled          bool            `json:"enabled"`
	AssociationsJSON json.RawMessage `json:"associations,omitempty"`
	SettingsJSON     json.RawMessage `json:"settings,omitempty"`
	Raw              map[string]any  `json:"-"`
}

// ListPortalBundleIDCapabilities reads the Developer Portal capability list for a Bundle ID.
func (c *Client) ListPortalBundleIDCapabilities(ctx context.Context, bundleResourceID string) ([]PortalCapability, error) {
	if err := c.RequireAuthMode(AuthModeWebSession); err != nil {
		return nil, err
	}
	args := c.appendWebCommonFlags([]string{
		"web", "bundle-ids", "capabilities", "list",
		"--bundle-id", bundleResourceID,
		"--output", "json",
	})
	var resp struct {
		Capabilities []PortalCapability `json:"capabilities"`
	}
	if err := c.RunJSON(ctx, args, &resp); err != nil {
		return nil, err
	}
	return resp.Capabilities, nil
}

// EnablePortalBundleIDCapability enables or updates a Developer Portal capability (and optional associations and settings).
func (c *Client) EnablePortalBundleIDCapability(ctx context.Context, bundleResourceID, capabilityID, associationsJSON, settingsJSON string) error {
	if err := c.RequireAuthMode(AuthModeWebSession); err != nil {
		return err
	}
	args := []string{
		"web", "bundle-ids", "capabilities", "enable",
		"--bundle-id", bundleResourceID,
		"--capability", capabilityID,
		"--confirm",
		"--output", "json",
	}
	if strings.TrimSpace(associationsJSON) != "" {
		args = append(args, "--associations-json", associationsJSON)
	}
	if strings.TrimSpace(settingsJSON) != "" {
		args = append(args, "--settings-json", settingsJSON)
	}
	args = c.appendWebCommonFlags(args)
	_, err := c.Run(ctx, args)
	return err
}

// SyncAppClipCapability syncs an App Clip Bundle ID capability with its parentBundleId relationship.
func (c *Client) SyncAppClipCapability(ctx context.Context, bundleResourceID, parentBundleResourceID, capabilityID, settingsJSON string) error {
	if err := c.RequireAuthMode(AuthModeWebSession); err != nil {
		return err
	}
	args := []string{
		"web", "bundle-ids", "capabilities", "sync-app-clip",
		"--bundle-id", bundleResourceID,
		"--parent-bundle-id", parentBundleResourceID,
		"--capability", capabilityID,
		"--confirm",
		"--output", "json",
	}
	if strings.TrimSpace(settingsJSON) != "" {
		args = append(args, "--settings-json", settingsJSON)
	}
	if c.cfg.AppleID != "" {
		args = append(args, "--apple-id", c.cfg.AppleID)
	}
	_, err := c.Run(ctx, args)
	return err
}

// DisablePortalBundleIDCapability disables a Developer Portal capability on a Bundle ID.
func (c *Client) DisablePortalBundleIDCapability(ctx context.Context, bundleResourceID, capabilityID string) error {
	if err := c.RequireAuthMode(AuthModeWebSession); err != nil {
		return err
	}
	args := c.appendWebCommonFlags([]string{
		"web", "bundle-ids", "capabilities", "disable",
		"--bundle-id", bundleResourceID,
		"--capability", capabilityID,
		"--confirm",
		"--output", "json",
	})
	_, err := c.Run(ctx, args)
	return err
}

// SetBundleIDICloudContainers binds the authoritative set of iCloud container IDs to a Bundle ID.
func (c *Client) SetBundleIDICloudContainers(ctx context.Context, bundleResourceID string, containerResourceIDs []string) error {
	payload, err := json.Marshal(map[string][]string{"cloudContainers": containerResourceIDs})
	if err != nil {
		return fmt.Errorf("encode cloudContainers associations: %w", err)
	}
	return c.EnablePortalBundleIDCapability(ctx, bundleResourceID, "ICLOUD", string(payload), "")
}

// SharedCIEnvVar represents a product-level Xcode Cloud environment variable.
type SharedCIEnvVar struct {
	ID          string   `json:"id"`
	Name        string   `json:"name"`
	Value       string   `json:"value"`
	IsSecret    bool     `json:"isSecret"`
	IsLocked    bool     `json:"isLocked"`
	WorkflowIDs []string `json:"workflowIds"`
}

// ListSharedCIEnvVars lists product-level Xcode Cloud environment variables.
func (c *Client) ListSharedCIEnvVars(ctx context.Context, productID string) ([]SharedCIEnvVar, error) {
	if err := c.RequireAuthMode(AuthModeWebSession); err != nil {
		return nil, err
	}
	args := []string{"web", "xcode-cloud", "env-vars", "shared", "list", "--product-id", productID, "--output", "json"}
	if c.cfg.AppleID != "" {
		args = append(args, "--apple-id", c.cfg.AppleID)
	}
	var resp struct {
		EnvVars []SharedCIEnvVar `json:"envVars"`
	}
	if err := c.RunJSON(ctx, args, &resp); err != nil {
		return nil, err
	}
	return resp.EnvVars, nil
}

// SetSharedCIEnvVar creates or updates a product-level Xcode Cloud environment variable.
func (c *Client) SetSharedCIEnvVar(ctx context.Context, productID string, in *SharedCIEnvVar) (*SharedCIEnvVar, error) {
	if err := c.RequireAuthMode(AuthModeWebSession); err != nil {
		return nil, err
	}
	args := []string{
		"web", "xcode-cloud", "env-vars", "shared", "set",
		"--product-id", productID,
		"--name", in.Name,
		"--value", in.Value,
		"--output", "json",
	}
	if in.IsSecret {
		args = append(args, "--secret")
	}
	if in.IsLocked {
		args = append(args, "--locked")
	}
	if len(in.WorkflowIDs) > 0 {
		args = append(args, "--workflow-ids", strings.Join(in.WorkflowIDs, ","))
	}
	if c.cfg.AppleID != "" {
		args = append(args, "--apple-id", c.cfg.AppleID)
	}
	var resp SharedCIEnvVar
	extra := ""
	if in.IsSecret {
		extra = in.Value
	}
	if err := c.RunJSON(ctx, args, &resp, extra); err != nil {
		return nil, err
	}
	return &resp, nil
}

// DeleteSharedCIEnvVar removes a product-level Xcode Cloud environment variable.
func (c *Client) DeleteSharedCIEnvVar(ctx context.Context, productID, name string) error {
	if err := c.RequireAuthMode(AuthModeWebSession); err != nil {
		return err
	}
	args := []string{
		"web", "xcode-cloud", "env-vars", "shared", "delete",
		"--product-id", productID,
		"--name", name,
		"--confirm",
		"--output", "json",
	}
	if c.cfg.AppleID != "" {
		args = append(args, "--apple-id", c.cfg.AppleID)
	}
	_, err := c.Run(ctx, args)
	return err
}

// WorkflowCIEnvVar represents a workflow-scoped Xcode Cloud environment variable.
type WorkflowCIEnvVar struct {
	ID         string `json:"id,omitempty"`
	Name       string `json:"name"`
	Value      string `json:"value"`
	IsSecret   bool   `json:"isSecret"`
	Secret     bool   `json:"secret,omitempty"`
	IsRedacted bool   `json:"isRedacted,omitempty"`
}

// ListWorkflowEnvVars lists workflow-scoped Xcode Cloud environment variables.
func (c *Client) ListWorkflowEnvVars(ctx context.Context, productID, workflowID string) ([]WorkflowCIEnvVar, error) {
	if err := c.RequireAuthMode(AuthModeWebSession); err != nil {
		return nil, err
	}
	args := []string{
		"web", "xcode-cloud", "env-vars", "list",
		"--product-id", productID,
		"--workflow-id", workflowID,
		"--output", "json",
	}
	if c.cfg.AppleID != "" {
		args = append(args, "--apple-id", c.cfg.AppleID)
	}
	raw, err := c.Run(ctx, args)
	if err != nil {
		return nil, err
	}
	return decodeWorkflowEnvVars(raw)
}

// SetWorkflowEnvVar creates or updates a workflow-scoped Xcode Cloud environment variable,
// passing its value via stdin (`--value-stdin`) so secrets are not exposed in process arguments.
func (c *Client) SetWorkflowEnvVar(ctx context.Context, productID, workflowID string, in *WorkflowCIEnvVar) (*WorkflowCIEnvVar, error) {
	if err := c.RequireAuthMode(AuthModeWebSession); err != nil {
		return nil, err
	}
	args := []string{
		"web", "xcode-cloud", "env-vars", "set",
		"--product-id", productID,
		"--workflow-id", workflowID,
		"--name", in.Name,
		"--value-stdin",
		"--output", "json",
	}
	if in.IsSecret {
		args = append(args, "--secret")
	}
	if c.cfg.AppleID != "" {
		args = append(args, "--apple-id", c.cfg.AppleID)
	}
	extra := ""
	if in.IsSecret {
		extra = in.Value
	}
	raw, err := c.runWithStdin(ctx, args, in.Value, extra)
	if err != nil {
		return nil, err
	}
	return decodeWorkflowEnvVarReceipt(raw, in)
}

// DeleteWorkflowEnvVar removes a workflow-scoped Xcode Cloud environment variable.
func (c *Client) DeleteWorkflowEnvVar(ctx context.Context, productID, workflowID, name string) error {
	if err := c.RequireAuthMode(AuthModeWebSession); err != nil {
		return err
	}
	args := []string{
		"web", "xcode-cloud", "env-vars", "delete",
		"--product-id", productID,
		"--workflow-id", workflowID,
		"--name", name,
		"--confirm",
		"--output", "json",
	}
	if c.cfg.AppleID != "" {
		args = append(args, "--apple-id", c.cfg.AppleID)
	}
	_, err := c.Run(ctx, args)
	return err
}

func (c *Client) runWithStdin(ctx context.Context, args []string, stdinContent string, extraSecrets ...string) ([]byte, error) {
	cmd := exec.CommandContext(ctx, c.cfg.AscBinary, args...)
	cmd.Env = c.buildEnv("")
	cmd.Stdin = strings.NewReader(stdinContent)

	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr

	if err := cmd.Run(); err != nil {
		return nil, c.wrapStdinExecError(err, args, stderr.String(), extraSecrets...)
	}
	return stdout.Bytes(), nil
}

func (c *Client) wrapStdinExecError(err error, args []string, stderr string, extraSecrets ...string) error {
	exitCode := -1
	var exitErr *exec.ExitError
	if errors.As(err, &exitErr) {
		exitCode = exitErr.ExitCode()
	}
	redactedStderr := c.redact(stderr, extraSecrets...)
	safeArgs := make([]string, len(args))
	for i, a := range args {
		safeArgs[i] = c.redact(a, extraSecrets...)
	}
	cmdErr := &CommandError{
		Args:     safeArgs,
		ExitCode: exitCode,
		Stderr:   redactedStderr,
	}
	if isNotFoundStderr(redactedStderr) {
		return fmt.Errorf("%w: %w", ErrNotFound, cmdErr)
	}
	if isSessionExpiredStderr(redactedStderr) {
		return fmt.Errorf("%w: %w", ErrWebSessionExpired, cmdErr)
	}
	return cmdErr
}

func normalizeWorkflowEnvVar(v *WorkflowCIEnvVar) {
	v.IsSecret = v.IsSecret || v.Secret || v.IsRedacted || v.Value == "(redacted)"
	if v.IsSecret && v.Value == "(redacted)" {
		v.Value = ""
	}
}

func decodeWorkflowEnvVars(raw []byte) ([]WorkflowCIEnvVar, error) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 {
		return nil, nil
	}
	if trimmed[0] == '[' {
		var items []WorkflowCIEnvVar
		if err := json.Unmarshal(trimmed, &items); err != nil {
			return nil, fmt.Errorf("decode workflow env vars JSON array: %w", err)
		}
		for i := range items {
			normalizeWorkflowEnvVar(&items[i])
		}
		return items, nil
	}
	var resp struct {
		Variables []WorkflowCIEnvVar `json:"variables"`
		EnvVars   []WorkflowCIEnvVar `json:"envVars"`
	}
	if err := json.Unmarshal(trimmed, &resp); err != nil {
		return nil, fmt.Errorf("decode workflow env vars JSON: %w", err)
	}
	items := resp.Variables
	if len(items) == 0 {
		items = resp.EnvVars
	}
	for i := range items {
		normalizeWorkflowEnvVar(&items[i])
	}
	return items, nil
}

func decodeWorkflowEnvVarReceipt(raw []byte, fallback *WorkflowCIEnvVar) (*WorkflowCIEnvVar, error) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 {
		copied := *fallback
		return &copied, nil
	}
	var resp struct {
		ID         string            `json:"id"`
		Name       string            `json:"name"`
		Value      string            `json:"value"`
		IsSecret   bool              `json:"isSecret"`
		Secret     bool              `json:"secret"`
		IsRedacted bool              `json:"isRedacted"`
		Variable   *WorkflowCIEnvVar `json:"variable"`
	}
	if err := json.Unmarshal(trimmed, &resp); err != nil {
		return nil, fmt.Errorf("decode workflow env var receipt JSON: %w", err)
	}
	var out WorkflowCIEnvVar
	if resp.Variable != nil {
		out = *resp.Variable
	} else {
		out = WorkflowCIEnvVar{
			ID:         resp.ID,
			Name:       resp.Name,
			Value:      resp.Value,
			IsSecret:   resp.IsSecret,
			Secret:     resp.Secret,
			IsRedacted: resp.IsRedacted,
		}
	}
	normalizeWorkflowEnvVar(&out)
	if out.Name == "" {
		copied := *fallback
		return &copied, nil
	}
	return &out, nil
}

// DescribePortalCIWorkflow fetches the full private /ci/api workflow document.
func (c *Client) DescribePortalCIWorkflow(ctx context.Context, productID, workflowID string) (json.RawMessage, error) {
	if err := c.RequireAuthMode(AuthModeWebSession); err != nil {
		return nil, err
	}
	args := []string{
		"web", "xcode-cloud", "workflows", "describe",
		"--product-id", productID,
		"--workflow-id", workflowID,
		"--output", "json",
	}
	if c.cfg.AppleID != "" {
		args = append(args, "--apple-id", c.cfg.AppleID)
	}
	raw, err := c.Run(ctx, args)
	if err != nil {
		return nil, err
	}
	return json.RawMessage(raw), nil
}

// EditPortalCIWorkflow applies a JSON merge patch to a private /ci/api workflow.
func (c *Client) EditPortalCIWorkflow(ctx context.Context, productID, workflowID, patchJSON string) (json.RawMessage, error) {
	if err := c.RequireAuthMode(AuthModeWebSession); err != nil {
		return nil, err
	}
	args := []string{
		"web", "xcode-cloud", "workflows", "edit",
		"--product-id", productID,
		"--workflow-id", workflowID,
		"--patch-file", "__PATCH__",
		"--output", "json",
	}
	if c.cfg.AppleID != "" {
		args = append(args, "--apple-id", c.cfg.AppleID)
	}
	var out json.RawMessage
	if err := c.RunWithPayloadFile(ctx, args, "__PATCH__", patchJSON, &out); err != nil {
		return nil, err
	}
	return out, nil
}

// CIVersionAlias represents a custom Xcode Cloud Xcode/macOS version alias.
type CIVersionAlias struct {
	ID        string `json:"id"`
	AliasType string `json:"type"`
	Name      string `json:"name"`
	Build     string `json:"build"`
}

// GetCINextBuildNumber reads the product's next Xcode Cloud build number.
func (c *Client) GetCINextBuildNumber(ctx context.Context, productID string) (int64, error) {
	if err := c.RequireAuthMode(AuthModeWebSession); err != nil {
		return 0, err
	}
	args := []string{"web", "xcode-cloud", "settings", "next-build-number", "show", "--product-id", productID, "--output", "json"}
	if c.cfg.AppleID != "" {
		args = append(args, "--apple-id", c.cfg.AppleID)
	}
	var resp struct {
		NextBuildNumber int64 `json:"nextBuildNumber"`
	}
	if err := c.RunJSON(ctx, args, &resp); err != nil {
		return 0, err
	}
	return resp.NextBuildNumber, nil
}

// SetCINextBuildNumber sets the product's next Xcode Cloud build number.
func (c *Client) SetCINextBuildNumber(ctx context.Context, productID string, value int64) error {
	if err := c.RequireAuthMode(AuthModeWebSession); err != nil {
		return err
	}
	args := []string{
		"web", "xcode-cloud", "settings", "next-build-number", "set",
		"--product-id", productID,
		"--value", strconv.FormatInt(value, 10),
		"--confirm",
		"--output", "json",
	}
	if c.cfg.AppleID != "" {
		args = append(args, "--apple-id", c.cfg.AppleID)
	}
	_, err := c.Run(ctx, args)
	return err
}

// ListCIVersionAliases lists custom version aliases on an Xcode Cloud product.
func (c *Client) ListCIVersionAliases(ctx context.Context, productID string) ([]CIVersionAlias, error) {
	if err := c.RequireAuthMode(AuthModeWebSession); err != nil {
		return nil, err
	}
	args := []string{"web", "xcode-cloud", "settings", "version-aliases", "list", "--product-id", productID, "--output", "json"}
	if c.cfg.AppleID != "" {
		args = append(args, "--apple-id", c.cfg.AppleID)
	}
	var resp struct {
		Aliases []CIVersionAlias `json:"aliases"`
	}
	if err := c.RunJSON(ctx, args, &resp); err != nil {
		return nil, err
	}
	return resp.Aliases, nil
}

// CreateCIVersionAlias creates a custom Xcode Cloud version alias.
func (c *Client) CreateCIVersionAlias(ctx context.Context, productID, aliasType, name, build string) (*CIVersionAlias, error) {
	if err := c.RequireAuthMode(AuthModeWebSession); err != nil {
		return nil, err
	}
	args := []string{
		"web", "xcode-cloud", "settings", "version-aliases", "create",
		"--product-id", productID,
		"--type", aliasType,
		"--name", name,
		"--build", build,
		"--confirm",
		"--output", "json",
	}
	if c.cfg.AppleID != "" {
		args = append(args, "--apple-id", c.cfg.AppleID)
	}
	var resp CIVersionAlias
	if err := c.RunJSON(ctx, args, &resp); err != nil {
		return nil, err
	}
	return &resp, nil
}

// UpdateCIVersionAlias updates a custom Xcode Cloud version alias.
func (c *Client) UpdateCIVersionAlias(ctx context.Context, productID, aliasID, name, build string) (*CIVersionAlias, error) {
	if err := c.RequireAuthMode(AuthModeWebSession); err != nil {
		return nil, err
	}
	args := []string{
		"web", "xcode-cloud", "settings", "version-aliases", "update",
		"--product-id", productID,
		"--id", aliasID,
		"--name", name,
		"--confirm",
		"--output", "json",
	}
	if build != "" {
		args = append(args, "--build", build)
	}
	if c.cfg.AppleID != "" {
		args = append(args, "--apple-id", c.cfg.AppleID)
	}
	var resp CIVersionAlias
	if err := c.RunJSON(ctx, args, &resp); err != nil {
		return nil, err
	}
	return &resp, nil
}

// DeleteCIVersionAlias deletes a custom Xcode Cloud version alias.
func (c *Client) DeleteCIVersionAlias(ctx context.Context, productID, aliasID string) error {
	if err := c.RequireAuthMode(AuthModeWebSession); err != nil {
		return err
	}
	args := []string{
		"web", "xcode-cloud", "settings", "version-aliases", "delete",
		"--product-id", productID,
		"--id", aliasID,
		"--confirm",
		"--output", "json",
	}
	if c.cfg.AppleID != "" {
		args = append(args, "--apple-id", c.cfg.AppleID)
	}
	_, err := c.Run(ctx, args)
	return err
}

// ExportWebSessionBundle exports the cached asc web session cookies into memory
// through an ephemeral 0600 temp file that is deleted before returning.
func (c *Client) ExportWebSessionBundle(ctx context.Context) ([]byte, error) {
	if err := c.RequireAuthMode(AuthModeWebSession); err != nil {
		return nil, err
	}
	dir, err := os.MkdirTemp("", "tf-apple-session-*")
	if err != nil {
		return nil, fmt.Errorf("create temp session dir: %w", err)
	}
	defer func() { _ = os.RemoveAll(dir) }()

	bundlePath := filepath.Join(dir, "session.json")
	args := []string{"web", "auth", "export", "--output-path", bundlePath, "--overwrite", "--output", "json"}
	if c.cfg.AppleID != "" {
		args = append(args, "--apple-id", c.cfg.AppleID)
	}
	if _, err := c.Run(ctx, args); err != nil {
		return nil, err
	}
	data, err := readFileInDir(dir, "session.json")
	if err != nil {
		return nil, fmt.Errorf("read exported web session bundle: %w", err)
	}
	return data, nil
}

func readFileInDir(dir, name string) ([]byte, error) {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return nil, fmt.Errorf("open temp root: %w", err)
	}
	defer func() { _ = root.Close() }()
	data, err := root.ReadFile(name)
	if err != nil {
		return nil, fmt.Errorf("read %s: %w", name, err)
	}
	return data, nil
}
