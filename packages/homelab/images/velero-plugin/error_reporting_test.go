package errorreporting

import (
	"context"
	"errors"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"

	errorsgo "github.com/shepherdjerred/monorepo/packages/errors-go"
)

type transportFunc func(*http.Request) (*http.Response, error)

func (f transportFunc) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestMissingOrInvalidDSNDoesNotSend(t *testing.T) {
	old := client
	client = &http.Client{Transport: transportFunc(func(*http.Request) (*http.Response, error) {
		t.Error("unexpected report for missing or invalid DSN")
		return nil, errors.New("unexpected request")
	})}
	defer func() { client = old }()
	for _, dsn := range []string{"", "not-a-dsn", "http://publickey:password@errors.test/46", "http://publickey@errors.test/not-a-project", "http://publickey@errors.test/46?extra=1"} {
		t.Setenv("BUGSINK_DSN", dsn)
		if err := send("object.get"); !errors.Is(err, errorsgo.ErrInvalidDSN) {
			t.Errorf("DSN %q: expected ErrInvalidDSN, got %v", dsn, err)
		}
	}
}

func TestRejectedReportIsAnError(t *testing.T) {
	t.Setenv("BUGSINK_DSN", "http://publickey@errors.test/46")
	old := client
	client = &http.Client{Transport: transportFunc(func(*http.Request) (*http.Response, error) {
		return &http.Response{StatusCode: http.StatusInternalServerError, Body: io.NopCloser(strings.NewReader("{}")), Header: make(http.Header)}, nil
	})}
	defer func() { client = old }()
	if err := send("object.get"); !errors.Is(err, errorsgo.ErrEnvelopeRejected) {
		t.Fatalf("expected ErrEnvelopeRejected, got %v", err)
	}
}

func TestObserveReportsOnlyFixedOperationAndPreservesFailures(t *testing.T) {
	t.Setenv("BUGSINK_DSN", "http://publickey@errors.test/46")
	received := make(chan string, 4)
	old := client
	client = &http.Client{Transport: transportFunc(func(r *http.Request) (*http.Response, error) {
		if r.URL.String() != "http://errors.test/api/46/envelope/" || r.Header.Get("X-Sentry-Auth") != "Sentry sentry_version=7, sentry_key=publickey" {
			t.Error("report used incorrect DSN routing")
		}
		data, err := io.ReadAll(r.Body)
		if err != nil {
			t.Error(err)
		}
		received <- string(data)
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader("{}")), Header: make(http.Header)}, nil
	})}
	defer func() {
		pending.Lock()
		done, active := pending.done, pending.count != 0
		pending.Unlock()
		if active {
			<-done
		}
		client = old
	}()
	secret := errors.New("secret credentials and object path")
	func() { err := secret; defer Observe("object.get", &err) }()
	select {
	case event := <-received:
		if strings.Contains(event, "secret") || !strings.Contains(event, "object.get") {
			t.Fatalf("unsafe event: %s", event)
		}
		t.Log("object error reported with fixed operation and without private details")
	case <-time.After(time.Second):
		t.Fatal("missing event")
	}
	func() { err := context.Canceled; defer Observe("object.get", &err) }()
	func() {
		defer func() {
			if recover() != secret {
				t.Error("panic changed")
			}
		}()
		err := error(nil)
		defer Observe("snapshot.create", &err)
		panic(secret)
	}()
	select {
	case event := <-received:
		if strings.Contains(event, "secret") || !strings.Contains(event, "snapshot.create") {
			t.Fatal("unsafe panic event")
		}
	case <-time.After(time.Second):
		t.Fatal("missing panic event")
	}
	select {
	case <-received:
		t.Fatal("cancellation was reported")
	default:
		t.Log("cancellation suppressed; panic value preserved")
	}
}

func TestFlushWaitsForReportsAndIsBounded(t *testing.T) {
	t.Setenv("BUGSINK_DSN", "http://publickey@errors.test/46")
	started := make(chan struct{})
	release := make(chan struct{})
	old := client
	client = &http.Client{Transport: transportFunc(func(r *http.Request) (*http.Response, error) {
		close(started)
		<-release
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader("{}")), Header: make(http.Header)}, nil
	})}
	defer func() {
		close(release)
		pending.Lock()
		done := pending.done
		pending.Unlock()
		<-done
		pending.Lock()
		pending.closing = false
		pending.Unlock()
		client = old
	}()
	Report("object.put")
	<-started
	begin := time.Now()
	flush(20 * time.Millisecond)
	if time.Since(begin) > time.Second {
		t.Fatal("flush exceeded its bound")
	}
	pending.Lock()
	count := pending.count
	pending.Unlock()
	if count != 1 {
		t.Fatal("flush did not wait for the outstanding report")
	}
	Report("object.get") // shutdown does not admit a new detached sender
	pending.Lock()
	count = pending.count
	pending.Unlock()
	if count != 1 {
		t.Fatal("report admitted during shutdown")
	}
}

func TestProcessPanicPreservesValue(t *testing.T) {
	t.Setenv("BUGSINK_DSN", "")
	original := errors.New("private panic")
	defer func() {
		if recover() != original {
			t.Fatal("process panic was changed")
		}
	}()
	func() { defer RecoverPanic("process.panic"); panic(original) }()
}

func TestFlushCompletesAfterPendingReport(t *testing.T) {
	t.Setenv("BUGSINK_DSN", "http://publickey@errors.test/46")
	started, release := make(chan struct{}), make(chan struct{})
	old := client
	client = &http.Client{Transport: transportFunc(func(r *http.Request) (*http.Response, error) {
		close(started)
		<-release
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader("{}")), Header: make(http.Header)}, nil
	})}
	defer func() {
		pending.Lock()
		pending.closing = false
		pending.Unlock()
		client = old
	}()
	Report("object.put")
	<-started
	finished := make(chan struct{})
	go func() { Flush(); close(finished) }()
	close(release)
	select {
	case <-finished:
	case <-time.After(time.Second):
		t.Fatal("flush did not finish after report completed")
	}
}
