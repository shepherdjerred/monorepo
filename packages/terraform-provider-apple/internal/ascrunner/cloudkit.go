package ascrunner

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
)

const cloudKitEnvProduction = "production"

// CloudKitSchemaDeployResult captures the receipt from `asc cloudkit schema deploy`.
type CloudKitSchemaDeployResult struct {
	TeamID                string `json:"teamId"`
	DevelopmentSchemaUUID string `json:"developmentSchemaUUID"`
	ProductionSchemaUUID  string `json:"productionSchemaUUID"`
	Deployed              bool   `json:"deployed"`
	Verified              bool   `json:"verified"`
	Error                 string `json:"error,omitempty"`
}

// CloudKitKey represents a CloudKit server-to-server key for a container environment.
type CloudKitKey struct {
	KeyID         string `json:"keyId"`
	ID            string `json:"id,omitempty"`
	Name          string `json:"name"`
	PublicKeyPEM  string `json:"publicKey,omitempty"`
	PrivateKeyPEM string `json:"-"`
	CreatedAt     string `json:"createdAt,omitempty"`
}

// CloudKitKeyCreateRequest specifies parameters for creating a CloudKit server-to-server key.
type CloudKitKeyCreateRequest struct {
	ContainerID  string
	Environment  string
	Name         string
	PublicKeyPEM string
}

// CloudKitToken represents a CloudKit JS API token for a container environment.
type CloudKitToken struct {
	TokenID        string   `json:"tokenId"`
	ID             string   `json:"id,omitempty"`
	Name           string   `json:"name"`
	AllowedOrigins []string `json:"allowedOrigins,omitempty"`
	CallbackURL    string   `json:"callbackUrl,omitempty"`
	Token          string   `json:"token,omitempty"`
	CreatedAt      string   `json:"createdAt,omitempty"`
}

// CloudKitTokenCreateRequest specifies parameters for creating a CloudKit JS API token.
type CloudKitTokenCreateRequest struct {
	ContainerID    string
	Environment    string
	Name           string
	AllowedOrigins []string
	CallbackURL    string
}

// CloudKitSubscription represents a CloudKit public-database query subscription.
type CloudKitSubscription struct {
	ID               string
	RecordType       string
	FiresOn          []string
	AlertBody        string
	Sound            string
	Badge            bool
	ContentAvailable bool
	FiresOnce        bool
}

// CloudKitSubscriptionCreateRequest specifies parameters for creating a public-database CloudKit query subscription.
type CloudKitSubscriptionCreateRequest struct {
	ContainerID      string
	Environment      string
	SubscriptionID   string
	RecordType       string
	FiresOn          []string
	Filters          []string
	AlertBody        string
	Sound            string
	Badge            bool
	ContentAvailable bool
	FiresOnce        bool
	KeyID            string
	PrivateKeyPEM    string
}

func (c *Client) appendCloudKitTeamFlag(args []string) []string {
	if c.cfg.TeamID != "" {
		return append(args, "--team-id", c.cfg.TeamID)
	}
	return args
}

func (c *Client) appendCloudKitConsoleFlags(args []string) []string {
	if c.cfg.AppleID != "" {
		args = append(args, "--apple-id", c.cfg.AppleID)
	}
	return c.appendCloudKitTeamFlag(args)
}

func (c *Client) requireCloudKitManagementToken() error {
	if strings.TrimSpace(c.cfg.CloudKitManagementToken) == "" {
		return errors.New("cloudkit schema operations require cloudkit_management_token (or CLOUDKIT_MANAGEMENT_TOKEN) to be configured; generate one in CloudKit Console under Settings > Tokens & Keys")
	}
	return nil
}

