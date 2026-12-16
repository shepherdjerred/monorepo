package ascrunner

import (
	"context"
	"errors"
	"fmt"
	"os"
	"slices"
	"strings"
)

func (c *Client) appendPortalKeyAppleIDFlag(args []string) []string {
	if c.cfg.AppleID != "" {
		args = append(args, "--apple-id", c.cfg.AppleID)
	}
	return args
}

func readDownloadedP8(tmpDir, keyID string) (string, error) {
	root, err := os.OpenRoot(tmpDir)
	if err != nil {
		return "", fmt.Errorf("open temp key dir root: %w", err)
	}
	defer func() { _ = root.Close() }()

	if keyID != "" {
		name := "AuthKey_" + keyID + ".p8"
		data, err := root.ReadFile(name)
		if err == nil {
			return string(data), nil
		}
		if !errors.Is(err, os.ErrNotExist) {
			return "", fmt.Errorf("read %s: %w", name, err)
		}
	}

	entries, err := os.ReadDir(tmpDir)
	if err != nil {
		return "", fmt.Errorf("list temp key dir: %w", err)
	}
	for _, entry := range entries {
		if entry.IsDir() || !strings.HasSuffix(entry.Name(), ".p8") {
			continue
		}
		data, err := root.ReadFile(entry.Name())
		if err != nil {
			return "", fmt.Errorf("read %s: %w", entry.Name(), err)
		}
		return string(data), nil
	}

	return "", fmt.Errorf("no .p8 private key file written for key %q", keyID)
}

// PortalAuthKey represents a Developer Portal authentication key (APNs or Sign in with Apple).
type PortalAuthKey struct {
	ID            string
	Name          string
	BundleID      string
	CanDownload   bool
	PrivateKeyPEM string
}

type portalAuthKeyRaw struct {
	ID                  string   `json:"id"`
	KeyID               string   `json:"keyId"`
	KeyIDSnake          string   `json:"key_id"`
	Name                string   `json:"name"`
	BundleID            string   `json:"bundleId"`
	BundleIDSnake       string   `json:"bundle_id"`
	BundleIDs           []string `json:"bundleIds"`
	ConfiguredBundleIDs []string `json:"configuredBundleIds"`
	CanDownload         *bool    `json:"canDownload"`
	CanDownloadSnake    *bool    `json:"can_download"`
	Services            []struct {
		BundleID    string   `json:"bundleId"`
		BundleIDs   []string `json:"bundleIds"`
		Identifiers []string `json:"identifiers"`
	} `json:"services"`
}

func (r *portalAuthKeyRaw) toPortalAuthKey() PortalAuthKey {
	bundleID := firstNonEmpty(r.BundleID, r.BundleIDSnake)
	if bundleID == "" {
		bundleID = firstBundleIDFromRaw(r)
	}
	canDownload := false
	if r.CanDownload != nil {
		canDownload = *r.CanDownload
	} else if r.CanDownloadSnake != nil {
		canDownload = *r.CanDownloadSnake
	}
	return PortalAuthKey{
		ID:          firstNonEmpty(r.ID, r.KeyID, r.KeyIDSnake),
		Name:        r.Name,
		BundleID:    bundleID,
		CanDownload: canDownload,
	}
}

func firstBundleIDFromRaw(r *portalAuthKeyRaw) string {
	if len(r.BundleIDs) > 0 {
		return r.BundleIDs[0]
	}
	if len(r.ConfiguredBundleIDs) > 0 {
		return r.ConfiguredBundleIDs[0]
	}
	for _, svc := range r.Services {
		if svc.BundleID != "" {
			return svc.BundleID
		}
		if len(svc.BundleIDs) > 0 {
			return svc.BundleIDs[0]
		}
		if len(svc.Identifiers) > 0 {
			return svc.Identifiers[0]
		}
	}
	return ""
}

type portalAuthKeyEnvelope struct {
	portalAuthKeyRaw
	Key  *portalAuthKeyRaw `json:"key"`
	Data *struct {
		ID         string           `json:"id"`
		Attributes portalAuthKeyRaw `json:"attributes"`
	} `json:"data"`
}

