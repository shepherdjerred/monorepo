package xcwebhook_test

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"regexp"
	"strings"
	"sync"
	"testing"

	"github.com/shepherdjerred/monorepo/packages/terraform-provider-apple/internal/xcwebhook"
)

type staticSessionExporter struct {
	bundle []byte
	err    error
}

func (s staticSessionExporter) ExportWebSessionBundle(_ context.Context) ([]byte, error) {
	if s.err != nil {
		return nil, s.err
	}
	return s.bundle, nil
}

func testSessionBundle() []byte {
	return []byte(`{"cookies":[{"name":"myacinfo","value":"test-cookie-value","domain":"127.0.0.1","path":"/"}]}`)
}

func TestListAppleWebhookDestinations(t *testing.T) {
	t.Parallel()

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/teams/public-provider/products/prod-1/webhooks" {
			http.NotFound(w, r)
			return
		}
		_, _ = w.Write([]byte(`[{"id":"hook-1","content":{"name":"Build events","url":"https://hooks.example.com/build"}}]`))
	}))
	defer srv.Close()
	client := xcwebhook.New(srv.URL, "public-provider", staticSessionExporter{bundle: testSessionBundle()})
	hook, err := client.Get(t.Context(), "prod-1", "hook-1")
	if err != nil {
		t.Fatal(err)
	}
	want := xcwebhook.Webhook{ID: "hook-1", Name: "Build events", URL: "https://hooks.example.com/build", Enabled: true}
	if *hook != want {
		t.Fatalf("Get returned %+v, want %+v", *hook, want)
	}
	if _, err := client.Get(t.Context(), "missing-product", "hook-1"); err == nil || errors.Is(err, xcwebhook.ErrNotFound) {
		t.Fatalf("collection failure must not be interpreted as a missing webhook: %v", err)
	}
}