// ExportCloudKitSchema exports a container's .ckdb schema from development or production.
func (c *Client) ExportCloudKitSchema(ctx context.Context, containerID, environment string) (string, error) {
	if err := c.RequireAuthMode(AuthModeWebSession); err != nil {
		return "", err
	}
	if err := c.requireCloudKitManagementToken(); err != nil {
		return "", err
	}
	dir, err := os.MkdirTemp("", "tf-apple-ckdb-*")
	if err != nil {
		return "", fmt.Errorf("create temp dir for ckdb export: %w", err)
	}
	defer func() { _ = os.RemoveAll(dir) }()

	outPath := filepath.Join(dir, "schema.ckdb")
	args := c.appendCloudKitTeamFlag([]string{
		"cloudkit", "schema", "export",
		"--container", containerID,
		"--environment", environment,
		"--out", outPath,
	})
	if _, runErr := c.Run(ctx, args); runErr != nil {
		return "", runErr
	}
	raw, err := readFileInDir(dir, "schema.ckdb")
	if err != nil {
		return "", fmt.Errorf("read exported ckdb schema: %w", err)
	}
	return string(raw), nil
}

// ValidateCloudKitSchema checks that schemaCKDB parses and validates against development.
func (c *Client) ValidateCloudKitSchema(ctx context.Context, containerID, schemaCKDB string) error {
	if err := c.RequireAuthMode(AuthModeWebSession); err != nil {
		return err
	}
	if err := c.requireCloudKitManagementToken(); err != nil {
		return err
	}
	filePath, cleanup, err := writeEphemeralFile("schema.ckdb", schemaCKDB)
	if err != nil {
		return fmt.Errorf("stage ckdb schema: %w", err)
	}
	defer cleanup()

	args := c.appendCloudKitTeamFlag([]string{
		"cloudkit", "schema", "validate",
		"--container", containerID,
		"--file", filePath,
		"--output", "json",
	})
	_, err = c.Run(ctx, args)
	return err
}

// ImportCloudKitSchema imports schemaCKDB into the container's development environment.
func (c *Client) ImportCloudKitSchema(ctx context.Context, containerID, schemaCKDB string, allowDeletions bool) error {
	if err := c.RequireAuthMode(AuthModeWebSession); err != nil {
		return err
	}
	if err := c.requireCloudKitManagementToken(); err != nil {
		return err
	}
	filePath, cleanup, err := writeEphemeralFile("schema.ckdb", schemaCKDB)
	if err != nil {
		return fmt.Errorf("stage ckdb schema: %w", err)
	}
	defer cleanup()

	args := c.appendCloudKitTeamFlag([]string{
		"cloudkit", "schema", "import",
		"--container", containerID,
		"--file", filePath,
		"--output", "json",
	})
	if allowDeletions {
		args = append(args, "--allow-deletions", "--confirm")
	}
	_, err = c.Run(ctx, args)
	return err
}

// DeployCloudKitSchema promotes development schema to production via CloudKit Console web session.
func (c *Client) DeployCloudKitSchema(ctx context.Context, containerID string, failOnBreaking bool) (*CloudKitSchemaDeployResult, error) {
	if err := c.RequireAuthMode(AuthModeWebSession); err != nil {
		return nil, err
	}
	args := c.appendCloudKitConsoleFlags([]string{
		"cloudkit", "schema", "deploy",
		"--container", containerID,
		"--confirm",
		"--output", "json",
	})
	if failOnBreaking {
		args = append(args, "--fail-on-breaking")
	}
	var result CloudKitSchemaDeployResult
	if err := c.RunJSON(ctx, args, &result); err != nil {
		return nil, err
	}
	if result.Error != "" {
		return nil, fmt.Errorf("cloudkit schema deploy failed: %s", result.Error)
	}
	return &result, nil
}

// ListCloudKitKeys lists server-to-server keys in a container environment via CloudKit Console web session.
func (c *Client) ListCloudKitKeys(ctx context.Context, containerID, environment string) ([]CloudKitKey, error) {
	if err := c.RequireAuthMode(AuthModeWebSession); err != nil {
		return nil, err
	}
	args := c.appendCloudKitConsoleFlags([]string{
		"cloudkit", "keys", "list",
		"--container", containerID,
		"--environment", environment,
		"--output", "json",
	})
	var resp struct {
		Keys []CloudKitKey `json:"keys"`
		Data []CloudKitKey `json:"data"`
	}
	if err := c.RunJSON(ctx, args, &resp); err != nil {
		return nil, err
	}
	items := resp.Keys
	if len(items) == 0 {
		items = resp.Data
	}
	for i := range items {
		normalizeCloudKitKey(&items[i])
	}
	return items, nil
}