func (e *portalAuthKeyEnvelope) toPortalAuthKey() PortalAuthKey {
	if e.Key != nil {
		return e.Key.toPortalAuthKey()
	}
	if e.Data != nil {
		out := e.Data.Attributes.toPortalAuthKey()
		if out.ID == "" {
			out.ID = e.Data.ID
		}
		return out
	}
	return e.portalAuthKeyRaw.toPortalAuthKey()
}

// CreatePushKey creates an APNs authentication key via Developer Portal and captures its one-time .p8 private key.
func (c *Client) CreatePushKey(ctx context.Context, name string) (*PortalAuthKey, error) {
	if err := c.RequireAuthMode(AuthModeWebSession); err != nil {
		return nil, err
	}
	tmpDir, err := os.MkdirTemp("", "tf-apple-push-key-*")
	if err != nil {
		return nil, fmt.Errorf("create temp push key dir: %w", err)
	}
	defer func() { _ = os.RemoveAll(tmpDir) }()

	args := c.appendWebCommonFlags([]string{
		"web", "push-keys", "create",
		"--name", name,
		"--output-dir", tmpDir,
		"--confirm",
		"--output", "json",
	})

	var env portalAuthKeyEnvelope
	if err := c.RunJSON(ctx, args, &env); err != nil {
		return nil, err
	}
	key := env.toPortalAuthKey()
	pem, err := readDownloadedP8(tmpDir, key.ID)
	if err != nil {
		return nil, err
	}
	key.PrivateKeyPEM = pem
	return &key, nil
}

// RevokePushKey permanently revokes an APNs authentication key by key ID.
func (c *Client) RevokePushKey(ctx context.Context, keyID string) error {
	if err := c.RequireAuthMode(AuthModeWebSession); err != nil {
		return err
	}
	args := c.appendWebCommonFlags([]string{
		"web", "push-keys", "revoke",
		"--key-id", keyID,
		"--confirm",
		"--output", "json",
	})
	_, err := c.Run(ctx, args)
	return err
}

// CreateSignInKey creates a Sign in with Apple key via Developer Portal and captures its one-time .p8 private key.
func (c *Client) CreateSignInKey(ctx context.Context, name, bundleID string) (*PortalAuthKey, error) {
	if err := c.RequireAuthMode(AuthModeWebSession); err != nil {
		return nil, err
	}
	tmpDir, err := os.MkdirTemp("", "tf-apple-signin-key-*")
	if err != nil {
		return nil, fmt.Errorf("create temp sign-in key dir: %w", err)
	}
	defer func() { _ = os.RemoveAll(tmpDir) }()

	args := c.appendWebCommonFlags([]string{
		"web", "sign-in-keys", "create",
		"--name", name,
		"--bundle-id", bundleID,
		"--output-dir", tmpDir,
		"--confirm",
		"--output", "json",
	})

	var env portalAuthKeyEnvelope
	if err := c.RunJSON(ctx, args, &env); err != nil {
		return nil, err
	}
	key := env.toPortalAuthKey()
	pem, err := readDownloadedP8(tmpDir, key.ID)
	if err != nil {
		return nil, err
	}
	key.PrivateKeyPEM = pem
	return &key, nil
}

// GetPortalAuthKey inspects a Developer Portal authentication key (APNs or Sign in with Apple) by key ID.
func (c *Client) GetPortalAuthKey(ctx context.Context, keyID string) (*PortalAuthKey, error) {
	if err := c.RequireAuthMode(AuthModeWebSession); err != nil {
		return nil, err
	}
	args := c.appendWebCommonFlags([]string{
		"web", "sign-in-keys", "view",
		"--key-id", keyID,
		"--output", "json",
	})

	var env portalAuthKeyEnvelope
	if err := c.RunJSON(ctx, args, &env); err != nil {
		return nil, err
	}
	key := env.toPortalAuthKey()
	if key.ID == "" {
		return nil, fmt.Errorf("%w: portal auth key %q", ErrNotFound, keyID)
	}
	return &key, nil
}

// RevokeSignInKey permanently revokes a Sign in with Apple authentication key by key ID.
func (c *Client) RevokeSignInKey(ctx context.Context, keyID string) error {
	if err := c.RequireAuthMode(AuthModeWebSession); err != nil {
		return err
	}
	args := c.appendWebCommonFlags([]string{
		"web", "sign-in-keys", "revoke",
		"--key-id", keyID,
		"--confirm",
		"--output", "json",
	})
	_, err := c.Run(ctx, args)
	return err
}

