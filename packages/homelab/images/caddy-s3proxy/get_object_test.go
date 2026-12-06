package caddys3proxy

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/aws/aws-sdk-go/aws"
	"github.com/aws/aws-sdk-go/aws/credentials"
	"github.com/aws/aws-sdk-go/aws/session"
	"github.com/aws/aws-sdk-go/service/s3"
	caddy "github.com/caddyserver/caddy/v2"
	"github.com/caddyserver/caddy/v2/modules/caddyhttp"
	"go.uber.org/zap"
	"go.uber.org/zap/zaptest/observer"
)

func TestConditionalResponse(t *testing.T) {
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("ETag", "\"cached\"")
		w.Header().Set("Cache-Control", "public, max-age=60")
		w.WriteHeader(http.StatusNotModified)
	}))
	defer backend.Close()
	sess := session.Must(session.NewSession(&aws.Config{Endpoint: aws.String(backend.URL), Region: aws.String("test"), S3ForcePathStyle: aws.Bool(true), Credentials: credentials.AnonymousCredentials}))
	for _, method := range []string{http.MethodGet, http.MethodHead} {
		for _, path := range []string{"/robots.txt", "/"} {
			t.Run(method+path, func(t *testing.T) {
				core, logs := observer.New(zap.DebugLevel)
				proxy := S3Proxy{Bucket: "test", client: s3.New(sess), log: zap.New(core), IndexNames: []string{"index.html"}}
				req := httptest.NewRequest(method, path, nil)
				req = req.WithContext(context.WithValue(req.Context(), caddy.ReplacerCtxKey, caddy.NewReplacer()))
				req.Header.Set("If-None-Match", "\"cached\"")
				writer := httptest.NewRecorder()
				err := proxy.ServeHTTP(writer, req, caddyhttp.HandlerFunc(func(http.ResponseWriter, *http.Request) error { t.Fatal("unexpected next handler"); return nil }))
				if err != nil || writer.Code != http.StatusNotModified || writer.Body.Len() != 0 || logs.FilterLevelExact(zap.ErrorLevel).Len() != 0 {
					t.Fatalf("status=%d bytes=%d err=%v errorLogs=%v", writer.Code, writer.Body.Len(), err, logs.All())
				}
				if writer.Header().Get("ETag") != "\"cached\"" || writer.Header().Get("Cache-Control") != "public, max-age=60" {
					t.Fatalf("conditional response lost cache validators: %v", writer.Header())
				}
			})
		}
	}
}

// Exercise real HTTP framing: a recorder does not expose chunked responses
// that lose their length while passing through the public serving stack.
func TestArchiveResponseLength(t *testing.T) {
	for _, partial := range []bool{false, true} {
		name := "full"
		payload := strings.Repeat("archive", 1024)
		status := http.StatusOK
		var contentRange *string
		if partial {
			name = "range"
			payload = payload[:16]
			status = http.StatusPartialContent
			contentRange = aws.String("bytes 0-15/7168")
		}
		t.Run(name, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				obj := &s3.GetObjectOutput{
					Body:          io.NopCloser(strings.NewReader(payload)),
					ContentLength: aws.Int64(int64(len(payload))),
					ContentRange:  contentRange,
					Metadata:      map[string]*string{"Content-Length": aws.String("99999")},
				}
				if err := (S3Proxy{}).writeResponseFromGetObject(w, obj); err != nil {
					t.Errorf("stream response: %v", err)
				}
			}))
			defer server.Close()
			response, err := http.Get(server.URL)
			if err != nil {
				t.Fatal(err)
			}
			defer response.Body.Close()
			body, err := io.ReadAll(response.Body)
			if err != nil {
				t.Fatal(err)
			}
			if response.StatusCode != status || response.ContentLength != int64(len(payload)) || string(body) != payload {
				t.Fatalf("status=%d length=%d bytes=%d", response.StatusCode, response.ContentLength, len(body))
			}
			if partial && response.Header.Get("Content-Range") != *contentRange {
				t.Fatal("missing or incorrect Content-Range")
			}
		})
	}
}