// CreateCloudKitKey creates a CloudKit server-to-server key, either from a caller-supplied
// P-256 public key PEM or by generating a key pair and returning the generated private key PEM.
func (c *Client) CreateCloudKitKey(ctx context.Context, req *CloudKitKeyCreateRequest) (*CloudKitKey, error) {
	if err := c.RequireAuthMode(AuthModeWebSession); err != nil {
		return nil, err
	}
	args := []string{
		"cloudkit", "keys", "create",
		"--container", req.ContainerID,
		"--environment", req.Environment,
		"--name", req.Name,
		"--output", "json",
	}
	if req.Environment == cloudKitEnvProduction {
		args = append(args, "--confirm")
	}

	var outDir string
	if strings.TrimSpace(req.PublicKeyPEM) != "" {
		pubPath, cleanup, err := writeEphemeralFile("public.pem", req.PublicKeyPEM)
		if err != nil {
			return nil, fmt.Errorf("stage cloudkit public key: %w", err)
		}
		defer cleanup()
		args = append(args, "--public-key", pubPath)
	} else {
		dir, err := os.MkdirTemp("", "tf-apple-ckkey-*")
		if err != nil {
			return nil, fmt.Errorf("create temp dir for cloudkit key: %w", err)
		}
		defer func() { _ = os.RemoveAll(dir) }()
		outDir = dir
		args = append(args, "--out", filepath.Join(dir, "key.pem"))
	}
	args = c.appendCloudKitConsoleFlags(args)

	var resp struct {
		KeyID     string       `json:"keyId"`
		ID        string       `json:"id"`
		Name      string       `json:"name"`
		PublicKey string       `json:"publicKey"`
		CreatedAt string       `json:"createdAt"`
		Key       *CloudKitKey `json:"key"`
	}
	if err := c.RunJSON(ctx, args, &resp); err != nil {
		return nil, err
	}

	key := extractCreatedCloudKitKey(&resp, req.Name)
	if outDir != "" {
		privBytes, err := readFileInDir(outDir, "key.pem")
		if err != nil {
			return nil, fmt.Errorf("read generated cloudkit private key: %w", err)
		}
		key.PrivateKeyPEM = string(privBytes)
	}
	return key, nil
}

// RevokeCloudKitKey revokes a CloudKit server-to-server key.
func (c *Client) RevokeCloudKitKey(ctx context.Context, containerID, environment, keyID string) error {
	if err := c.RequireAuthMode(AuthModeWebSession); err != nil {
		return err
	}
	args := c.appendCloudKitConsoleFlags([]string{
		"cloudkit", "keys", "revoke",
		"--container", containerID,
		"--environment", environment,
		"--key-id", keyID,
		"--confirm",
		"--output", "json",
	})
	_, err := c.Run(ctx, args)
	return err
}

// ListCloudKitTokens lists CloudKit JS API tokens in a container environment via CloudKit Console web session.
func (c *Client) ListCloudKitTokens(ctx context.Context, containerID, environment string) ([]CloudKitToken, error) {
	if err := c.RequireAuthMode(AuthModeWebSession); err != nil {
		return nil, err
	}
	args := c.appendCloudKitConsoleFlags([]string{
		"cloudkit", "tokens", "list",
		"--container", containerID,
		"--environment", environment,
		"--output", "json",
	})
	var resp struct {
		Tokens []CloudKitToken `json:"tokens"`
		Data   []CloudKitToken `json:"data"`
	}
	if err := c.RunJSON(ctx, args, &resp); err != nil {
		return nil, err
	}
	items := resp.Tokens
	if len(items) == 0 {
		items = resp.Data
	}
	for i := range items {
		normalizeCloudKitToken(&items[i])
	}
	return items, nil
}

