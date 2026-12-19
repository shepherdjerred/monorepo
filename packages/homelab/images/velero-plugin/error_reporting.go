package errorreporting

import (
	"context"
	"errors"
	"io"
	"log"
	"net/http"
	"sync"
	"time"

	errorsgo "github.com/shepherdjerred/monorepo/packages/errors-go"
)

var (
	slots   = make(chan struct{}, 8)
	client  = &http.Client{Timeout: 2 * time.Second}
	pending = struct {
		sync.Mutex
		count   int
		done    chan struct{}
		closing bool
	}{}
)

// Report emits fixed operation names only, and never affects the operation.
func Report(operation string) {
	if errorsgo.ResolveDSN() == "" {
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
		logFailure(operation, send(operation))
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
	if errorsgo.ResolveDSN() == "" {
		return
	}
	defer func() { _ = recover() }()
	logFailure(operation, send(operation))
}

// RecoverPanic reports a process entrypoint panic and preserves its value.
func RecoverPanic(operation string) {
	if value := recover(); value != nil {
		ReportPanic(operation)
		panic(value)
	}
}

// send makes one delivery attempt. Reports are detached from the operation
// that failed, so the attempt has its own root context bounded by the client
// timeout.
func send(operation string) error {
	return errorsgo.SendMessage(context.Background(), client, errorsgo.ResolveDSN(), "Velero plugin failure: "+operation, "production")
}

// logFailure records a failed delivery on the plugin's stderr, which Velero
// captures, so an unreachable or rejecting Errors endpoint is visible without
// changing the operation's outcome. The fixed operation name and the client's
// error carry no provider messages or credentials.
func logFailure(operation string, err error) {
	if err != nil {
		log.Printf("errors report for %s not delivered: %v", operation, err)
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