// ServiceID represents an Apple Developer Portal Services ID (Sign in with Apple).
type ServiceID struct {
	ID         string
	Identifier string
	Name       string
	Domains    []string
	ReturnURLs []string
}

type serviceIDRaw struct {
	ID              string   `json:"id"`
	ServiceID       string   `json:"serviceId"`
	Identifier      string   `json:"identifier"`
	Name            string   `json:"name"`
	Domains         []string `json:"domains"`
	ReturnURLs      []string `json:"returnUrls"`
	ReturnURLsSnake []string `json:"return_urls"`
	RedirectURLs    []string `json:"redirectUrls"`
}

func (r *serviceIDRaw) toServiceID() ServiceID {
	returnURLs := r.ReturnURLs
	if len(returnURLs) == 0 {
		returnURLs = r.ReturnURLsSnake
	}
	if len(returnURLs) == 0 {
		returnURLs = r.RedirectURLs
	}
	return ServiceID{
		ID:         firstNonEmpty(r.ID, r.ServiceID),
		Identifier: r.Identifier,
		Name:       r.Name,
		Domains:    slices.Clone(r.Domains),
		ReturnURLs: slices.Clone(returnURLs),
	}
}

type serviceIDEnvelope struct {
	serviceIDRaw
	Service *serviceIDRaw `json:"service"`
	Data    *struct {
		ID         string       `json:"id"`
		Attributes serviceIDRaw `json:"attributes"`
	} `json:"data"`
	Included []struct {
		Attributes struct {
			Domains      []string `json:"domains"`
			ReturnURLs   []string `json:"returnUrls"`
			RedirectURLs []string `json:"redirectUrls"`
		} `json:"attributes"`
	} `json:"included"`
}

func (e *serviceIDEnvelope) toServiceID() ServiceID {
	var out ServiceID
	switch {
	case e.Data != nil:
		out = e.Data.Attributes.toServiceID()
		if out.ID == "" {
			out.ID = e.Data.ID
		}
	case e.Service != nil:
		out = e.Service.toServiceID()
	default:
		out = e.serviceIDRaw.toServiceID()
	}

	e.mergeIncludedDomains(&out)
	return out
}

func (e *serviceIDEnvelope) mergeIncludedDomains(out *ServiceID) {
	for _, inc := range e.Included {
		if len(out.Domains) == 0 && len(inc.Attributes.Domains) > 0 {
			out.Domains = slices.Clone(inc.Attributes.Domains)
		}
		if len(out.ReturnURLs) == 0 && len(inc.Attributes.ReturnURLs) > 0 {
			out.ReturnURLs = slices.Clone(inc.Attributes.ReturnURLs)
		}
		if len(out.ReturnURLs) == 0 && len(inc.Attributes.RedirectURLs) > 0 {
			out.ReturnURLs = slices.Clone(inc.Attributes.RedirectURLs)
		}
	}
}

// CreateServiceID registers a new Services ID via Developer Portal.
func (c *Client) CreateServiceID(ctx context.Context, identifier, name string) (*ServiceID, error) {
	if err := c.RequireAuthMode(AuthModeWebSession); err != nil {
		return nil, err
	}
	args := c.appendWebCommonFlags([]string{
		"web", "service-ids", "create",
		"--identifier", identifier,
		"--name", name,
		"--confirm",
		"--output", "json",
	})
	var env serviceIDEnvelope
	if err := c.RunJSON(ctx, args, &env); err != nil {
		return nil, err
	}
	svc := env.toServiceID()
	return &svc, nil
}

// GetServiceID fetches one Services ID by opaque resource ID.
func (c *Client) GetServiceID(ctx context.Context, serviceID string) (*ServiceID, error) {
	if err := c.RequireAuthMode(AuthModeWebSession); err != nil {
		return nil, err
	}
	args := c.appendWebCommonFlags([]string{
		"web", "service-ids", "view",
		"--service-id", serviceID,
		"--output", "json",
	})
	var env serviceIDEnvelope
	if err := c.RunJSON(ctx, args, &env); err != nil {
		return nil, err
	}
	svc := env.toServiceID()
	if svc.ID == "" {
		return nil, fmt.Errorf("%w: service id %q", ErrNotFound, serviceID)
	}
	return &svc, nil
}

