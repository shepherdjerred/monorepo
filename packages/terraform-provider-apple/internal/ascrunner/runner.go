// Package ascrunner executes the pinned asc CLI in an isolated environment
// and decodes its JSON output for terraform-provider-apple.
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
	"strings"
)

// AuthMode selects whether the provider targets official .p8 App Store Connect
// API endpoints or interactive 2FA web-session endpoints.
type AuthMode string

const (
	// AuthModeAPIKey uses an App Store Connect .p8 API key (unattended, zero 2FA).
	AuthModeAPIKey AuthMode = "api_key"
	// AuthModeWebSession uses a cached Apple Account 2FA web session.
	AuthModeWebSession AuthMode = "web_session"
)

var (
	// ErrNotFound indicates the requested Apple resource does not exist.
	ErrNotFound = errors.New("apple resource not found")
	// ErrWebSessionExpired indicates no valid cached Apple web session is available.
	ErrWebSessionExpired = errors.New("apple web session missing or expired")
)

// Config holds validated credentials and binary settings for invoking asc.
type Config struct {
	AuthMode                AuthMode
	TeamID                  string
	AscBinary               string
	IssuerID                string
	KeyID                   string
	PrivateKey              string
	AppleID                 string
	CloudKitManagementToken string
	XcodeCloudAPIBaseURL    string
}

// Client invokes asc commands with allowlisted environment variables and secret redaction.
type Client struct {
	cfg            Config
	webSessionSlot chan struct{}
}

// New constructs a Client from cfg, defaulting AscBinary to "asc".
func New(cfg *Config) *Client {
	copied := *cfg
	if copied.AscBinary == "" {
		copied.AscBinary = "asc"
	}
	client := &Client{cfg: copied}
	if copied.AuthMode == AuthModeWebSession {
		client.webSessionSlot = make(chan struct{}, 1)
	}
	return client
}

// AuthMode returns the configured authentication mode.
func (c *Client) AuthMode() AuthMode {
	return c.cfg.AuthMode
}

// TeamID returns the configured 10-character Apple Developer team ID.
func (c *Client) TeamID() string {
	return c.cfg.TeamID
}

// AppleID returns the configured Apple Account email (web_session mode).
func (c *Client) AppleID() string {
	return c.cfg.AppleID
}

// HasCloudKitManagementToken reports whether CLOUDKIT_MANAGEMENT_TOKEN is configured.
func (c *Client) HasCloudKitManagementToken() bool {
	return c.cfg.CloudKitManagementToken != ""
}

// XcodeCloudAPIBaseURL returns the optional override for Apple's /ci/api origin.
func (c *Client) XcodeCloudAPIBaseURL() string {
	return c.cfg.XcodeCloudAPIBaseURL
}

// AscBinary returns the configured asc executable path or name.
func (c *Client) AscBinary() string {
	return c.cfg.AscBinary
}

// RequireAuthMode fails loudly when a resource is invoked under the wrong provider auth_mode.
func (c *Client) RequireAuthMode(expected AuthMode) error {
	if c.cfg.AuthMode != expected {
		return fmt.Errorf(
			"resource requires provider auth_mode = %q, but provider is configured with auth_mode = %q",
			expected,
			c.cfg.AuthMode,
		)
	}
	return nil
}

// CommandError captures a failed asc invocation with all known secrets redacted.
type CommandError struct {
	Args     []string
	ExitCode int
	Stderr   string
}

func (e *CommandError) Error() string {
	msg := strings.TrimSpace(e.Stderr)
	if msg == "" {
		return fmt.Sprintf("asc %s failed with exit code %d", strings.Join(e.Args, " "), e.ExitCode)
	}
	return fmt.Sprintf("asc %s failed (exit %d): %s", strings.Join(e.Args, " "), e.ExitCode, msg)
}

var ambientEnvAllowlist = []string{
	"HOME",
	"LANG",
	"LC_ALL",
	"NO_PROXY",
	"HTTP_PROXY",
	"HTTPS_PROXY",
	"PATH",
	"SSL_CERT_DIR",
	"SSL_CERT_FILE",
	"TMPDIR",
	"USER",
	"XDG_CONFIG_HOME",
	"XDG_CACHE_HOME",
	"XDG_DATA_HOME",
}

