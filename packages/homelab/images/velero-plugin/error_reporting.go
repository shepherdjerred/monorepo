package errorreporting

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strings"
	"sync"
	"time"
)

var projectIDPattern = regexp.MustCompile(`^[0-9]+$`)

var slots = make(chan struct{}, 8)
var client = &http.Client{Timeout: 2 * time.Second}
var pending = struct {
	sync.Mutex
	count   int
	done    chan struct{}
	closing bool
}{}

// Report emits fixed operation names only, and never affects the operation.
func Report(operation string) {
	if os.Getenv("BUGSINK_DSN") == "" {
		return
	}
	pending.Lock()
	if pending.closing {
		pending.Unlock()
		return
	}
	select {
	case slots <- struct{}{}:
	default:
		pending.Unlock()
		return
	}
	if pending.count == 0 {
		pending.done = make(chan struct{})
	}
	pending.count++
	pending.Unlock()
	go func() {
		defer func() {
			<-slots
			pending.Lock()
			pending.count--
			if pending.count == 0 {
				close(pending.done)
			}
			pending.Unlock()
			_ = recover()
		}()
		send(operation)
	}()
}

// Flush waits for in-flight reports after the plugin server has stopped serving.
// A broken transport never holds process shutdown beyond the fixed bound.
func Flush() {
	flush(3 * time.Second)
}

func flush(timeout time.Duration) {
	pending.Lock()
	pending.closing = true
	done := pending.done
	active := pending.count != 0
	pending.Unlock()
	if !active {
		return
	}
	select {
	case <-done:
	case <-time.After(timeout):
	}
}

// ReportPanic makes a bounded attempt before a rethrown panic ends the process.
func ReportPanic(operation string) {
	if os.Getenv("BUGSINK_DSN") == "" {
		return
	}
	defer func() { _ = recover() }()
	send(operation)
}

// RecoverPanic reports a process entrypoint panic and preserves its value.
func RecoverPanic(operation string) {
	if value := recover(); value != nil {
		ReportPanic(operation)
		panic(value)
	}
}

func send(operation string) {
	dsn, err := url.Parse(os.Getenv("BUGSINK_DSN"))
	if err != nil || dsn == nil || (dsn.Scheme != "http" && dsn.Scheme != "https") || dsn.Host == "" || dsn.User == nil || dsn.User.Username() == "" {
		return
	}
	if _, hasPassword := dsn.User.Password(); hasPassword || dsn.RawQuery != "" || dsn.Fragment != "" {
		return
	}
	projectID := strings.TrimPrefix(dsn.Path, "/")
	if !projectIDPattern.MatchString(projectID) {
		return
	}
	key := dsn.User.Username()
	dsn.User = nil
	dsn.Path = "/api/" + projectID + "/envelope/"
	dsn.RawPath = ""
	event, err := json.Marshal(map[string]any{"message": "Velero plugin failure: " + operation, "level": "error", "platform": "go", "environment": "production"})
	if err != nil {
		return
	}
	payload := append([]byte("{}\n{\"type\":\"event\"}\n"), event...)
	req, err := http.NewRequest(http.MethodPost, dsn.String(), bytes.NewReader(payload))
	if err != nil {
		return
	}
	req.Header.Set("Content-Type", "application/x-sentry-envelope")
	req.Header.Set("X-Sentry-Auth", "Sentry sentry_version=7, sentry_key="+key)
	resp, err := client.Do(req)
	if err == nil {
		_ = resp.Body.Close()
	}
}

// Observe preserves the original returned error or panic, excluding cancellation.
func Observe(operation string, err *error) {
	if value := recover(); value != nil {
		ReportPanic(operation)
		panic(value)
	}
	if *err != nil && !errors.Is(*err, context.Canceled) && !errors.Is(*err, io.EOF) {
		Report(operation)
	}
}
