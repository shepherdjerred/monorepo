// Package errorsgo provides a lightweight, zero-dependency first-party Errors
// client targeting the Sentry-envelope protocol at https://logging.sjer.red
// and in-cluster errors-ingest.
package errorsgo

import (
	"bytes"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strings"
)

var projectIDPattern = regexp.MustCompile(`^[0-9]+$`)

// ErrInvalidDSN indicates a malformed Errors DSN.
var ErrInvalidDSN = errors.New("invalid errors DSN")

// ParsedDSN holds validated components of a Sentry-compatible Errors DSN.
type ParsedDSN struct {
	EnvelopeURL string
	PublicKey   string
	ProjectID   string
}

// ResolveDSN returns the configured Errors DSN from canonical ERRORS_DSN,
// falling back to legacy BUGSINK_DSN when unset or blank.
func ResolveDSN() string {
	return ResolveDSNWith(os.Getenv)
}

// ResolveDSNWith resolves canonical ERRORS_DSN with BUGSINK_DSN fallback via lookup.
func ResolveDSNWith(lookup func(string) string) string {
	for _, key := range []string{"ERRORS_DSN", "BUGSINK_DSN"} {
		if value := strings.TrimSpace(lookup(key)); value != "" {
			return value
		}
	}
	return ""
}

// ParseDSN strictly parses and validates a Sentry-compatible Errors DSN.
func ParseDSN(raw string) (ParsedDSN, error) {
	dsn, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || dsn == nil || (dsn.Scheme != "http" && dsn.Scheme != "https") || dsn.Host == "" || dsn.User == nil || dsn.User.Username() == "" {
		return ParsedDSN{}, ErrInvalidDSN
	}
	if _, hasPassword := dsn.User.Password(); hasPassword || dsn.RawQuery != "" || dsn.Fragment != "" {
		return ParsedDSN{}, ErrInvalidDSN
	}
	projectID := strings.TrimPrefix(dsn.Path, "/")
	if !projectIDPattern.MatchString(projectID) {
		return ParsedDSN{}, ErrInvalidDSN
	}
	key := dsn.User.Username()
	dsn.User = nil
	dsn.Path = "/api/" + projectID + "/envelope/"
	dsn.RawPath = ""
	return ParsedDSN{
		EnvelopeURL: dsn.String(),
		PublicKey:   key,
		ProjectID:   projectID,
	}, nil
}

// FormatEnvelope wraps a serialized event JSON object in a minimal Sentry envelope.
func FormatEnvelope(eventJSON []byte) []byte {
	return append([]byte("{}\n{\"type\":\"event\"}\n"), eventJSON...)
}

// SendMessage posts a fixed, privacy-safe message event to the parsed Errors DSN.
func SendMessage(httpClient *http.Client, rawDSN, message, environment string) error {
	parsed, err := ParseDSN(rawDSN)
	if err != nil {
		return err
	}
	if environment == "" {
		environment = "production"
	}
	event, err := json.Marshal(map[string]any{
		"message":     message,
		"level":       "error",
		"platform":    "go",
		"environment": environment,
	})
	if err != nil {
		return err
	}
	payload := FormatEnvelope(event)
	req, err := http.NewRequest(http.MethodPost, parsed.EnvelopeURL, bytes.NewReader(payload))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/x-sentry-envelope")
	req.Header.Set("X-Sentry-Auth", "Sentry sentry_version=7, sentry_key="+parsed.PublicKey)
	resp, err := httpClient.Do(req)
	if err != nil {
		return err
	}
	_ = resp.Body.Close()
	return nil
}