func (c *Client) buildEnv(keyFile string) []string {
	env := make([]string, 0, len(ambientEnvAllowlist)+8)
	for _, key := range ambientEnvAllowlist {
		if val, ok := os.LookupEnv(key); ok {
			env = append(env, key+"="+val)
		}
	}
	env = append(env, "ASC_NO_PROMPT=1")

	if c.cfg.AuthMode == AuthModeAPIKey {
		return c.appendAPIKeyEnv(env, keyFile)
	}
	return c.appendWebSessionEnv(env)
}

func (c *Client) appendAPIKeyEnv(env []string, keyFile string) []string {
	env = append(env,
		"ASC_BYPASS_KEYCHAIN=1",
		"ASC_STRICT_AUTH=1",
		"ASC_ISSUER_ID="+c.cfg.IssuerID,
		"ASC_KEY_ID="+c.cfg.KeyID,
	)
	if keyFile != "" {
		env = append(env, "ASC_PRIVATE_KEY_PATH="+keyFile)
	}
	return env
}

func (c *Client) appendWebSessionEnv(env []string) []string {
	if c.cfg.AppleID != "" {
		env = append(env, "ASC_WEB_APPLE_ID="+c.cfg.AppleID)
	}
	if c.cfg.CloudKitManagementToken != "" {
		env = append(env, "CLOUDKIT_MANAGEMENT_TOKEN="+c.cfg.CloudKitManagementToken)
	}
	return env
}

func (c *Client) redact(text string, extraSecrets ...string) string {
	secrets := make([]string, 0, 3+len(extraSecrets))
	if c.cfg.PrivateKey != "" {
		secrets = append(secrets, c.cfg.PrivateKey)
	}
	if c.cfg.CloudKitManagementToken != "" {
		secrets = append(secrets, c.cfg.CloudKitManagementToken)
	}
	secrets = append(secrets, extraSecrets...)

	out := text
	for _, s := range secrets {
		if s != "" {
			out = strings.ReplaceAll(out, s, "[REDACTED]")
		}
	}
	return out
}

func writeEphemeralFile(pattern, content string) (filePath string, cleanup func(), err error) {
	dir, err := os.MkdirTemp("", "tf-apple-*")
	if err != nil {
		return "", nil, fmt.Errorf("create temp dir: %w", err)
	}
	cleanup = func() { _ = os.RemoveAll(dir) }
	filePath = filepath.Join(dir, pattern)
	if err := os.WriteFile(filePath, []byte(content), 0o600); err != nil {
		cleanup()
		return "", nil, fmt.Errorf("write temp file: %w", err)
	}
	return filePath, cleanup, nil
}

// Run executes asc with args and returns raw stdout. Any secret in extraSecrets
// is scrubbed from returned errors and command diagnostics.
func (c *Client) Run(ctx context.Context, args []string, extraSecrets ...string) ([]byte, error) {
	if c.webSessionSlot == nil {
		return c.run(ctx, args, extraSecrets...)
	}
	// Even read commands can refresh the shared Apple web-session cache.
	select {
	case <-ctx.Done():
		return nil, fmt.Errorf("wait for asc web session: %w", ctx.Err())
	case c.webSessionSlot <- struct{}{}:
		defer func() { <-c.webSessionSlot }()
	}
	return c.run(ctx, args, extraSecrets...)
}

func (c *Client) run(ctx context.Context, args []string, extraSecrets ...string) ([]byte, error) {
	var keyFile string
	if c.cfg.AuthMode == AuthModeAPIKey && c.cfg.PrivateKey != "" {
		var cleanup func()
		var err error
		keyFile, cleanup, err = writeEphemeralFile("auth.p8", c.cfg.PrivateKey)
		if err != nil {
			return nil, fmt.Errorf("stage ephemeral api key: %w", err)
		}
		defer cleanup()
	}

	cmd := exec.CommandContext(ctx, c.cfg.AscBinary, args...)
	cmd.Env = c.buildEnv(keyFile)

	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr

	if err := cmd.Run(); err != nil {
		exitCode := -1
		var exitErr *exec.ExitError
		if errors.As(err, &exitErr) {
			exitCode = exitErr.ExitCode()
		}
		redactedStderr := c.redact(stderr.String(), extraSecrets...)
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
			return nil, fmt.Errorf("%w: %w", ErrNotFound, cmdErr)
		}
		if isSessionExpiredStderr(redactedStderr) {
			return nil, fmt.Errorf("%w: %w", ErrWebSessionExpired, cmdErr)
		}
		return nil, cmdErr
	}

	return stdout.Bytes(), nil
}

