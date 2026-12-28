package ascrunner_test

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/shepherdjerred/monorepo/packages/terraform-provider-apple/internal/ascrunner"
)

func mockASC(t *testing.T) string {
	t.Helper()
	path, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	return path
}

const (
	testKey           = "FAKE-P8-PRIVATE-KEY-CONTENT"
	missingDiagnostic = "HTTP 404 Not Found: resource missing"
	expiredDiagnostic = "Error: session expired, please run asc web auth login"
)

type envProbe struct {
	Ambient    bool        `json:"ambient"`
	Bypass     string      `json:"bypass"`
	Strict     string      `json:"strict"`
	NoPrompt   string      `json:"no_prompt"`
	Issuer     string      `json:"issuer"`
	KeyID      string      `json:"key_id"`
	KeyPath    string      `json:"key_path"`
	KeyMode    os.FileMode `json:"key_mode"`
	KeyMatches bool        `json:"key_matches"`
}

func TestRunAllowlistedEnvAndEphemeralKey(t *testing.T) {
	t.Setenv("AMBIENT_LEAK_TEST_SECRET", "must-not-appear-in-child")

	client := ascrunner.New(&ascrunner.Config{
		AuthMode:   ascrunner.AuthModeAPIKey,
		AscBinary:  mockASC(t),
		IssuerID:   "issuer-123",
		KeyID:      "KEYID12345",
		PrivateKey: testKey,
	})

	var got envProbe
	if err := client.RunJSON(context.Background(), []string{"mock-asc-env"}, &got); err != nil {
		t.Fatalf("RunJSON failed: %v", err)
	}

	if got.Ambient {
		t.Error("ambient secret leaked to child env")
	}
	if got.Bypass != "1" {
		t.Errorf("ASC_BYPASS_KEYCHAIN = %q, want 1", got.Bypass)
	}
	if got.Strict != "1" {
		t.Errorf("ASC_STRICT_AUTH = %q, want 1", got.Strict)
	}
	if got.NoPrompt != "1" {
		t.Errorf("ASC_NO_PROMPT = %q, want 1", got.NoPrompt)
	}
	if got.Issuer != "issuer-123" {
		t.Errorf("ASC_ISSUER_ID = %q, want issuer-123", got.Issuer)
	}
	if got.KeyID != "KEYID12345" {
		t.Errorf("ASC_KEY_ID = %q, want KEYID12345", got.KeyID)
	}
	if got.KeyPath == "" {
		t.Fatal("ASC_PRIVATE_KEY_PATH was empty")
	}
	if got.KeyMode != 0o600 {
		t.Errorf("ephemeral key mode = %v, want a regular file with mode 0600", got.KeyMode)
	}
	if !got.KeyMatches {
		t.Error("ephemeral key did not match the configured test key")
	}
	if _, err := os.Stat(got.KeyPath); !os.IsNotExist(err) {
		t.Errorf("ephemeral key file %q still exists after Run (err=%v)", got.KeyPath, err)
	}
}

func TestRunSecretRedaction(t *testing.T) {
	t.Parallel()

	p8Secret := "SUPER-SECRET-P8-BODY"
	ckToken := "SUPER-SECRET-CLOUDKIT-TOKEN"
	webhookSecret := "SUPER-SECRET-WEBHOOK-TOKEN"

	client := ascrunner.New(&ascrunner.Config{
		AuthMode:                ascrunner.AuthModeAPIKey,
		AscBinary:               mockASC(t),
		IssuerID:                "issuer-1",
		KeyID:                   "key-1",
		PrivateKey:              p8Secret,
		CloudKitManagementToken: ckToken,
	})

	_, err := client.Run(
		context.Background(),
		[]string{"mock-asc-redact", p8Secret, ckToken, webhookSecret},
		webhookSecret,
	)
	if err == nil {
		t.Fatal("expected error from failing child, got nil")
	}

	var cmdErr *ascrunner.CommandError
	if !errors.As(err, &cmdErr) {
		t.Fatalf("expected *CommandError, got %T (%v)", err, err)
	}
	if cmdErr.ExitCode != 2 {
		t.Errorf("ExitCode = %d, want 2", cmdErr.ExitCode)
	}

	for _, secret := range []string{p8Secret, ckToken, webhookSecret} {
		if strings.Contains(cmdErr.Stderr, secret) {
			t.Error("CommandError.Stderr leaked a test secret")
		}
		if strings.Contains(cmdErr.Error(), secret) {
			t.Error("CommandError.Error() leaked a test secret")
		}
		for _, arg := range cmdErr.Args {
			if strings.Contains(arg, secret) {
				t.Error("CommandError.Args leaked a test secret")
			}
		}
	}

	if cmdErr.Stderr != "failure leaking [REDACTED] [REDACTED] [REDACTED]\n" {
		t.Error("expected three redacted arguments in stderr")
	}
	if !slices.Equal(cmdErr.Args, []string{"mock-asc-redact", "[REDACTED]", "[REDACTED]", "[REDACTED]"}) {
		t.Error("expected three redacted arguments in CommandError.Args")
	}
}