// RenameServiceID renames an existing Services ID.
func (c *Client) RenameServiceID(ctx context.Context, serviceID, name string) (*ServiceID, error) {
	if err := c.RequireAuthMode(AuthModeWebSession); err != nil {
		return nil, err
	}
	args := c.appendWebCommonFlags([]string{
		"web", "service-ids", "rename",
		"--service-id", serviceID,
		"--name", name,
		"--confirm",
		"--output", "json",
	})
	var env serviceIDEnvelope
	if err := c.RunJSON(ctx, args, &env); err != nil {
		return nil, err
	}
	svc := env.toServiceID()
	return &svc, nil
}

// SetServiceIDDomains replaces the Sign in with Apple domains and return URLs of a Services ID.
func (c *Client) SetServiceIDDomains(ctx context.Context, serviceID string, domains, returnURLs []string) (*ServiceID, error) {
	if err := c.RequireAuthMode(AuthModeWebSession); err != nil {
		return nil, err
	}
	sortedDomains := slices.Clone(domains)
	slices.Sort(sortedDomains)
	sortedReturnURLs := slices.Clone(returnURLs)
	slices.Sort(sortedReturnURLs)

	args := c.appendWebCommonFlags([]string{
		"web", "service-ids", "domains", "set",
		"--service-id", serviceID,
		"--domain", strings.Join(sortedDomains, ","),
		"--return-url", strings.Join(sortedReturnURLs, ","),
		"--confirm",
		"--output", "json",
	})
	var env serviceIDEnvelope
	if err := c.RunJSON(ctx, args, &env); err != nil {
		return nil, err
	}
	svc := env.toServiceID()
	return &svc, nil
}

// DeleteServiceID deletes a Services ID by opaque resource ID.
func (c *Client) DeleteServiceID(ctx context.Context, serviceID string) error {
	if err := c.RequireAuthMode(AuthModeWebSession); err != nil {
		return err
	}
	args := c.appendWebCommonFlags([]string{
		"web", "service-ids", "delete",
		"--service-id", serviceID,
		"--confirm",
		"--output", "json",
	})
	_, err := c.Run(ctx, args)
	return err
}

// WebsitePushID represents an Apple Developer Portal Website Push ID.
type WebsitePushID struct {
	ID         string
	Identifier string
	Name       string
}

type websitePushIDRaw struct {
	ID            string `json:"id"`
	WebsitePushID string `json:"websitePushId"`
	Identifier    string `json:"identifier"`
	Name          string `json:"name"`
}

func (r *websitePushIDRaw) toWebsitePushID() WebsitePushID {
	return WebsitePushID{
		ID:         firstNonEmpty(r.ID, r.WebsitePushID),
		Identifier: r.Identifier,
		Name:       r.Name,
	}
}

type websitePushIDEnvelope struct {
	websitePushIDRaw
	Data *struct {
		ID         string           `json:"id"`
		Attributes websitePushIDRaw `json:"attributes"`
	} `json:"data"`
}

func (e *websitePushIDEnvelope) toWebsitePushID() WebsitePushID {
	if e.Data != nil {
		out := e.Data.Attributes.toWebsitePushID()
		if out.ID == "" {
			out.ID = e.Data.ID
		}
		return out
	}
	return e.websitePushIDRaw.toWebsitePushID()
}

// CreateWebsitePushID registers a new Website Push ID via Developer Portal.
func (c *Client) CreateWebsitePushID(ctx context.Context, identifier, name string) (*WebsitePushID, error) {
	if err := c.RequireAuthMode(AuthModeWebSession); err != nil {
		return nil, err
	}
	args := c.appendWebCommonFlags([]string{
		"web", "website-push-ids", "create",
		"--identifier", identifier,
		"--name", name,
		"--confirm",
		"--output", "json",
	})
	var env websitePushIDEnvelope
	if err := c.RunJSON(ctx, args, &env); err != nil {
		return nil, err
	}
	out := env.toWebsitePushID()
	return &out, nil
}

// GetWebsitePushID fetches one Website Push ID by opaque resource ID.
func (c *Client) GetWebsitePushID(ctx context.Context, websitePushID string) (*WebsitePushID, error) {
	if err := c.RequireAuthMode(AuthModeWebSession); err != nil {
		return nil, err
	}
	args := c.appendWebCommonFlags([]string{
		"web", "website-push-ids", "view",
		"--website-push-id", websitePushID,
		"--output", "json",
	})
	var env websitePushIDEnvelope
	if err := c.RunJSON(ctx, args, &env); err != nil {
		return nil, err
	}
	out := env.toWebsitePushID()
	if out.ID == "" {
		return nil, fmt.Errorf("%w: website push id %q", ErrNotFound, websitePushID)
	}
	return &out, nil
}