func TestClientCRUDAndAuthHeaders(t *testing.T) {
	t.Parallel()

	var (
		mu            sync.Mutex
		webhooks      = make(map[string]xcwebhook.Webhook)
		sawCookie     bool
		sawXMLHTTPReq bool
		requestCount  int
	)

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		requestCount++

		if c, err := r.Cookie("myacinfo"); err == nil && c.Value == "test-cookie-value" {
			sawCookie = true
		}
		if r.Header.Get("X-Requested-With") == "XMLHttpRequest" {
			sawXMLHTTPReq = true
		}

		const basePrefix = "/teams/TEAM123456/products/prod-1/webhooks"
		switch {
		case r.URL.Path == basePrefix && r.Method == http.MethodGet:
			list := make([]xcwebhook.Webhook, 0, len(webhooks))
			for _, wh := range webhooks {
				list = append(list, wh)
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"webhooks": list})
		case strings.HasPrefix(r.URL.Path, basePrefix+"/") && r.Method == http.MethodPut:
			id := strings.TrimPrefix(r.URL.Path, basePrefix+"/")
			var content map[string]string
			if err := json.NewDecoder(r.Body).Decode(&content); err != nil || len(content) != 2 || content["name"] == "" || content["url"] == "" {
				http.Error(w, "expected only name and url", http.StatusBadRequest)
				return
			}
			webhooks[id] = xcwebhook.Webhook{ID: id, Name: content["name"], URL: content["url"], Enabled: true}
			_ = json.NewEncoder(w).Encode(map[string]any{"id": id, "content": content})
		case strings.HasPrefix(r.URL.Path, basePrefix+"/") && r.Method == http.MethodDelete:
			id := strings.TrimPrefix(r.URL.Path, basePrefix+"/")
			if _, ok := webhooks[id]; !ok {
				http.NotFound(w, r)
				return
			}
			delete(webhooks, id)
			w.WriteHeader(http.StatusNoContent)
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	client := xcwebhook.New(srv.URL, "TEAM123456", staticSessionExporter{bundle: testSessionBundle()})
	ctx := context.Background()

	// Create.
	created, err := client.Create(ctx, "prod-1", &xcwebhook.Webhook{
		Name:    "Build Hook",
		URL:     "https://hooks.example.com/ci/secret-token-123",
		Enabled: true,
	})
	if err != nil {
		t.Fatalf("Create failed: %v", err)
	}
	if !regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`).MatchString(created.ID) {
		t.Fatalf("created.ID = %q, want a UUIDv4", created.ID)
	}

	// List.
	listed, err := client.List(ctx, "prod-1")
	if err != nil {
		t.Fatalf("List failed: %v", err)
	}
	if len(listed) != 1 || listed[0] != *created {
		t.Fatal("List did not return the single created webhook")
	}

	// Get.
	got, err := client.Get(ctx, "prod-1", created.ID)
	if err != nil {
		t.Fatalf("Get failed: %v", err)
	}
	if got.Name != "Build Hook" || got.URL != "https://hooks.example.com/ci/secret-token-123" || !got.Enabled {
		t.Errorf("Get returned unexpected webhook: %+v", got)
	}

	// Update.
	updated, err := client.Update(ctx, "prod-1", created.ID, &xcwebhook.Webhook{
		Name:    "Build Hook Updated",
		URL:     "https://hooks.example.com/ci/secret-token-456",
		Enabled: true,
	})
	if err != nil {
		t.Fatalf("Update failed: %v", err)
	}
	if updated.ID != created.ID || updated.Name != "Build Hook Updated" || updated.URL != "https://hooks.example.com/ci/secret-token-456" || !updated.Enabled {
		t.Error("Update returned an unexpected webhook")
	}

	// Delete.
	if err := client.Delete(ctx, "prod-1", created.ID); err != nil {
		t.Fatalf("Delete failed: %v", err)
	}

	// Delete on already-deleted returns ErrNotFound (HTTP 404).
	if err := client.Delete(ctx, "prod-1", created.ID); !errors.Is(err, xcwebhook.ErrNotFound) {
		t.Errorf("Delete missing webhook err = %v, want ErrNotFound", err)
	}

	// Get on deleted returns ErrNotFound.
	if _, err := client.Get(ctx, "prod-1", created.ID); !errors.Is(err, xcwebhook.ErrNotFound) {
		t.Errorf("Get missing webhook err = %v, want ErrNotFound", err)
	}

	mu.Lock()
	defer mu.Unlock()
	if !sawCookie {
		t.Error("expected test server to receive myacinfo cookie from SessionExporter")
	}
	if !sawXMLHTTPReq {
		t.Error("expected test server to receive X-Requested-With: XMLHttpRequest header")
	}
	if requestCount == 0 {
		t.Error("expected test server to receive HTTP requests")
	}
}

func TestClientRejectsDisabledWebhookBeforeWrite(t *testing.T) {
	t.Parallel()

	srv := httptest.NewServer(http.HandlerFunc(func(_ http.ResponseWriter, _ *http.Request) {
		t.Error("disabled webhook should never be registered")
	}))
	defer srv.Close()

	client := xcwebhook.New(srv.URL, "TEAM123456", staticSessionExporter{bundle: testSessionBundle()})
	in := &xcwebhook.Webhook{Name: "Build events", URL: "https://hooks.example.com/build", Enabled: false}
	if _, err := client.Create(t.Context(), "prod-1", in); err == nil || !strings.Contains(err.Error(), "disabled webhooks") {
		t.Fatalf("unexpected disabled Create error: %v", err)
	}
	if _, err := client.Update(t.Context(), "prod-1", "hook-1", in); err == nil || !strings.Contains(err.Error(), "disabled webhooks") {
		t.Fatalf("unexpected disabled Update error: %v", err)
	}
}

func TestClientRedactsSensitiveURLOnHTTP500(t *testing.T) {
	t.Parallel()

	const secretURL = "https://hooks.example.com/ci/unguessable-secret-token-xyz"
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusInternalServerError)
		_, _ = w.Write([]byte("downstream failure delivering to " + secretURL))
	}))
	defer srv.Close()

	client := xcwebhook.New(srv.URL, "TEAM123456", staticSessionExporter{bundle: testSessionBundle()})
	_, err := client.Create(context.Background(), "prod-1", &xcwebhook.Webhook{
		Name:    "Broken Hook",
		URL:     secretURL,
		Enabled: true,
	})
	if err == nil {
		t.Fatal("expected error on HTTP 500")
	}
	if strings.Contains(err.Error(), secretURL) {
		t.Errorf("error leaked sensitive webhook URL: %s", err.Error())
	}
	if !strings.Contains(err.Error(), "[REDACTED]") {
		t.Errorf("expected [REDACTED] placeholder in error, got: %s", err.Error())
	}
}

func TestClientStrictSchemaChecks(t *testing.T) {
	t.Parallel()

	t.Run("malformed JSON returns schema error", func(t *testing.T) {
		t.Parallel()

		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(`{not-valid-json`))
		}))
		defer srv.Close()

		client := xcwebhook.New(srv.URL, "TEAM123456", staticSessionExporter{bundle: testSessionBundle()})
		_, err := client.List(context.Background(), "prod-1")
		if err == nil {
			t.Fatal("expected decode error for malformed JSON")
		}
		if !strings.Contains(err.Error(), "API schema may have changed") {
			t.Errorf("expected schema drift hint in error, got: %s", err.Error())
		}
	})

	t.Run("empty id on create returns schema error", func(t *testing.T) {
		t.Parallel()

		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(`{"content":{"name":"Hook","url":"https://example.com"}}`))
		}))
		defer srv.Close()

		client := xcwebhook.New(srv.URL, "TEAM123456", staticSessionExporter{bundle: testSessionBundle()})
		_, err := client.Create(context.Background(), "prod-1", &xcwebhook.Webhook{
			Name:    "Hook",
			URL:     "https://example.com",
			Enabled: true,
		})
		if err == nil {
			t.Fatal("expected error for empty id on create")
		}
		if !strings.Contains(err.Error(), "empty id") {
			t.Errorf("expected empty id error, got: %s", err.Error())
		}
	})

	for name, body := range map[string]string{
		"unexpected id": `{"id":"other","content":{"name":"Hook","url":"https://example.com"}}`,
		"flat content":  `{"id":"hook-1","name":"Hook","url":"https://example.com"}`,
		"missing url":   `{"id":"hook-1","content":{"name":"Hook"}}`,
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				_, _ = w.Write([]byte(body))
			}))
			defer srv.Close()
			client := xcwebhook.New(srv.URL, "TEAM123456", staticSessionExporter{bundle: testSessionBundle()})
			in := &xcwebhook.Webhook{Name: "Hook", URL: "https://example.com", Enabled: true}
			if _, err := client.Update(t.Context(), "prod-1", "hook-1", in); err == nil {
				t.Error("Update accepted a malformed destination")
			}
		})
	}
}