// CreateCloudKitToken creates a CloudKit JS API token and captures the one-time token value.
func (c *Client) CreateCloudKitToken(ctx context.Context, req *CloudKitTokenCreateRequest) (*CloudKitToken, error) {
	if err := c.RequireAuthMode(AuthModeWebSession); err != nil {
		return nil, err
	}
	args := []string{
		"cloudkit", "tokens", "create",
		"--container", req.ContainerID,
		"--environment", req.Environment,
		"--name", req.Name,
		"--output", "json",
	}
	for _, origin := range req.AllowedOrigins {
		args = append(args, "--allowed-origin", origin)
	}
	if strings.TrimSpace(req.CallbackURL) != "" {
		args = append(args, "--callback-url", req.CallbackURL)
	}
	if req.Environment == cloudKitEnvProduction {
		args = append(args, "--confirm")
	}
	args = c.appendCloudKitConsoleFlags(args)

	var resp CloudKitToken
	if err := c.RunJSON(ctx, args, &resp); err != nil {
		return nil, err
	}
	normalizeCloudKitToken(&resp)
	if resp.Name == "" {
		resp.Name = req.Name
	}
	return &resp, nil
}

// RevokeCloudKitToken revokes a CloudKit JS API token.
func (c *Client) RevokeCloudKitToken(ctx context.Context, containerID, environment, tokenID string) error {
	if err := c.RequireAuthMode(AuthModeWebSession); err != nil {
		return err
	}
	args := c.appendCloudKitConsoleFlags([]string{
		"cloudkit", "tokens", "revoke",
		"--container", containerID,
		"--environment", environment,
		"--token-id", tokenID,
		"--confirm",
		"--output", "json",
	})
	_, err := c.Run(ctx, args)
	return err
}

// GetCloudKitSubscription fetches a public-database CloudKit subscription using a server-to-server key.
func (c *Client) GetCloudKitSubscription(
	ctx context.Context,
	containerID, environment, subscriptionID, keyID, privateKeyPEM string,
) (*CloudKitSubscription, error) {
	keyFile, cleanup, err := writeEphemeralFile("ck-s2s.pem", privateKeyPEM)
	if err != nil {
		return nil, fmt.Errorf("stage cloudkit server key: %w", err)
	}
	defer cleanup()

	args := []string{
		"cloudkit", "subscriptions", "view",
		"--container", containerID,
		"--environment", environment,
		"--database", "public",
		"--id", subscriptionID,
		"--auth", "server",
		"--key-id", keyID,
		"--private-key", keyFile,
		"--output", "json",
	}
	raw, err := c.Run(ctx, args, privateKeyPEM)
	if err != nil {
		return nil, mapCloudKitExit4NotFound(err)
	}
	sub, err := decodeCloudKitSubscription(raw)
	if err != nil {
		return nil, err
	}
	if sub.ID == "" {
		return nil, fmt.Errorf("%w: cloudkit subscription %q", ErrNotFound, subscriptionID)
	}
	return sub, nil
}

// CreateCloudKitSubscription creates a query subscription in the public CloudKit database using a server-to-server key.
func (c *Client) CreateCloudKitSubscription(ctx context.Context, req *CloudKitSubscriptionCreateRequest) (*CloudKitSubscription, error) {
	keyFile, cleanup, err := writeEphemeralFile("ck-s2s.pem", req.PrivateKeyPEM)
	if err != nil {
		return nil, fmt.Errorf("stage cloudkit server key: %w", err)
	}
	defer cleanup()

	args := buildCloudKitSubscriptionCreateArgs(req, keyFile)
	raw, err := c.Run(ctx, args, req.PrivateKeyPEM)
	if err != nil {
		return nil, err
	}
	sub, err := decodeCloudKitSubscription(raw)
	if err != nil {
		return nil, err
	}
	if sub.ID == "" {
		sub.ID = req.SubscriptionID
	}
	return sub, nil
}

