package errorsgo

import (
	"errors"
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

func TestResolveDSNTreatsBlankAsUnset(t *testing.T) {
	const newDSN = "https://new@logging.sjer.red/46"
	const oldDSN = "https://old@logging.sjer.red/46"
	for name, tc := range map[string]struct{ canonical, legacy, want string }{
		"neither":             {"", "", ""},
		"new only":            {newDSN, "", newDSN},
		"new blank, old set":  {"  ", oldDSN, oldDSN},
		"both blank":          {" ", "\t", ""},
		"whitespace is shorn": {" " + newDSN + "\n", oldDSN, newDSN},
	} {
		t.Run(name, func(t *testing.T) {
			got := ResolveDSNWith(func(key string) string {
				return map[string]string{"ERRORS_DSN": tc.canonical, "BUGSINK_DSN": tc.legacy}[key]
			})
			if got != tc.want {
				t.Fatalf("got %q, want %q", got, tc.want)
			}
		})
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
				StatusCode: http.StatusOK,
				Body:       io.NopCloser(strings.NewReader("{}")),
				Header:     make(http.Header),
			}, nil
		}),
	}

	err := SendMessage(t.Context(), httpClient, "http://publickey@errors.test/46", "Velero plugin failure: object.get", "production")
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

func TestSendMessageRejectsNon2xxResponses(t *testing.T) {
	for _, status := range []int{http.StatusMultipleChoices, http.StatusTooManyRequests, http.StatusInternalServerError} {
		closed := false
		httpClient := &http.Client{
			Transport: roundTripFunc(func(*http.Request) (*http.Response, error) {
				return &http.Response{
					StatusCode: status,
					Body:       closeRecorder{Reader: strings.NewReader("{}"), closed: &closed},
					Header:     make(http.Header),
				}, nil
			}),
		}
		err := SendMessage(t.Context(), httpClient, "http://publickey@errors.test/46", "object.get", "production")
		if !errors.Is(err, ErrEnvelopeRejected) {
			t.Fatalf("HTTP %d: expected ErrEnvelopeRejected, got %v", status, err)
		}
		if !closed {
			t.Fatalf("HTTP %d: response body was not closed", status)
		}
	}
}

type closeRecorder struct {
	io.Reader
	closed *bool
}

func (c closeRecorder) Close() error {
	*c.closed = true
	return nil
}