func TestRunTypedErrorWrapping(t *testing.T) {
	t.Parallel()

	cases := map[string]struct {
		command string
		stderr  string
		wantErr error
	}{
		"404 not found": {
			command: "mock-asc-missing",
			stderr:  missingDiagnostic,
			wantErr: ascrunner.ErrNotFound,
		},
		"web session expired": {
			command: "mock-asc-login",
			stderr:  expiredDiagnostic,
			wantErr: ascrunner.ErrWebSessionExpired,
		},
	}

	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			t.Parallel()

			client := ascrunner.New(&ascrunner.Config{
				AuthMode:  ascrunner.AuthModeAPIKey,
				AscBinary: mockASC(t),
			})

			_, err := client.Run(context.Background(), []string{tc.command})
			if err == nil {
				t.Fatal("expected error, got nil")
			}
			if !errors.Is(err, tc.wantErr) {
				t.Errorf("error = %v, want errors.Is(_, %v) == true", err, tc.wantErr)
			}
			var cmdErr *ascrunner.CommandError
			if !errors.As(err, &cmdErr) {
				t.Fatalf("expected wrapped *CommandError, got %v", err)
			}
			if cmdErr.ExitCode != 1 || cmdErr.Stderr != tc.stderr+"\n" {
				t.Errorf("exit %d, stderr %q, want exit 1, stderr %q", cmdErr.ExitCode, cmdErr.Stderr, tc.stderr+"\n")
			}
		})
	}
}

func TestRequireAuthMode(t *testing.T) {
	t.Parallel()

	client := ascrunner.New(&ascrunner.Config{
		AuthMode: ascrunner.AuthModeAPIKey,
	})

	if err := client.RequireAuthMode(ascrunner.AuthModeAPIKey); err != nil {
		t.Errorf("RequireAuthMode(api_key) unexpected error: %v", err)
	}

	err := client.RequireAuthMode(ascrunner.AuthModeWebSession)
	if err == nil {
		t.Fatal("RequireAuthMode(web_session) expected error, got nil")
	}
	if !strings.Contains(err.Error(), "web_session") || !strings.Contains(err.Error(), "api_key") {
		t.Errorf("error message %q should mention expected and actual auth modes", err.Error())
	}
}

func TestCheckWebSession(t *testing.T) {
	t.Parallel()

	t.Run("authenticated true succeeds", func(t *testing.T) {
		t.Parallel()

		client := ascrunner.New(&ascrunner.Config{
			AuthMode:  ascrunner.AuthModeWebSession,
			AscBinary: mockASC(t),
			AppleID:   "dev@example.com",
		})

		if err := client.CheckWebSession(context.Background()); err != nil {
			t.Errorf("CheckWebSession() unexpected error: %v", err)
		}
	})

	t.Run("authenticated false fails with ErrWebSessionExpired", func(t *testing.T) {
		t.Parallel()

		client := ascrunner.New(&ascrunner.Config{
			AuthMode:  ascrunner.AuthModeWebSession,
			AscBinary: mockASC(t),
			AppleID:   "expired@example.com",
		})

		err := client.CheckWebSession(context.Background())
		if err == nil {
			t.Fatal("CheckWebSession() expected error, got nil")
		}
		if !errors.Is(err, ascrunner.ErrWebSessionExpired) {
			t.Errorf("CheckWebSession() error = %v, want ErrWebSessionExpired", err)
		}
		// A failed subprocess is also wrapped with ErrWebSessionExpired.
		if !strings.Contains(err.Error(), "run `asc web auth login") {
			t.Errorf("expected unauthenticated status, got %v", err)
		}
	})

	t.Run("wrong auth mode fails", func(t *testing.T) {
		t.Parallel()

		client := ascrunner.New(&ascrunner.Config{
			AuthMode:  ascrunner.AuthModeAPIKey,
			AscBinary: mockASC(t),
		})
		err := client.CheckWebSession(context.Background())
		if err == nil || !strings.Contains(err.Error(), "api_key") || !strings.Contains(err.Error(), "web_session") {
			t.Errorf("expected auth mode mismatch, got %v", err)
		}
	})
}