// DeleteCloudKitSubscription deletes a public-database CloudKit subscription using a server-to-server key.
func (c *Client) DeleteCloudKitSubscription(
	ctx context.Context,
	containerID, environment, subscriptionID, keyID, privateKeyPEM string,
) error {
	keyFile, cleanup, err := writeEphemeralFile("ck-s2s.pem", privateKeyPEM)
	if err != nil {
		return fmt.Errorf("stage cloudkit server key: %w", err)
	}
	defer cleanup()

	args := []string{
		"cloudkit", "subscriptions", "delete",
		"--container", containerID,
		"--environment", environment,
		"--database", "public",
		"--id", subscriptionID,
		"--confirm",
		"--auth", "server",
		"--key-id", keyID,
		"--private-key", keyFile,
		"--output", "json",
	}
	_, err = c.Run(ctx, args, privateKeyPEM)
	return mapCloudKitExit4NotFound(err)
}

func buildCloudKitSubscriptionCreateArgs(req *CloudKitSubscriptionCreateRequest, keyFile string) []string {
	firesOn := slices.Clone(req.FiresOn)
	slices.Sort(firesOn)

	args := []string{
		"cloudkit", "subscriptions", "create",
		"--container", req.ContainerID,
		"--environment", req.Environment,
		"--type", req.RecordType,
		"--fires-on", strings.Join(firesOn, ","),
	}
	if strings.TrimSpace(req.SubscriptionID) != "" {
		args = append(args, "--id", req.SubscriptionID)
	}
	for _, filter := range req.Filters {
		args = append(args, "--filter", filter)
	}
	args = appendCloudKitSubscriptionNotificationArgs(args, req)
	if req.FiresOnce {
		args = append(args, "--fires-once")
	}
	if req.Environment == cloudKitEnvProduction {
		args = append(args, "--confirm")
	}
	return append(args,
		"--key-id", req.KeyID,
		"--private-key", keyFile,
		"--output", "json",
	)
}

func appendCloudKitSubscriptionNotificationArgs(args []string, req *CloudKitSubscriptionCreateRequest) []string {
	if req.AlertBody != "" {
		args = append(args, "--alert-body", req.AlertBody)
	}
	if req.Sound != "" {
		args = append(args, "--sound", req.Sound)
	}
	if req.Badge {
		args = append(args, "--badge")
	}
	if req.ContentAvailable {
		args = append(args, "--content-available")
	}
	return args
}

func normalizeCloudKitKey(k *CloudKitKey) {
	if k.KeyID == "" {
		k.KeyID = k.ID
	}
}

func extractCreatedCloudKitKey(
	resp *struct {
		KeyID     string       `json:"keyId"`
		ID        string       `json:"id"`
		Name      string       `json:"name"`
		PublicKey string       `json:"publicKey"`
		CreatedAt string       `json:"createdAt"`
		Key       *CloudKitKey `json:"key"`
	},
	fallbackName string,
) *CloudKitKey {
	var key CloudKitKey
	if resp.Key != nil {
		key = *resp.Key
	} else {
		key = CloudKitKey{
			KeyID:        resp.KeyID,
			ID:           resp.ID,
			Name:         resp.Name,
			PublicKeyPEM: resp.PublicKey,
			CreatedAt:    resp.CreatedAt,
		}
	}
	normalizeCloudKitKey(&key)
	if key.Name == "" {
		key.Name = fallbackName
	}
	return &key
}

func normalizeCloudKitToken(t *CloudKitToken) {
	if t.TokenID == "" {
		t.TokenID = t.ID
	}
}

func mapCloudKitExit4NotFound(err error) error {
	if err == nil || errors.Is(err, ErrNotFound) {
		return err
	}
	var cmdErr *CommandError
	if errors.As(err, &cmdErr) && cmdErr.ExitCode == 4 {
		return fmt.Errorf("%w: %w", ErrNotFound, err)
	}
	return err
}