// DeleteWebsitePushID deletes a Website Push ID by opaque resource ID.
func (c *Client) DeleteWebsitePushID(ctx context.Context, websitePushID string) error {
	if err := c.RequireAuthMode(AuthModeWebSession); err != nil {
		return err
	}
	args := c.appendWebCommonFlags([]string{
		"web", "website-push-ids", "delete",
		"--website-push-id", websitePushID,
		"--confirm",
		"--output", "json",
	})
	_, err := c.Run(ctx, args)
	return err
}

// WebAPIKey represents an App Store Connect team API key managed via web session.
type WebAPIKey struct {
	ID            string
	Name          string
	Role          string
	Active        *bool
	Revoked       bool
	PrivateKeyPEM string
}

type webAPIKeyRaw struct {
	ID         string   `json:"id"`
	KeyID      string   `json:"keyId"`
	KeyIDSnake string   `json:"key_id"`
	APIKeyID   string   `json:"apiKeyId"`
	Name       string   `json:"name"`
	Nickname   string   `json:"nickname"`
	Role       string   `json:"role"`
	Roles      []string `json:"roles"`
	Active     *bool    `json:"active"`
	IsActive   *bool    `json:"isActive"`
	Revoked    bool     `json:"revoked"`
}

func (r *webAPIKeyRaw) toWebAPIKey() WebAPIKey {
	role := r.Role
	if role == "" && len(r.Roles) > 0 {
		role = r.Roles[0]
	}
	active := r.Active
	if active == nil {
		active = r.IsActive
	}
	return WebAPIKey{
		ID:      firstNonEmpty(r.ID, r.KeyID, r.KeyIDSnake, r.APIKeyID),
		Name:    firstNonEmpty(r.Name, r.Nickname),
		Role:    role,
		Active:  active,
		Revoked: r.Revoked,
	}
}

type webAPIKeyEnvelope struct {
	webAPIKeyRaw
	Key  *webAPIKeyRaw `json:"key"`
	Data *struct {
		ID         string       `json:"id"`
		Attributes webAPIKeyRaw `json:"attributes"`
	} `json:"data"`
}

func (e *webAPIKeyEnvelope) toWebAPIKey() WebAPIKey {
	if e.Key != nil {
		return e.Key.toWebAPIKey()
	}
	if e.Data != nil {
		out := e.Data.Attributes.toWebAPIKey()
		if out.ID == "" {
			out.ID = e.Data.ID
		}
		return out
	}
	return e.webAPIKeyRaw.toWebAPIKey()
}

// CreateWebAPIKey creates an all-apps App Store Connect team API key and captures its one-time .p8 private key.
func (c *Client) CreateWebAPIKey(ctx context.Context, name, role string) (*WebAPIKey, error) {
	if err := c.RequireAuthMode(AuthModeWebSession); err != nil {
		return nil, err
	}
	tmpDir, err := os.MkdirTemp("", "tf-apple-api-key-*")
	if err != nil {
		return nil, fmt.Errorf("create temp api key dir: %w", err)
	}
	defer func() { _ = os.RemoveAll(tmpDir) }()

	args := []string{
		"web", "api-keys", "create",
		"--name", name,
		"--output-dir", tmpDir,
		"--output", "json",
	}
	if role != "" {
		args = append(args, "--role", role)
	}
	args = c.appendPortalKeyAppleIDFlag(args)

	var env webAPIKeyEnvelope
	if err := c.RunJSON(ctx, args, &env); err != nil {
		return nil, err
	}
	key := env.toWebAPIKey()
	pem, err := readDownloadedP8(tmpDir, key.ID)
	if err != nil {
		return nil, err
	}
	key.PrivateKeyPEM = pem
	return &key, nil
}

