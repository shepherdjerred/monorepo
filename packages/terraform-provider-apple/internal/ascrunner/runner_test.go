package ascrunner_test

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/shepherdjerred/monorepo/packages/terraform-provider-apple/internal/ascrunner"
)

func writeFakeScript(t *testing.T, body string) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "fake-asc")
	script := "#!/bin/sh\nset -eu\n" + body + "\n"
	if err := os.WriteFile(path, []byte(script), 0o700); err != nil {
		t.Fatalf("write fake script: %v", err)
	}
	return path
}

func TestRunAllowlistedEnvAndEphemeralKey(t *testing.T) {
	t.Setenv("AMBIENT_LEAK_TEST_SECRET", "must-not-appear-in-child")

	script := writeFakeScript(t, `
key_perm=""
key_content=""
if [ -n "${ASC_PRIVATE_KEY_PATH:-}" ] && [ -f "$ASC_PRIVATE_KEY_PATH" ]; then
  key_perm=$(ls -ld "$ASC_PRIVATE_KEY_PATH" | awk '{print $1}')
  key_content=$(cat "$ASC_PRIVATE_KEY_PATH")
fi
printf '{"ambient":"%s","bypass":"%s","strict":"%s","no_prompt":"%s","issuer":"%s","key_id":"%s","key_path":"%s","key_perm":"%s","key_content":"%s"}\n' \
  "${AMBIENT_LEAK_TEST_SECRET:-}" \
  "${ASC_BYPASS_KEYCHAIN:-}" \
  "${ASC_STRICT_AUTH:-}" \
  "${ASC_NO_PROMPT:-}" \
  "${ASC_ISSUER_ID:-}" \
  "${ASC_KEY_ID:-}" \
  "${ASC_PRIVATE_KEY_PATH:-}" \
  "$key_perm" \
  "$key_content"
`)

	client := ascrunner.New(&ascrunner.Config{
		AuthMode:   ascrunner.AuthModeAPIKey,
		AscBinary:  script,
		IssuerID:   "issuer-123",
		KeyID:      "KEYID12345",
		PrivateKey: "FAKE-P8-PRIVATE-KEY-CONTENT",
	})

	var got struct {
		Ambient    string `json:"ambient"`
		Bypass     string `json:"bypass"`
		Strict     string `json:"strict"`
		NoPrompt   string `json:"no_prompt"`
		Issuer     string `json:"issuer"`
		KeyID      string `json:"key_id"`
		KeyPath    string `json:"key_path"`
		KeyPerm    string `json:"key_perm"`
		KeyContent string `json:"key_content"`
	}
	if err := client.RunJSON(context.Background(), []string{"version"}, &got); err != nil {
		t.Fatalf("RunJSON failed: %v", err)
	}

	if got.Ambient != "" {
		t.Errorf("ambient secret leaked to child env: %q", got.Ambient)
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
	if !strings.HasPrefix(got.KeyPerm, "-rw-------") {
		t.Errorf("ephemeral key permissions = %q, want prefix -rw-------", got.KeyPerm)
	}
	if got.KeyContent != "FAKE-P8-PRIVATE-KEY-CONTENT" {
		t.Errorf("ephemeral key content = %q, want FAKE-P8-PRIVATE-KEY-CONTENT", got.KeyContent)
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

	script := writeFakeScript(t, `
echo "failure leaking $1 $2 $3" >&2
exit 2
`)

	client := ascrunner.New(&ascrunner.Config{
		AuthMode:                ascrunner.AuthModeAPIKey,
		AscBinary:               script,
		IssuerID:                "issuer-1",
		KeyID:                   "key-1",
		PrivateKey:              p8Secret,
		CloudKitManagementToken: ckToken,
	})

	_, err := client.Run(
		context.Background(),
		[]string{p8Secret, ckToken, webhookSecret},
		webhookSecret,
	)
	if err == nil {
		t.Fatal("expected error from failing script, got nil")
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
			t.Errorf("CommandError.Stderr leaked secret %q: %s", secret, cmdErr.Stderr)
		}
		if strings.Contains(cmdErr.Error(), secret) {
			t.Errorf("CommandError.Error() leaked secret %q: %s", secret, cmdErr.Error())
		}
		for _, arg := range cmdErr.Args {
			if strings.Contains(arg, secret) {
				t.Errorf("CommandError.Args leaked secret %q: %v", secret, cmdErr.Args)
			}
		}
	}

	if !strings.Contains(cmdErr.Stderr, "[REDACTED]") {
		t.Errorf("expected [REDACTED] marker in stderr, got %q", cmdErr.Stderr)
	}
}

func TestRunTypedErrorWrapping(t *testing.T) {
	t.Parallel()

	cases := map[string]struct {
		stderr  string
		wantErr error
	}{
		"404 not found": {
			stderr:  "HTTP 404 Not Found: resource missing",
			wantErr: ascrunner.ErrNotFound,
		},
		"web session expired": {
			stderr:  "Error: session expired, please run asc web auth login",
			wantErr: ascrunner.ErrWebSessionExpired,
		},
	}

	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			t.Parallel()

			script := writeFakeScript(t, "echo '"+tc.stderr+"' >&2\nexit 1")
			client := ascrunner.New(&ascrunner.Config{
				AuthMode:  ascrunner.AuthModeAPIKey,
				AscBinary: script,
			})

			_, err := client.Run(context.Background(), []string{"test"})
			if err == nil {
				t.Fatal("expected error, got nil")
			}
			if !errors.Is(err, tc.wantErr) {
				t.Errorf("error = %v, want errors.Is(_, %v) == true", err, tc.wantErr)
			}
			var cmdErr *ascrunner.CommandError
			if !errors.As(err, &cmdErr) {
				t.Errorf("expected wrapped *CommandError, got %v", err)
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

		script := writeFakeScript(t, `echo '{"authenticated":true}'`)
		client := ascrunner.New(&ascrunner.Config{
			AuthMode:  ascrunner.AuthModeWebSession,
			AscBinary: script,
			AppleID:   "dev@example.com",
		})

		if err := client.CheckWebSession(context.Background()); err != nil {
			t.Errorf("CheckWebSession() unexpected error: %v", err)
		}
	})

	t.Run("authenticated false fails with ErrWebSessionExpired", func(t *testing.T) {
		t.Parallel()

		script := writeFakeScript(t, `echo '{"authenticated":false}'`)
		client := ascrunner.New(&ascrunner.Config{
			AuthMode:  ascrunner.AuthModeWebSession,
			AscBinary: script,
			AppleID:   "dev@example.com",
		})

		err := client.CheckWebSession(context.Background())
		if err == nil {
			t.Fatal("CheckWebSession() expected error, got nil")
		}
		if !errors.Is(err, ascrunner.ErrWebSessionExpired) {
			t.Errorf("CheckWebSession() error = %v, want ErrWebSessionExpired", err)
		}
	})

	t.Run("wrong auth mode fails", func(t *testing.T) {
		t.Parallel()

		client := ascrunner.New(&ascrunner.Config{
			AuthMode: ascrunner.AuthModeAPIKey,
		})
		if err := client.CheckWebSession(context.Background()); err == nil {
			t.Fatal("CheckWebSession() in api_key mode expected error, got nil")
		}
	})
}

type payloadProbe struct {
	Path    string      `json:"path"`
	Mode    os.FileMode `json:"mode"`
	Payload string      `json:"payload"`
}

// Reuse the compiled test binary. The payload is the only file the test
// needs to stage, and the child must observe it before the runner cleans up.
func TestMain(m *testing.M) {
	if len(os.Args) > 1 && os.Args[1] == "mock-asc-payload" {
		if len(os.Args) != 4 || os.Args[2] != "--file" {
			os.Exit(2)
		}
		if err := reportPayload(os.Args[3]); err != nil {
			_, _ = fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		os.Exit(0)
	}
	os.Exit(m.Run())
}

func reportPayload(path string) error {
	info, err := os.Lstat(path)
	if err != nil {
		return err
	}
	content, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	return json.NewEncoder(os.Stdout).Encode(payloadProbe{Path: path, Mode: info.Mode(), Payload: string(content)})
}

func TestRunWithPayloadFile(t *testing.T) {
	t.Parallel()

	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}

	client := ascrunner.New(&ascrunner.Config{
		AuthMode:  ascrunner.AuthModeAPIKey,
		AscBinary: exe,
	})

	var out payloadProbe
	err = client.RunWithPayloadFile(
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
