package errorreporting

import (
	"context"
	"errors"
	"io"
	"log"
	"net"
	"net/http"
	"strings"
	"sync"
	"syscall"
	"time"

	"filippo.io/age"
	"github.com/aws/aws-sdk-go/aws/awserr"
	"gocloud.dev/gcerrors"
	k8serrors "k8s.io/apimachinery/pkg/api/errors"

	errorsgo "github.com/shepherdjerred/monorepo/packages/errors-go"
)

// ErrorClass is a bounded, privacy-safe classification of a plugin failure.
// Values are fixed static strings and never contain provider messages, bucket
// names, object keys, endpoints, or credentials.
type ErrorClass string

const (
	ClassTimeout     ErrorClass = "timeout"
	ClassCanceled    ErrorClass = "canceled"
	ClassDecrypt     ErrorClass = "decrypt"
	ClassUpstream5xx ErrorClass = "upstream_5xx"
	ClassAuth        ErrorClass = "auth"
	ClassNotFound    ErrorClass = "not_found"
	ClassNetwork     ErrorClass = "network"
	ClassZFS         ErrorClass = "zfs"
	ClassPanic       ErrorClass = "panic"
	ClassUnknown     ErrorClass = "unknown"
)

const maxErrorDepth = 32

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

type classProvider interface {
	ErrorClass() ErrorClass
}

type classifiedError struct {
	class ErrorClass
	err   error
}

func (e *classifiedError) Error() string          { return e.err.Error() }
func (e *classifiedError) Unwrap() error          { return e.err }
func (e *classifiedError) ErrorClass() ErrorClass { return validClass(e.class) }

// WithClass attaches a static ErrorClass hint to err while preserving its
// error string and unwrap chain intact.
func WithClass(err error, class ErrorClass) error {
	if err == nil {
		return nil
	}
	return &classifiedError{class: validClass(class), err: err}
}

func validClass(class ErrorClass) ErrorClass {
	switch class {
	case ClassTimeout, ClassCanceled, ClassDecrypt, ClassUpstream5xx,
		ClassAuth, ClassNotFound, ClassNetwork, ClassZFS, ClassPanic, ClassUnknown:
		return class
	default:
		return ClassUnknown
	}
}

func formatMessage(operation string, class ErrorClass) string {
	if class == "" {
		return "Velero plugin failure: " + operation
	}
	return "Velero plugin failure: " + operation + " (" + string(validClass(class)) + ")"
}

// Report emits fixed operation names only, and never affects the operation.
func Report(operation string) {
	report(operation, "")
}

// ReportClass emits a fixed operation name with a bounded static error class
// suffix, and never affects the operation.
func ReportClass(operation string, class ErrorClass) {
	report(operation, validClass(class))
}

func report(operation string, class ErrorClass) {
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
		logFailure(operation, sendClass(operation, class))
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
	class := ClassPanic
	if strings.HasSuffix(operation, ".panic") {
		class = ""
	}
	logFailure(operation, sendClass(operation, class))
}

// RecoverPanic reports a process entrypoint panic and preserves its value.
func RecoverPanic(operation string) {
	if value := recover(); value != nil {
		ReportPanic(operation)
		panic(value)
	}
}

// send makes one delivery attempt for an unclassified operation failure.
func send(operation string) error {
	return sendClass(operation, "")
}

