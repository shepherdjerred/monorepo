package ascrunner

import (
	"encoding/json"
	"errors"
	"fmt"
	"os/exec"
	"slices"
	"strings"
)

const (
	ascErrorSchemaVersion    = 1
	ascExitCodeNotFound      = 4
	ascErrorTypeNotFound     = "resource_not_found"
	ascErrorTypeAuthRequired = "authentication_required"
	ascErrorTypeAuthError    = "auth_error"
)

// ASCError represents a structured error emitted by asc (--error-format json)
// or an App Store Connect JSON:API error response. It wraps *CommandError so
// redacted command diagnostics remain available via errors.As.
type ASCError struct {
	Type     string
	ExitCode int
	Message  string
	Hint     string
	CmdErr   *CommandError
}

func (e *ASCError) Error() string {
	if e.CmdErr != nil {
		return e.CmdErr.Error()
	}
	if e.Message != "" {
		return fmt.Sprintf("asc error (%s, exit %d): %s", e.Type, e.ExitCode, e.Message)
	}
	return fmt.Sprintf("asc error (%s, exit %d)", e.Type, e.ExitCode)
}

// Unwrap exposes the underlying *CommandError.
func (e *ASCError) Unwrap() error {
	return e.CmdErr
}

// Is matches ErrNotFound and ErrWebSessionExpired strictly from structured error fields.
func (e *ASCError) Is(target error) bool {
	switch target {
	case ErrNotFound:
		return e.isNotFound()
	case ErrWebSessionExpired:
		return e.isSessionExpired()
	default:
		return false
	}
}

func (e *ASCError) isNotFound() bool {
	if e.Type != ascErrorTypeNotFound {
		return false
	}
	if e.ExitCode == ascExitCodeNotFound {
		return true
	}
	return e.ExitCode == 0 && e.CmdErr != nil && e.CmdErr.ExitCode == ascExitCodeNotFound
}

func (e *ASCError) isSessionExpired() bool {
	return e.Type == ascErrorTypeAuthRequired || e.Type == ascErrorTypeAuthError
}

type ascErrorEnvelope struct {
	SchemaVersion int              `json:"schema_version"`
	Error         *ascErrorPayload `json:"error"`
}

type ascErrorPayload struct {
	Type     string `json:"type"`
	ExitCode int    `json:"exit_code"`
	Message  string `json:"message"`
	Hint     string `json:"hint"`
}

type apiErrorDocument struct {
	Errors []apiErrorItem `json:"errors"`
}

type apiErrorItem struct {
	Status string `json:"status"`
	Code   string `json:"code"`
	Title  string `json:"title"`
	Detail string `json:"detail"`
}

// baseArgs prepends the root --error-format json flag before the subcommand.
func baseArgs(args []string) []string {
	out := make([]string, 0, len(args)+2)
	out = append(out, "--error-format", "json")
	out = append(out, args...)
	return out
}

func (c *Client) classifyExecError(err error, args []string, stderr string, extraSecrets ...string) error {
	exitCode := -1
	if exitErr, ok := errors.AsType[*exec.ExitError](err); ok {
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
	return classifyFailure(cmdErr, redactedStderr)
}

// classifyFailure parses a structured JSON error from stderr into an *ASCError.
// Unknown shapes and unstructured stderr return the plain *CommandError and are
// never classified as ErrNotFound or ErrWebSessionExpired.
func classifyFailure(cmdErr *CommandError, stderr string) error {
	payload := extractJSONPayload(stderr)
	if payload == "" {
		return cmdErr
	}

	var env ascErrorEnvelope
	if err := json.Unmarshal([]byte(payload), &env); err == nil &&
		env.SchemaVersion == ascErrorSchemaVersion &&
		env.Error != nil &&
		env.Error.Type != "" {
		return &ASCError{
			Type:     env.Error.Type,
			ExitCode: env.Error.ExitCode,
			Message:  env.Error.Message,
			Hint:     env.Error.Hint,
			CmdErr:   cmdErr,
		}
	}

	var apiDoc apiErrorDocument
	if err := json.Unmarshal([]byte(payload), &apiDoc); err == nil && len(apiDoc.Errors) > 0 {
		if isAllAPINotFound(apiDoc.Errors) {
			msg := apiDoc.Errors[0].Detail
			if msg == "" {
				msg = apiDoc.Errors[0].Title
			}
			return &ASCError{
				Type:     ascErrorTypeNotFound,
				ExitCode: ascExitCodeNotFound,
				Message:  msg,
				CmdErr:   cmdErr,
			}
		}
	}

	return cmdErr
}

func isAllAPINotFound(items []apiErrorItem) bool {
	for _, item := range items {
		if item.Status != "404" {
			return false
		}
		if item.Code != "NOT_FOUND" && !strings.HasPrefix(item.Code, "NOT_FOUND.") {
			return false
		}
	}
	return true
}

func extractJSONPayload(stderr string) string {
	trimmed := strings.TrimSpace(stderr)
	if trimmed == "" {
		return ""
	}
	if strings.HasPrefix(trimmed, "{") && strings.HasSuffix(trimmed, "}") && json.Valid([]byte(trimmed)) {
		return trimmed
	}

	lines := strings.Split(trimmed, "\n")
	for _, line := range slices.Backward(lines) {
		candidate := strings.TrimSpace(line)
		if candidate == "" {
			continue
		}
		if strings.HasPrefix(candidate, "{") && strings.HasSuffix(candidate, "}") && json.Valid([]byte(candidate)) {
			return candidate
		}
		return ""
	}
	return ""
}