// RunJSON executes asc with args, expecting JSON stdout, and unmarshals it into dst.
func (c *Client) RunJSON(ctx context.Context, args []string, dst any, extraSecrets ...string) error {
	raw, err := c.Run(ctx, args, extraSecrets...)
	if err != nil {
		return err
	}
	if dst == nil || len(bytes.TrimSpace(raw)) == 0 {
		return nil
	}
	if err := json.Unmarshal(raw, dst); err != nil {
		return fmt.Errorf("decode asc JSON output: %w", err)
	}
	return nil
}

// RunWithPayloadFile stages payloadJSON in an ephemeral 0600 file, substitutes
// filePlaceholder in args with the staged path, and decodes JSON into dst.
func (c *Client) RunWithPayloadFile(
	ctx context.Context,
	args []string,
	filePlaceholder string,
	payloadJSON string,
	dst any,
	extraSecrets ...string,
) error {
	payloadPath, cleanup, err := writeEphemeralFile("payload.json", payloadJSON)
	if err != nil {
		return fmt.Errorf("stage payload file: %w", err)
	}
	defer cleanup()

	resolved := make([]string, len(args))
	for i, arg := range args {
		if arg == filePlaceholder {
			resolved[i] = payloadPath
		} else {
			resolved[i] = arg
		}
	}
	return c.RunJSON(ctx, resolved, dst, extraSecrets...)
}

type webSessionStatus struct {
	Authenticated    bool   `json:"authenticated"`
	Valid            bool   `json:"valid"`
	PublicProviderID string `json:"publicProviderId"`
}

func (c *Client) readWebSessionStatus(ctx context.Context) (webSessionStatus, error) {
	var status webSessionStatus
	if err := c.RequireAuthMode(AuthModeWebSession); err != nil {
		return status, err
	}
	args := []string{"web", "auth", "status", "--output", "json"}
	if c.cfg.AppleID != "" {
		args = append(args, "--apple-id", c.cfg.AppleID)
	}
	if err := c.RunJSON(ctx, args, &status); err != nil {
		return status, fmt.Errorf("%w: %w", ErrWebSessionExpired, err)
	}
	if !status.Authenticated && !status.Valid {
		return status, fmt.Errorf("%w: run `asc web auth login --apple-id %q`", ErrWebSessionExpired, c.cfg.AppleID)
	}
	return status, nil
}

// CheckWebSession verifies a cached Apple web session exists without prompting.
func (c *Client) CheckWebSession(ctx context.Context) error {
	_, err := c.readWebSessionStatus(ctx)
	return err
}

// WebPublicProviderID returns the App Store Connect provider used by Xcode Cloud.
func (c *Client) WebPublicProviderID(ctx context.Context) (string, error) {
	status, err := c.readWebSessionStatus(ctx)
	if err != nil {
		return "", err
	}
	id := strings.TrimSpace(status.PublicProviderID)
	if id == "" {
		return "", errors.New("asc web session has no App Store Connect public provider ID")
	}
	return id, nil
}

func isNotFoundStderr(s string) bool {
	lower := strings.ToLower(s)
	return strings.Contains(lower, "404") ||
		strings.Contains(lower, "not found") ||
		strings.Contains(lower, "does not exist")
}

func isSessionExpiredStderr(s string) bool {
	lower := strings.ToLower(s)
	return strings.Contains(lower, "session expired") ||
		strings.Contains(lower, "no cached web session") ||
		strings.Contains(lower, "web auth login") ||
		strings.Contains(lower, "401 unauthorized")
}
