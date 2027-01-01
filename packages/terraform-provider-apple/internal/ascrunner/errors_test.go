package ascrunner_test

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"

	"github.com/shepherdjerred/monorepo/packages/terraform-provider-apple/internal/ascrunner"
)

func writeStderrFixture(t *testing.T, stderr string) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "stderr.txt")
	if err := os.WriteFile(path, []byte(stderr+"\n"), 0o600); err != nil {
		t.Fatalf("write stderr fixture: %v", err)
	}
	return path
}

func TestRunPassesErrorFormatJSON(t *testing.T) {
	t.Parallel()

	client := ascrunner.New(&ascrunner.Config{
		AuthMode:  ascrunner.AuthModeAPIKey,
		AscBinary: mockASC(t),
	})

	out, err := client.Run(context.Background(), []string{"mock-asc-echo-args", "apps", "get", "--id", "123"})
	if err != nil {
		t.Fatalf("Run failed: %v", err)
	}
	got := strings.TrimSpace(string(out))
	want := "--error-format json mock-asc-echo-args apps get --id 123"
	if got != want {
		t.Errorf("argv = %q, want %q", got, want)
	}
}

func TestRunStructuredErrorClassification(t *testing.T) {
	t.Parallel()

	cases := map[string]struct {
		exitCode    int
		stderr      string
		wantErr     error
		wantASCType string
		wantASCExit int
	}{
		"asc v1 resource_not_found exit 4": {
			exitCode:    4,
			stderr:      `{"schema_version":1,"error":{"type":"resource_not_found","exit_code":4,"message":"The specified resource does not exist","hint":"Verify the resource ID."}}`,
			wantErr:     ascrunner.ErrNotFound,
			wantASCType: "resource_not_found",
			wantASCExit: 4,
		},
		"asc v1 resource_not_found after warning line": {
			exitCode:    4,
			stderr:      "warning: retrying request\n{\"schema_version\":1,\"error\":{\"type\":\"resource_not_found\",\"exit_code\":4,\"message\":\"resource missing\"}}",
			wantErr:     ascrunner.ErrNotFound,
			wantASCType: "resource_not_found",
			wantASCExit: 4,
		},
		"app store connect json api 404 NOT_FOUND": {
			exitCode:    4,
			stderr:      `{"errors":[{"status":"404","code":"NOT_FOUND","title":"The specified resource does not exist","detail":"There is no resource of type 'bundleIds' with id 'ABC'"}]}`,
			wantErr:     ascrunner.ErrNotFound,
			wantASCType: "resource_not_found",
			wantASCExit: 4,
		},
		"app store connect json api 404 NOT_FOUND subcode": {
			exitCode:    1,
			stderr:      `{"errors":[{"status":"404","code":"NOT_FOUND.RESOURCE","title":"Not Found","detail":"missing"}]}`,
			wantErr:     ascrunner.ErrNotFound,
			wantASCType: "resource_not_found",
			wantASCExit: 4,
		},
		"asc v1 authentication_required": {
			exitCode:    3,
			stderr:      `{"schema_version":1,"error":{"type":"authentication_required","exit_code":3,"message":"Authentication or authorization failed.","hint":"Run asc web auth login"}}`,
			wantErr:     ascrunner.ErrWebSessionExpired,
			wantASCType: "authentication_required",
			wantASCExit: 3,
		},
		"asc v1 auth_error": {
			exitCode:    3,
			stderr:      `{"schema_version":1,"error":{"type":"auth_error","exit_code":3,"message":"session expired"}}`,
			wantErr:     ascrunner.ErrWebSessionExpired,
			wantASCType: "auth_error",
			wantASCExit: 3,
		},
		"plain text HTTP 404 is not classified as ErrNotFound": {
			exitCode: 1,
			stderr:   "HTTP 404 Not Found: resource missing",
		},
		"shell command not found is not classified as ErrNotFound": {
			exitCode: 127,
			stderr:   "sh: asc: command not found",
		},
		"missing local file does not exist is not classified as ErrNotFound": {
			exitCode: 1,
			stderr:   "open /tmp/auth.p8: file does not exist",
		},
		"plain text parent not found is not classified as ErrNotFound": {
			exitCode: 1,
			stderr:   "Error: team not found",
		},
		"request id containing 404 is not classified as ErrNotFound": {
			exitCode: 1,
			stderr:   "request_id=req-404123: upstream gateway timeout",
		},
		"html 404 page is not classified as ErrNotFound": {
			exitCode: 1,
			stderr:   "<html><body><h1>404 Not Found</h1></body></html>",
		},
		"plain text session expired is not classified as ErrWebSessionExpired": {
			exitCode: 1,
			stderr:   "Error: session expired, please run asc web auth login",
		},
		"asc v1 file_not_found is not classified as ErrNotFound": {
			exitCode:    1,
			stderr:      `{"schema_version":1,"error":{"type":"file_not_found","exit_code":1,"message":"private key file does not exist"}}`,
			wantASCType: "file_not_found",
			wantASCExit: 1,
		},
		"asc v1 validation mentioning not found is not classified as ErrNotFound": {
			exitCode:    2,
			stderr:      `{"schema_version":1,"error":{"type":"validation","exit_code":2,"message":"app not found"}}`,
			wantASCType: "validation",
			wantASCExit: 2,
		},
		"asc v1 internal_error mentioning 404 is not classified as ErrNotFound": {
			exitCode:    1,
			stderr:      `{"schema_version":1,"error":{"type":"internal_error","exit_code":1,"message":"HTTP 500: upstream returned 404 not found"}}`,
			wantASCType: "internal_error",
			wantASCExit: 1,
		},
		"asc v1 resource_not_found with wrong exit code 1 is not classified as ErrNotFound": {
			exitCode:    1,
			stderr:      `{"schema_version":1,"error":{"type":"resource_not_found","exit_code":1,"message":"not found"}}`,
			wantASCType: "resource_not_found",
			wantASCExit: 1,
		},
		"asc unsupported schema_version 2 is not classified as ErrNotFound": {
			exitCode: 4,
			stderr:   `{"schema_version":2,"error":{"type":"resource_not_found","exit_code":4,"message":"not found"}}`,
		},
		"app store connect json api 400 mentioning not found is not ErrNotFound": {
			exitCode: 1,
			stderr:   `{"errors":[{"status":"400","code":"PARAMETER_ERROR.INVALID","detail":"bundle id not found"}]}`,
		},
		"app store connect json api 403 mentioning not found is not ErrNotFound": {
			exitCode: 1,
			stderr:   `{"errors":[{"status":"403","code":"FORBIDDEN_ERROR","detail":"resource not found"}]}`,
		},
		"app store connect json api 500 mentioning 404 is not ErrNotFound": {
			exitCode: 1,
			stderr:   `{"errors":[{"status":"500","code":"UNEXPECTED_ERROR","detail":"404 from upstream"}]}`,
		},
	}

	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			t.Parallel()

			stderrFile := writeStderrFixture(t, tc.stderr)
			client := ascrunner.New(&ascrunner.Config{
				AuthMode:  ascrunner.AuthModeAPIKey,
				AscBinary: mockASC(t),
			})

			_, err := client.Run(context.Background(), []string{"mock-asc-stderr", "--file", stderrFile, "--exit", strconv.Itoa(tc.exitCode)})
			if err == nil {
				t.Fatal("expected error, got nil")
			}

			if cmdErr, ok := errors.AsType[*ascrunner.CommandError](err); !ok {
				t.Errorf("expected wrapped *CommandError, got %T (%v)", err, err)
			} else if cmdErr.ExitCode != tc.exitCode {
				t.Errorf("CommandError.ExitCode = %d, want %d", cmdErr.ExitCode, tc.exitCode)
			}

			if tc.wantErr != nil {
				if !errors.Is(err, tc.wantErr) {
					t.Errorf("error = %v, want errors.Is(_, %v) == true", err, tc.wantErr)
				}
			} else {
				if errors.Is(err, ascrunner.ErrNotFound) {
					t.Errorf("error = %v, must NOT match ErrNotFound", err)
				}
				if errors.Is(err, ascrunner.ErrWebSessionExpired) {
					t.Errorf("error = %v, must NOT match ErrWebSessionExpired", err)
				}
			}

			var ascErr *ascrunner.ASCError
			gotASC := errors.As(err, &ascErr)
			if tc.wantASCType != "" {
				if !gotASC {
					t.Fatalf("expected *ASCError, got %T (%v)", err, err)
				}
				if ascErr.Type != tc.wantASCType {
					t.Errorf("ASCError.Type = %q, want %q", ascErr.Type, tc.wantASCType)
				}
				if ascErr.ExitCode != tc.wantASCExit {
					t.Errorf("ASCError.ExitCode = %d, want %d", ascErr.ExitCode, tc.wantASCExit)
				}
			} else if gotASC {
				t.Errorf("expected plain *CommandError without *ASCError, got %+v", ascErr)
			}
		})
	}
}

