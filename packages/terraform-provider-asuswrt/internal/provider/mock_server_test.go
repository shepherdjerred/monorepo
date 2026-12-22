package provider_test

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
)

// mockRouter simulates an Asuswrt-Merlin router HTTP API for acceptance tests.
type mockRouter struct {
	mu       sync.Mutex
	nvram    map[string]string
	services []string
}

func newMockRouter() *mockRouter {
	return &mockRouter{
		nvram: make(map[string]string),
	}
}

func (m *mockRouter) handler(t *testing.T) http.Handler {
	t.Helper()
	mux := http.NewServeMux()

	mux.HandleFunc("POST /login.cgi", func(w http.ResponseWriter, r *http.Request) {
		if !parseLimitedTestForm(t, w, r) {
			return
		}

		auth := r.PostForm.Get("login_authorization")
		if auth == "" {
			writeTestJSON(t, w, map[string]string{"error_status": "2"})
			return
		}
		writeTestJSON(t, w, map[string]string{"asus_token": "mock-token"})
	})

	mux.HandleFunc("POST /appGet.cgi", func(w http.ResponseWriter, r *http.Request) {
		cookie, err := r.Cookie("asus_token")
		if err != nil || cookie.Value != "mock-token" {
			writeTestJSON(t, w, map[string]string{"error_status": "2"})
			return
		}
		if !parseLimitedTestForm(t, w, r) {
			return
		}

		hook := r.PostForm.Get("hook")
		result := map[string]string{}
		m.mu.Lock()
		for _, h := range strings.Split(hook, ";") {
			h = strings.TrimSpace(h)
			if strings.HasPrefix(h, "nvram_get(") && strings.HasSuffix(h, ")") {
				key := h[len("nvram_get(") : len(h)-1]
				result[key] = m.nvram[key] // returns "" for missing keys, which is correct
			}
		}
		m.mu.Unlock()
		writeTestJSON(t, w, result)
	})

	mux.HandleFunc("POST /apply.cgi", func(w http.ResponseWriter, r *http.Request) {
		cookie, err := r.Cookie("asus_token")
		if err != nil || cookie.Value != "mock-token" {
			writeTestJSON(t, w, map[string]string{"error_status": "2"})
			return
		}
		if !parseLimitedTestForm(t, w, r) {
			return
		}
		m.mu.Lock()
		if svc := r.PostForm.Get("rc_service"); svc != "" {
			m.services = append(m.services, svc)
		}
		for k, vals := range r.PostForm {
			if k == "action_mode" || k == "rc_service" {
				continue
			}

			value := vals[0]
			if k == "dhcp_staticlist" || k == "vts_rulelist" {
				value = encodePackedListForRead(value)
			}

			m.nvram[k] = value
		}
		m.mu.Unlock()
		writeTestJSON(t, w, map[string]string{"modify": "1"})
	})

	return mux
}

// appGet.cgi HTML-encodes the literal delimiters accepted by apply.cgi. It
// also escapes a submitted '&', which is the behavior that turns an incorrect
// write-side "&#60" into the unreadable "&#38#60" and makes this mock an
// independent oracle for the provider boundary.
func encodePackedListForRead(value string) string {
	return strings.NewReplacer(
		"&", "&#38",
		"<", "&#60",
		">", "&#62",
	).Replace(value)
}

func parseLimitedTestForm(t *testing.T, w http.ResponseWriter, r *http.Request) bool {
	t.Helper()

	r.Body = http.MaxBytesReader(w, r.Body, 1<<20)
	if err := r.ParseForm(); err != nil {
		http.Error(w, "invalid form", http.StatusBadRequest)
		t.Errorf("parsing form: %v", err)
		return false
	}

	return true
}

func writeTestJSON(t *testing.T, w http.ResponseWriter, v any) {
	t.Helper()
	w.Header().Set("Content-Type", "application/json")
	if err := json.NewEncoder(w).Encode(v); err != nil {
		t.Fatalf("encoding JSON: %v", err)
	}
}

func startMockServer(t *testing.T, router *mockRouter) *httptest.Server {
	t.Helper()
	server := httptest.NewServer(router.handler(t))
	t.Cleanup(server.Close)
	return server
}

func providerConfig(serverURL string) string {
	u, _ := url.Parse(serverURL)
	return `
provider "asuswrt" {
  host     = "` + u.Hostname() + `"
  username = "admin"
  password = "password"
  port     = ` + u.Port() + `
}
`
}