// GetWebAPIKey fetches one App Store Connect team API key by key ID.
func (c *Client) GetWebAPIKey(ctx context.Context, keyID string) (*WebAPIKey, error) {
	if err := c.RequireAuthMode(AuthModeWebSession); err != nil {
		return nil, err
	}
	args := c.appendPortalKeyAppleIDFlag([]string{
		"web", "api-keys", "view",
		"--key-id", keyID,
		"--output", "json",
	})
	var env webAPIKeyEnvelope
	if err := c.RunJSON(ctx, args, &env); err != nil {
		return nil, err
	}
	key := env.toWebAPIKey()
	if key.ID == "" {
		return nil, fmt.Errorf("%w: web api key %q", ErrNotFound, keyID)
	}
	return &key, nil
}

// RevokeWebAPIKey permanently revokes a team App Store Connect API key by key ID.
func (c *Client) RevokeWebAPIKey(ctx context.Context, keyID string) error {
	if err := c.RequireAuthMode(AuthModeWebSession); err != nil {
		return err
	}
	args := c.appendPortalKeyAppleIDFlag([]string{
		"web", "api-keys", "revoke",
		"--key-id", keyID,
		"--type", "team",
		"--confirm",
		"--output", "json",
	})
	_, err := c.Run(ctx, args)
	return err
}

// SandboxTesterCreateInput defines inputs for creating an App Store Connect sandbox tester.
type SandboxTesterCreateInput struct {
	FirstName string
	LastName  string
	Email     string
	Password  string
	Territory string
}

// SandboxTester represents an App Store Connect sandbox tester account.
type SandboxTester struct {
	ID        string
	FirstName string
	LastName  string
	Email     string
	Territory string
}

type sandboxTesterRaw struct {
	ID           string `json:"id"`
	AccountID    string `json:"accountId"`
	TesterID     string `json:"testerId"`
	FirstName    string `json:"firstName"`
	LastName     string `json:"lastName"`
	Email        string `json:"email"`
	EmailAddress string `json:"emailAddress"`
	Territory    string `json:"territory"`
	TerritoryID  string `json:"territoryId"`
}

func (r *sandboxTesterRaw) toSandboxTester() SandboxTester {
	return SandboxTester{
		ID:        firstNonEmpty(r.ID, r.AccountID, r.TesterID),
		FirstName: r.FirstName,
		LastName:  r.LastName,
		Email:     firstNonEmpty(r.Email, r.EmailAddress),
		Territory: firstNonEmpty(r.Territory, r.TerritoryID),
	}
}

type sandboxTesterEnvelope struct {
	sandboxTesterRaw
	Tester *sandboxTesterRaw `json:"tester"`
	Data   *struct {
		ID         string           `json:"id"`
		Attributes sandboxTesterRaw `json:"attributes"`
	} `json:"data"`
}

func (e *sandboxTesterEnvelope) toSandboxTester() SandboxTester {
	if e.Tester != nil {
		return e.Tester.toSandboxTester()
	}
	if e.Data != nil {
		out := e.Data.Attributes.toSandboxTester()
		if out.ID == "" {
			out.ID = e.Data.ID
		}
		return out
	}
	return e.sandboxTesterRaw.toSandboxTester()
}

// CreateSandboxTester creates a sandbox tester account via App Store Connect web session.
func (c *Client) CreateSandboxTester(ctx context.Context, in *SandboxTesterCreateInput) (*SandboxTester, error) {
	if err := c.RequireAuthMode(AuthModeWebSession); err != nil {
		return nil, err
	}
	args := c.appendPortalKeyAppleIDFlag([]string{
		"web", "sandbox", "create",
		"--first-name", in.FirstName,
		"--last-name", in.LastName,
		"--email", in.Email,
		"--password", in.Password,
		"--territory", in.Territory,
		"--output", "json",
	})
	var env sandboxTesterEnvelope
	if err := c.RunJSON(ctx, args, &env, in.Password); err != nil {
		return nil, err
	}
	tester := env.toSandboxTester()
	return &tester, nil
}

// DeleteSandboxTester deletes a sandbox tester account by ID via App Store Connect web session.
func (c *Client) DeleteSandboxTester(ctx context.Context, id string) error {
	if err := c.RequireAuthMode(AuthModeWebSession); err != nil {
		return err
	}
	args := c.appendPortalKeyAppleIDFlag([]string{
		"web", "sandbox", "delete",
		"--id", id,
		"--confirm",
		"--output", "json",
	})
	_, err := c.Run(ctx, args)
	return err
}