type rawCloudKitSubscription struct {
	SubscriptionID      string   `json:"subscriptionID"`
	SubscriptionIDLower string   `json:"subscriptionId"`
	ID                  string   `json:"id"`
	RecordType          string   `json:"recordType"`
	FiresOn             []string `json:"firesOn"`
	FiresOnce           bool     `json:"firesOnce"`
	AlertBody           string   `json:"alertBody"`
	Sound               string   `json:"sound"`
	SoundName           string   `json:"soundName"`
	Badge               bool     `json:"badge"`
	ShouldBadge         bool     `json:"shouldBadge"`
	ContentAvailable    bool     `json:"contentAvailable"`
	SendContentAvail    bool     `json:"shouldSendContentAvailable"`
	Query               *struct {
		RecordType string `json:"recordType"`
	} `json:"query"`
	NotificationInfo *struct {
		AlertBody                  string `json:"alertBody"`
		SoundName                  string `json:"soundName"`
		ShouldBadge                bool   `json:"shouldBadge"`
		ShouldSendContentAvailable bool   `json:"shouldSendContentAvailable"`
	} `json:"notificationInfo"`
}

func decodeCloudKitSubscription(raw []byte) (*CloudKitSubscription, error) {
	if strings.TrimSpace(string(raw)) == "" {
		return &CloudKitSubscription{}, nil
	}
	var envelope struct {
		Subscription  *rawCloudKitSubscription  `json:"subscription"`
		Subscriptions []rawCloudKitSubscription `json:"subscriptions"`
	}
	if err := json.Unmarshal(raw, &envelope); err != nil {
		return nil, fmt.Errorf("decode cloudkit subscription JSON: %w", err)
	}
	var item rawCloudKitSubscription
	switch {
	case envelope.Subscription != nil:
		item = *envelope.Subscription
	case len(envelope.Subscriptions) > 0:
		item = envelope.Subscriptions[0]
	default:
		if err := json.Unmarshal(raw, &item); err != nil {
			return nil, fmt.Errorf("decode cloudkit subscription JSON: %w", err)
		}
	}
	return convertRawCloudKitSubscription(&item), nil
}

func convertRawCloudKitSubscription(item *rawCloudKitSubscription) *CloudKitSubscription {
	id := firstNonEmpty(item.SubscriptionID, item.SubscriptionIDLower, item.ID)
	recordType := item.RecordType
	if recordType == "" && item.Query != nil {
		recordType = item.Query.RecordType
	}
	firesOn := make([]string, 0, len(item.FiresOn))
	for _, ev := range item.FiresOn {
		firesOn = append(firesOn, strings.ToLower(strings.TrimSpace(ev)))
	}
	sub := &CloudKitSubscription{
		ID:               id,
		RecordType:       recordType,
		FiresOn:          firesOn,
		AlertBody:        item.AlertBody,
		Sound:            firstNonEmpty(item.Sound, item.SoundName),
		Badge:            item.Badge || item.ShouldBadge,
		ContentAvailable: item.ContentAvailable || item.SendContentAvail,
		FiresOnce:        item.FiresOnce,
	}
	applySubscriptionNotificationInfo(sub, item)
	return sub
}

func applySubscriptionNotificationInfo(sub *CloudKitSubscription, item *rawCloudKitSubscription) {
	if item.NotificationInfo == nil {
		return
	}
	if sub.AlertBody == "" {
		sub.AlertBody = item.NotificationInfo.AlertBody
	}
	if sub.Sound == "" {
		sub.Sound = item.NotificationInfo.SoundName
	}
	sub.Badge = sub.Badge || item.NotificationInfo.ShouldBadge
	sub.ContentAvailable = sub.ContentAvailable || item.NotificationInfo.ShouldSendContentAvailable
}

func firstNonEmpty(values ...string) string {
	for _, v := range values {
		if v != "" {
			return v
		}
	}
	return ""
}