func TestMissingDirectoryServes404Page(t *testing.T) {
	const errorPageBody = "<!doctype html><h1>Not Found</h1>"
	const noSuchKeyXML = `<?xml version="1.0" encoding="UTF-8"?><Error><Code>NoSuchKey</Code><Message>The specified key does not exist.</Message></Error>`

	newProxy := func(t *testing.T, handler http.HandlerFunc, indexNames []string, errorPages map[int]string) (S3Proxy, *observer.ObservedLogs, func()) {
		t.Helper()
		backend := httptest.NewServer(handler)
		sess := session.Must(session.NewSession(&aws.Config{
			Endpoint:         aws.String(backend.URL),
			Region:           aws.String("test"),
			S3ForcePathStyle: aws.Bool(true),
			Credentials:      credentials.AnonymousCredentials,
		}))
		core, logs := observer.New(zap.DebugLevel)
		proxy := S3Proxy{
			Bucket:     "test",
			client:     s3.New(sess),
			log:        zap.New(core),
			IndexNames: indexNames,
			ErrorPages: errorPages,
		}
		return proxy, logs, backend.Close
	}

	s3Handler := func(errorPageContentType string, serveErrorPage bool) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			if serveErrorPage && r.URL.Path == "/test/404.html" {
				if errorPageContentType != "" {
					w.Header().Set("Content-Type", errorPageContentType)
				}
				w.Header().Set("Content-Length", "33")
				w.WriteHeader(http.StatusOK)
				if r.Method != http.MethodHead {
					_, _ = io.WriteString(w, errorPageBody)
				}
				return
			}
			w.Header().Set("Content-Type", "application/xml")
			w.WriteHeader(http.StatusNotFound)
			if r.Method != http.MethodHead {
				_, _ = io.WriteString(w, noSuchKeyXML)
			}
		}
	}

	runRequest := func(t *testing.T, proxy S3Proxy, method, path string) *httptest.ResponseRecorder {
		t.Helper()
		req := httptest.NewRequest(method, path, nil)
		req = req.WithContext(context.WithValue(req.Context(), caddy.ReplacerCtxKey, caddy.NewReplacer()))
		writer := httptest.NewRecorder()
		_ = proxy.ServeHTTP(writer, req, caddyhttp.HandlerFunc(func(http.ResponseWriter, *http.Request) error {
			t.Fatal("unexpected next handler")
			return nil
		}))
		return writer
	}

	t.Run("GET /missing/ serves 404 page with Content-Type", func(t *testing.T) {
		proxy, logs, cleanup := newProxy(t, s3Handler("text/html; charset=utf-8", true), []string{"index.html"}, map[int]string{404: "404.html"})
		defer cleanup()

		writer := runRequest(t, proxy, http.MethodGet, "/missing/")
		if writer.Code != http.StatusNotFound {
			t.Fatalf("status=%d want=%d", writer.Code, http.StatusNotFound)
		}
		if got := writer.Body.String(); got != errorPageBody {
			t.Fatalf("body=%q want=%q", got, errorPageBody)
		}
		if got := writer.Header().Get("Content-Type"); !strings.HasPrefix(got, "text/html") {
			t.Fatalf("Content-Type=%q want text/html prefix", got)
		}
		if got := writer.Header().Get("Content-Length"); got != "33" {
			t.Fatalf("Content-Length=%q want 33", got)
		}
		if logs.FilterLevelExact(zap.WarnLevel).Len() != 0 {
			t.Fatalf("unexpected warn logs on missing index: %v", logs.All())
		}
	})

	t.Run("HEAD /missing/ serves 404 with empty body", func(t *testing.T) {
		proxy, logs, cleanup := newProxy(t, s3Handler("text/html; charset=utf-8", true), []string{"index.html"}, map[int]string{404: "404.html"})
		defer cleanup()

		writer := runRequest(t, proxy, http.MethodHead, "/missing/")
		if writer.Code != http.StatusNotFound {
			t.Fatalf("status=%d want=%d", writer.Code, http.StatusNotFound)
		}
		if writer.Body.Len() != 0 {
			t.Fatalf("expected empty HEAD body, got %q", writer.Body.String())
		}
		if got := writer.Header().Get("Content-Type"); !strings.HasPrefix(got, "text/html") {
			t.Fatalf("Content-Type=%q want text/html prefix", got)
		}
		if logs.FilterLevelExact(zap.WarnLevel).Len() != 0 {
			t.Fatalf("unexpected warn logs on missing index: %v", logs.All())
		}
	})

	t.Run("GET /missing.html serves 404 page with Content-Type", func(t *testing.T) {
		proxy, _, cleanup := newProxy(t, s3Handler("text/html", true), []string{"index.html"}, map[int]string{404: "404.html"})
		defer cleanup()

		writer := runRequest(t, proxy, http.MethodGet, "/missing.html")
		if writer.Code != http.StatusNotFound {
			t.Fatalf("status=%d want=%d", writer.Code, http.StatusNotFound)
		}
		if got := writer.Body.String(); got != errorPageBody {
			t.Fatalf("body=%q want=%q", got, errorPageBody)
		}
		if got := writer.Header().Get("Content-Type"); !strings.HasPrefix(got, "text/html") {
			t.Fatalf("Content-Type=%q want text/html prefix", got)
		}
	})

	t.Run("GET /missing/ defaults Content-Type when error page omits it", func(t *testing.T) {
		proxy, _, cleanup := newProxy(t, s3Handler("", true), []string{"index.html"}, map[int]string{404: "404.html"})
		defer cleanup()

		writer := runRequest(t, proxy, http.MethodGet, "/missing/")
		if writer.Code != http.StatusNotFound {
			t.Fatalf("status=%d want=%d", writer.Code, http.StatusNotFound)
		}
		if got := writer.Header().Get("Content-Type"); got != "text/html; charset=utf-8" {
			t.Fatalf("Content-Type=%q want text/html; charset=utf-8", got)
		}
	})

	t.Run("GET /missing/ still returns 404 when error page object is missing", func(t *testing.T) {
		proxy, logs, cleanup := newProxy(t, s3Handler("", false), []string{"index.html"}, map[int]string{404: "404.html"})
		defer cleanup()

		writer := runRequest(t, proxy, http.MethodGet, "/missing/")
		if writer.Code != http.StatusNotFound {
			t.Fatalf("status=%d want=%d", writer.Code, http.StatusNotFound)
		}
		if logs.FilterLevelExact(zap.ErrorLevel).Len() == 0 {
			t.Fatal("expected error log when error page fetch fails")
		}
	})

	t.Run("GET /missing/ keeps 403 when IndexNames is empty", func(t *testing.T) {
		proxy, _, cleanup := newProxy(t, s3Handler("text/html", true), nil, map[int]string{404: "404.html"})
		defer cleanup()

		writer := runRequest(t, proxy, http.MethodGet, "/missing/")
		if writer.Code != http.StatusForbidden {
			t.Fatalf("status=%d want=%d", writer.Code, http.StatusForbidden)
		}
	})
}
