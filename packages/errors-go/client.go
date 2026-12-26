// Package errorsgo provides a lightweight, zero-dependency first-party Errors
// client targeting the Sentry-envelope protocol at https://logging.sjer.red
// and in-cluster errors-ingest.
package errorsgo

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strings"
)

var projectIDPattern = regexp.MustCompile(`^\d+$`)

// ErrInvalidDSN indicates a malformed Errors DSN.
var ErrInvalidDSN = errors.New("invalid errors DSN")

// ErrEnvelopeRejected indicates the Errors endpoint answered with a non-2xx status.
var ErrEnvelopeRejected = errors.New("errors envelope rejected")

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
	if err != nil || !hasPublicKeyOnly(dsn) {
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

// hasPublicKeyOnly reports whether dsn is an absolute HTTP(S) URL carrying a
// public key and no password, query or fragment.
func hasPublicKeyOnly(dsn *url.URL) bool {
	if dsn == nil || (dsn.Scheme != "http" && dsn.Scheme != "https") || dsn.Host == "" || dsn.User == nil || dsn.User.Username() == "" {
		return false
	}
	_, hasPassword := dsn.User.Password()
	return !hasPassword && dsn.RawQuery == "" && dsn.Fragment == ""
}

// FormatEnvelope wraps a serialized event JSON object in a minimal Sentry envelope.
func FormatEnvelope(eventJSON []byte) []byte {
	return append([]byte("{}\n{\"type\":\"event\"}\n"), eventJSON...)
}

// SendMessage reports a failure that has no error value.
func SendMessage(ctx context.Context, httpClient *http.Client, rawDSN, message, environment string) error {
	return Send(ctx, httpClient, rawDSN, &Event{Message: message, Environment: environment})
}

// Send posts an event to the Errors DSN with its credentials removed. A
// transport failure or a non-2xx response is an error; the latter wraps
// ErrEnvelopeRejected.
func Send(ctx context.Context, httpClient *http.Client, rawDSN string, event *Event) error {
	parsed, err := ParseDSN(rawDSN)
	if err != nil {
		return err
	}
	encoded, err := marshalEvent(event)
	if err != nil {
		return err
	}
	payload := FormatEnvelope(encoded)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, parsed.EnvelopeURL, bytes.NewReader(payload))
	if err != nil {
		return fmt.Errorf("build errors envelope request: %w", err)
	}
	req.Header.Set("Content-Type", "application/x-sentry-envelope")
	req.Header.Set("X-Sentry-Auth", "Sentry sentry_version=7, sentry_key="+parsed.PublicKey)
	resp, err := httpClient.Do(req)
	if err != nil {
		return fmt.Errorf("send errors envelope: %w", err)
	}
	closeErr := resp.Body.Close()
	if resp.StatusCode < http.StatusOK || resp.StatusCode >= http.StatusMultipleChoices {
		return fmt.Errorf("%w: HTTP %d", ErrEnvelopeRejected, resp.StatusCode)
	}
	if closeErr != nil {
		return fmt.Errorf("close errors response body: %w", closeErr)
	}
	return nil
}