type payloadProbe struct {
	Path    string      `json:"path"`
	Mode    os.FileMode `json:"mode"`
	Payload string      `json:"payload"`
}

// Reuse the compiled test binary so each child sees the runner's actual
// arguments, allowlisted environment and staged files before cleanup.
func TestMain(m *testing.M) {
	if len(os.Args) > 1 && (strings.HasPrefix(os.Args[1], "mock-asc-") || os.Args[1] == "web") {
		os.Exit(runMockASC(os.Args[1:]))
	}
	os.Exit(m.Run())
}

func runMockASC(args []string) int {
	var err error
	switch args[0] {
	case "mock-asc-env":
		err = reportEnv()
	case "mock-asc-payload":
		if len(args) != 3 || args[1] != "--file" {
			return 2
		}
		err = reportPayload(args[2])
	case "mock-asc-redact":
		_, _ = fmt.Fprintln(os.Stderr, "failure leaking", strings.Join(args[1:], " "))
		return 2
	case "mock-asc-missing":
		_, _ = fmt.Fprintln(os.Stderr, missingDiagnostic)
		return 1
	case "mock-asc-login":
		_, _ = fmt.Fprintln(os.Stderr, expiredDiagnostic)
		return 1
	case "web":
		err = reportWebSession(args)
	default:
		return 2
	}
	if err != nil {
		_, _ = fmt.Fprintln(os.Stderr, err)
		return 1
	}
	return 0
}

func reportWebSession(args []string) error {
	id := os.Getenv("ASC_WEB_APPLE_ID")
	if !slices.Equal(args, []string{"web", "auth", "status", "--output", "json", "--apple-id", id}) {
		return errors.New("unexpected web status arguments")
	}
	if os.Getenv("ASC_NO_PROMPT") != "1" || (id != "dev@example.com" && id != "expired@example.com") {
		return errors.New("unexpected web session environment")
	}
	return json.NewEncoder(os.Stdout).Encode(map[string]bool{"authenticated": id == "dev@example.com"})
}

func reportEnv() error {
	key, err := probeFile(os.Getenv("ASC_PRIVATE_KEY_PATH"))
	if err != nil {
		return err
	}
	_, ambient := os.LookupEnv("AMBIENT_LEAK_TEST_SECRET")
	return json.NewEncoder(os.Stdout).Encode(envProbe{
		Ambient:    ambient,
		Bypass:     os.Getenv("ASC_BYPASS_KEYCHAIN"),
		Strict:     os.Getenv("ASC_STRICT_AUTH"),
		NoPrompt:   os.Getenv("ASC_NO_PROMPT"),
		Issuer:     os.Getenv("ASC_ISSUER_ID"),
		KeyID:      os.Getenv("ASC_KEY_ID"),
		KeyPath:    key.Path,
		KeyMode:    key.Mode,
		KeyMatches: key.Payload == testKey,
	})
}

func reportPayload(path string) error {
	payload, err := probeFile(path)
	if err != nil {
		return err
	}
	return json.NewEncoder(os.Stdout).Encode(payload)
}

func probeFile(path string) (payloadProbe, error) {
	info, err := os.Lstat(path)
	if err != nil {
		return payloadProbe{}, err
	}
	content, err := os.ReadFile(path)
	if err != nil {
		return payloadProbe{}, err
	}
	return payloadProbe{Path: path, Mode: info.Mode(), Payload: string(content)}, nil
}

func TestRunWithPayloadFile(t *testing.T) {
	t.Parallel()

	client := ascrunner.New(&ascrunner.Config{
		AuthMode:  ascrunner.AuthModeAPIKey,
		AscBinary: mockASC(t),
	})

	var out payloadProbe
	err := client.RunWithPayloadFile(
		context.Background(),
		[]string{"mock-asc-payload", "--file", "__PAYLOAD__"},
		"__PAYLOAD__",
		`{"name":"nightly"}`,
		&out,
	)
	if err != nil {
		t.Fatalf("RunWithPayloadFile failed: %v", err)
	}
	if filepath.Base(out.Path) != "payload.json" {
		t.Errorf("unexpected payload path %q", out.Path)
	}
	if out.Mode != 0o600 {
		t.Errorf("payload file mode = %v, want a regular file with mode 0600", out.Mode)
	}
	if out.Payload != `{"name":"nightly"}` {
		t.Errorf("payload = %s, want {\"name\":\"nightly\"}", out.Payload)
	}
	if _, err := os.Stat(out.Path); !os.IsNotExist(err) {
		t.Errorf("ephemeral payload file %q was not cleaned up", out.Path)
	}
}