// sendClass makes one delivery attempt. Reports are detached from the operation
// that failed, so the attempt has its own root context bounded by the client
// timeout.
func sendClass(operation string, class ErrorClass) error {
	return errorsgo.SendMessage(context.Background(), client, errorsgo.ResolveDSN(), formatMessage(operation, class), "production")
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

func nextError(err error) error {
	if next := errors.Unwrap(err); next != nil {
		return next
	}
	if causer, ok := err.(interface{ Cause() error }); ok {
		if next := causer.Cause(); next != nil && next != err {
			return next
		}
	}
	if aws, ok := err.(awserr.Error); ok {
		if next := aws.OrigErr(); next != nil && next != err {
			return next
		}
	}
	return nil
}

// IsObjectNotFound reports whether err represents a missing object in object
// storage (GoCloud NotFound or S3 NoSuchKey/NotFound), excluding missing-bucket
// configuration errors (NoSuchBucket).
func IsObjectNotFound(err error) bool {
	if err == nil {
		return false
	}
	found := false
	for cur, depth := err, 0; cur != nil && depth < maxErrorDepth; cur, depth = nextError(cur), depth+1 {
		if aws, ok := cur.(awserr.Error); ok {
			switch aws.Code() {
			case "NoSuchBucket":
				return false
			case "NoSuchKey", "NotFound":
				found = true
			}
		}
		if gcerrors.Code(cur) == gcerrors.NotFound {
			found = true
		}
	}
	return found
}

type classSignals struct {
	canceled      bool
	timeout       bool
	auth          bool
	upstream5xx   bool
	network       bool
	decrypt       bool
	notFound      bool
	unexpectedEOF bool
	zfs           bool
	hint          ErrorClass
}

// ClassifyError maps err to a bounded, privacy-safe static ErrorClass.
// It inspects structured error types and fixed error prefixes without ever
// emitting provider messages, bucket names, object keys, or credentials.
func ClassifyError(err error) ErrorClass {
	if err == nil {
		return ClassUnknown
	}
	var signals classSignals
	for cur, depth := err, 0; cur != nil && depth < maxErrorDepth; cur, depth = nextError(cur), depth+1 {
		inspectErrorNode(cur, &signals)
	}
	return resolveSignals(signals)
}

func inspectErrorNode(cur error, signals *classSignals) {
	classifyGoCloud(cur, signals)
	classifyK8s(cur, signals)
	classifyAWS(cur, signals)
	classifyTransport(cur, signals)
	if _, ok := cur.(*age.NoIdentityMatchError); ok {
		signals.decrypt = true
	}
	if provider, ok := cur.(classProvider); ok && signals.hint == "" {
		signals.hint = validClass(provider.ErrorClass())
	}
	if isZFSMessage(cur.Error()) {
		signals.zfs = true
	}
}

func classifyGoCloud(cur error, signals *classSignals) {
	switch gcerrors.Code(cur) {
	case gcerrors.Canceled:
		signals.canceled = true
	case gcerrors.DeadlineExceeded:
		signals.timeout = true
	case gcerrors.PermissionDenied:
		signals.auth = true
	case gcerrors.Internal:
		signals.upstream5xx = true
	case gcerrors.NotFound:
		signals.notFound = true
	}
}

func classifyK8s(cur error, signals *classSignals) {
	if k8serrors.IsTimeout(cur) || k8serrors.IsServerTimeout(cur) {
		signals.timeout = true
	}
	if k8serrors.IsUnauthorized(cur) || k8serrors.IsForbidden(cur) {
		signals.auth = true
	}
	if k8serrors.IsInternalError(cur) || k8serrors.IsServiceUnavailable(cur) {
		signals.upstream5xx = true
	}
	if k8serrors.IsNotFound(cur) {
		signals.notFound = true
	}
}

func classifyAWS(cur error, signals *classSignals) {
	if req, ok := cur.(awserr.RequestFailure); ok {
		switch code := req.StatusCode(); {
		case code == http.StatusRequestTimeout:
			signals.timeout = true
		case code == http.StatusUnauthorized || code == http.StatusForbidden:
			signals.auth = true
		case code >= http.StatusInternalServerError && code <= 599:
			signals.upstream5xx = true
		}
	}
	aws, ok := cur.(awserr.Error)
	if !ok {
		return
	}
	switch aws.Code() {
	case "RequestCanceled":
		signals.canceled = true
	case "RequestTimeout":
		signals.timeout = true
	case "AccessDenied", "InvalidAccessKeyId", "SignatureDoesNotMatch", "ExpiredToken",
		"RequestExpired", "RequestTimeTooSkewed", "UnauthorizedOperation", "InvalidToken", "AuthFailure":
		signals.auth = true
	case "InternalError", "ServiceUnavailable", "SlowDown":
		signals.upstream5xx = true
	case "NetworkingError":
		signals.network = true
	case "NoSuchKey", "NotFound", "NoSuchBucket":
		signals.notFound = true
	}
}

func classifyTransport(cur error, signals *classSignals) {
	if cur == context.Canceled {
		signals.canceled = true
	}
	if cur == context.DeadlineExceeded || cur == syscall.ETIMEDOUT {
		signals.timeout = true
	}
	if netErr, ok := cur.(net.Error); ok && netErr.Timeout() {
		signals.timeout = true
	}
	if _, ok := cur.(*net.DNSError); ok {
		signals.network = true
	}
	if _, ok := cur.(*net.OpError); ok {
		signals.network = true
	}
	switch cur {
	case syscall.ECONNRESET, syscall.ECONNREFUSED, syscall.EPIPE:
		signals.network = true
	case io.ErrUnexpectedEOF:
		signals.unexpectedEOF = true
	}
}

func isZFSMessage(msg string) bool {
	lower := strings.ToLower(msg)
	if strings.HasPrefix(lower, "zfs:") {
		return true
	}
	for _, marker := range []string{
		"incomplete drr_begin record",
		"invalid zfs stream magic",
		"invalid drr_begin record",
		"ambiguous zfs guid ",
		"cyclic zfs chain at ",
		"missing parent guid ",
		"failed to publish zfs chain metadata",
	} {
		if strings.Contains(lower, marker) {
			return true
		}
	}
	return strings.HasPrefix(lower, "zfs stream ") && strings.HasSuffix(lower, " missing")
}

func resolveSignals(signals classSignals) ErrorClass {
	switch {
	case signals.canceled:
		return ClassCanceled
	case signals.timeout:
		return ClassTimeout
	case signals.auth:
		return ClassAuth
	case signals.upstream5xx:
		return ClassUpstream5xx
	case signals.network:
		return ClassNetwork
	case signals.decrypt || signals.hint == ClassDecrypt:
		return ClassDecrypt
	case signals.notFound:
		return ClassNotFound
	case signals.unexpectedEOF || signals.hint == ClassNetwork:
		return ClassNetwork
	case signals.zfs || signals.hint == ClassZFS:
		return ClassZFS
	case signals.hint != "" && signals.hint != ClassUnknown:
		return signals.hint
	default:
		return ClassUnknown
	}
}

// Observe preserves the original returned error or panic, excluding cancellation
// and clean EOF.
func Observe(operation string, err *error) {
	if value := recover(); value != nil {
		ReportPanic(operation)
		panic(value)
	}
	observeErr(operation, *err, false)
}

// ObserveAllowNotFound preserves the original returned error or panic,
// suppressing expected missing-object NotFound errors in addition to
// cancellation and clean EOF.
func ObserveAllowNotFound(operation string, err *error) {
	if value := recover(); value != nil {
		ReportPanic(operation)
		panic(value)
	}
	observeErr(operation, *err, true)
}

func observeErr(operation string, err error, allowNotFound bool) {
	if err == nil || errors.Is(err, context.Canceled) || err == io.EOF {
		return
	}
	if allowNotFound && IsObjectNotFound(err) {
		return
	}
	ReportClass(operation, ClassifyError(err))
}