func TestRunMissingBinaryNotClassifiedAsNotFound(t *testing.T) {
	t.Parallel()

	client := ascrunner.New(&ascrunner.Config{
		AuthMode:  ascrunner.AuthModeAPIKey,
		AscBinary: filepath.Join(t.TempDir(), "does-not-exist-asc"),
	})

	_, err := client.Run(context.Background(), []string{"apps", "list"})
	if err == nil {
		t.Fatal("expected error for missing binary, got nil")
	}
	if errors.Is(err, ascrunner.ErrNotFound) {
		t.Errorf("missing binary error must NOT match ErrNotFound: %v", err)
	}
	var cmdErr *ascrunner.CommandError
	if !errors.As(err, &cmdErr) {
		t.Fatalf("expected *CommandError, got %T (%v)", err, err)
	}
	if cmdErr.ExitCode != -1 {
		t.Errorf("ExitCode = %d, want -1", cmdErr.ExitCode)
	}
}

func TestRunWithStdinUsesSharedClassifier(t *testing.T) {
	t.Parallel()

	cases := map[string]struct {
		exitCode int
		stderr   string
		wantErr  error
	}{
		"structured 404 maps to ErrNotFound": {
			exitCode: 4,
			stderr:   `{"schema_version":1,"error":{"type":"resource_not_found","exit_code":4,"message":"workflow missing"}}`,
			wantErr:  ascrunner.ErrNotFound,
		},
		"structured auth failure maps to ErrWebSessionExpired": {
			exitCode: 3,
			stderr:   `{"schema_version":1,"error":{"type":"authentication_required","exit_code":3,"message":"session expired"}}`,
			wantErr:  ascrunner.ErrWebSessionExpired,
		},
		"plain text does not exist does not map to ErrNotFound": {
			exitCode: 1,
			stderr:   "open payload: file does not exist",
		},
	}

	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			t.Parallel()

			stderrFile := writeStderrFixture(t, tc.stderr)
			client := ascrunner.New(&ascrunner.Config{
				AuthMode:  ascrunner.AuthModeWebSession,
				AscBinary: mockASC(t),
				AppleID:   "dev@example.com",
			})

			_, err := client.SetWorkflowEnvVar(context.Background(), stderrFile, strconv.Itoa(tc.exitCode), &ascrunner.WorkflowCIEnvVar{
				Name:     "API_KEY",
				Value:    "secret-val",
				IsSecret: true,
			})
			if err == nil {
				t.Fatal("expected error, got nil")
			}
			if tc.wantErr != nil {
				if !errors.Is(err, tc.wantErr) {
					t.Errorf("error = %v, want errors.Is(_, %v) == true", err, tc.wantErr)
				}
			} else if errors.Is(err, ascrunner.ErrNotFound) || errors.Is(err, ascrunner.ErrWebSessionExpired) {
				t.Errorf("error = %v, must NOT match ErrNotFound or ErrWebSessionExpired", err)
			}
		})
	}
}
