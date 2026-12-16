package errorsgo

import (
	"io"
	"net/http"
	"strings"
	"testing"
)

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestResolveDSNPrefersCanonicalOverLegacy(t *testing.T) {
	got := ResolveDSNWith(func(k string) string {
		switch k {
		case "ERRORS_DSN":
			return "https://new@logging.sjer.red/46"
		case "BUGSINK_DSN":
			return "https://old@logging.sjer.red/46"
		default:
			return ""
		}
	})
	if got != "https://new@logging.sjer.red/46" {
		t.Fatalf("expected ERRORS_DSN, got %q", got)
	}

	fallback := ResolveDSNWith(func(k string) string {
		if k == "BUGSINK_DSN" {
			return "https://old@logging.sjer.red/46"
		}
		return ""
	})
	if fallback != "https://old@logging.sjer.red/46" {
		t.Fatalf("expected BUGSINK_DSN fallback, got %q", fallback)
	}
}

func TestParseDSNValidation(t *testing.T) {
	parsed, err := ParseDSN("https://publickey@logging.sjer.red/46")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if parsed.EnvelopeURL != "https://logging.sjer.red/api/46/envelope/" || parsed.PublicKey != "publickey" {
		t.Fatalf("unexpected parsed DSN: %+v", parsed)
	}

	for _, invalid := range []string{
		"",
		"not-a-dsn",
		"ftp://key@logging.sjer.red/46",
		"http://key:pw@logging.sjer.red/46",
		"http://key@logging.sjer.red/abc",
		"http://key@logging.sjer.red/46?extra=1",
	} {
		if _, err := ParseDSN(invalid); err == nil {
			t.Errorf("expected error for invalid DSN %q", invalid)
		}
	}
}

func TestSendMessagePostsSentryEnvelope(t *testing.T) {
	var capturedURL, capturedAuth, capturedBody string
	httpClient := &http.Client{
		Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
			capturedURL = r.URL.String()
			capturedAuth = r.Header.Get("X-Sentry-Auth")
			data, err := io.ReadAll(r.Body)
			if err != nil {
				return nil, err
			}
			capturedBody = string(data)
			return &http.Response{
				StatusCode: 200,
				Body:       io.NopCloser(strings.NewReader("{}")),
				Header:     make(http.Header),
			}, nil
		}),
	}

	err := SendMessage(httpClient, "http://publickey@errors.test/46", "Velero plugin failure: object.get", "production")
	if err != nil {
		t.Fatalf("SendMessage failed: %v", err)
	}
	if capturedURL != "http://errors.test/api/46/envelope/" {
		t.Fatalf("unexpected URL: %s", capturedURL)
	}
	if capturedAuth != "Sentry sentry_version=7, sentry_key=publickey" {
		t.Fatalf("unexpected auth header: %s", capturedAuth)
	}
	if !strings.HasPrefix(capturedBody, "{}\n{\"type\":\"event\"}\n") || !strings.Contains(capturedBody, "object.get") {
		t.Fatalf("unexpected envelope body: %s", capturedBody)
	}
}
