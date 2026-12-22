package errorreporting

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"regexp"
	"strings"
	"syscall"
	"testing"
	"time"

	"filippo.io/age"
	"github.com/aws/aws-sdk-go/aws/awserr"
	"gocloud.dev/blob/memblob"
	"gocloud.dev/gcerrors"
	k8serrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/runtime/schema"

	errorsgo "github.com/shepherdjerred/monorepo/packages/errors-go"
)

type transportFunc func(*http.Request) (*http.Response, error)

func (f transportFunc) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

type timeoutNetError struct{}

func (timeoutNetError) Error() string   { return "secret-endpoint i/o timeout" }
func (timeoutNetError) Timeout() bool   { return true }
func (timeoutNetError) Temporary() bool { return true }

type causeWrapper struct {
	msg   string
	cause error
}

func (c causeWrapper) Error() string { return c.msg }
func (c causeWrapper) Cause() error  { return c.cause }

func decodeEnvelopeMessage(t *testing.T, envelope string) string {
	t.Helper()
	lines := strings.Split(strings.TrimSpace(envelope), "\n")
	if len(lines) < 3 {
		t.Fatalf("malformed envelope: %q", envelope)
	}
	var payload struct {
		Message string `json:"message"`
	}
	if err := json.Unmarshal([]byte(lines[2]), &payload); err != nil {
		t.Fatalf("unmarshal envelope event: %v", err)
	}
	return payload.Message
}

func waitForPending(t *testing.T) {
	t.Helper()
	pending.Lock()
	done, active := pending.done, pending.count != 0
	pending.Unlock()
	if active {
		<-done
	}
}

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
		waitForPending(t)
		client = old
	}()
	secret := errors.New("secret credentials and object path")
	func() { err := secret; defer Observe("object.get", &err) }()
	select {
	case event := <-received:
		if strings.Contains(event, "secret") || decodeEnvelopeMessage(t, event) != "Velero plugin failure: object.get (unknown)" {
			t.Fatalf("unsafe or unexpected event: %s", event)
		}
		t.Log("object error reported with fixed operation and bounded class without private details")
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
		if strings.Contains(event, "secret") || decodeEnvelopeMessage(t, event) != "Velero plugin failure: snapshot.create (panic)" {
			t.Fatalf("unsafe panic event: %s", event)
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

func TestObserveAllowNotFoundSuppressesObjectNotFoundAndReportsOtherErrors(t *testing.T) {
	t.Setenv("ERRORS_DSN", "http://publickey@errors.test/46")
	received := make(chan string, 8)
	old := client
	client = &http.Client{Transport: transportFunc(func(r *http.Request) (*http.Response, error) {
		data, err := io.ReadAll(r.Body)
		if err != nil {
			t.Error(err)
		}
		received <- string(data)
		return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader("{}")), Header: make(http.Header)}, nil
	})}
	defer func() {
		waitForPending(t)
		client = old
	}()

	// Real GoCloud memblob NotFound error.
	bucket := memblob.OpenBucket(nil)
	defer bucket.Close()
	_, gcNotFound := bucket.NewReader(context.Background(), "backups/daily/optional.json", nil)
	if gcerrors.Code(gcNotFound) != gcerrors.NotFound {
		t.Fatalf("expected gcerrors.NotFound from memblob, got %v", gcNotFound)
	}

	// Suppressed cases: GoCloud NotFound, wrapped S3 NoSuchKey, wrapped S3 NotFound.
	suppressed := []error{
		gcNotFound,
		fmt.Errorf("bucket/key: %w", awserr.NewRequestFailure(awserr.New("NoSuchKey", "secret-key not found", nil), http.StatusNotFound, "req-1")),
		causeWrapper{msg: "outer", cause: awserr.New("NotFound", "secret-key missing", nil)},
		io.EOF,
	}
	for _, original := range suppressed {
		got := func() (err error) {
			defer ObserveAllowNotFound("object.get", &err)
			return original
		}()
		if got != original {
			t.Fatalf("expected original error to be preserved unchanged, got %v", got)
		}
	}

	// NoSuchBucket is a real misconfiguration, NOT an expected missing object.
	noSuchBucket := awserr.NewRequestFailure(awserr.New("NoSuchBucket", "secret-bucket missing", nil), http.StatusNotFound, "req-2")
	func() { err := error(noSuchBucket); defer ObserveAllowNotFound("object.get", &err) }()
	select {
	case event := <-received:
		if got := decodeEnvelopeMessage(t, event); got != "Velero plugin failure: object.get (not_found)" {
			t.Fatalf("expected first event to be NoSuchBucket (proving earlier NotFound probes were suppressed), got %q", got)
		}
		if strings.Contains(event, "secret-bucket") || strings.Contains(event, "req-2") {
			t.Fatalf("leaked private details: %s", event)
		}
	case <-time.After(time.Second):
		t.Fatal("missing NoSuchBucket event")
	}

	// Non-object.get operations (e.g. snapshot.create) still report NotFound.
	func() { err := gcNotFound; defer Observe("snapshot.create", &err) }()
	select {
	case event := <-received:
		if got := decodeEnvelopeMessage(t, event); got != "Velero plugin failure: snapshot.create (not_found)" {
			t.Fatalf("expected snapshot.create not_found, got %q", got)
		}
	case <-time.After(time.Second):
		t.Fatal("missing snapshot.create not_found event")
	}
}

func TestClassifyErrorBoundedClasses(t *testing.T) {
	bucket := memblob.OpenBucket(nil)
	defer bucket.Close()
	_, memNotFound := bucket.NewReader(context.Background(), "missing", nil)

	gr := schema.GroupResource{Group: "zfs.openebs.io", Resource: "zfsbackups"}

	cases := []struct {
		name string
		err  error
		want ErrorClass
	}{
		{"nil", nil, ClassUnknown},
		{"context deadline", fmt.Errorf("wrap: %w", context.DeadlineExceeded), ClassTimeout},
		{"net timeout", &net.OpError{Op: "read", Net: "tcp", Err: timeoutNetError{}}, ClassTimeout},
		{"socket timeout", fmt.Errorf("dial: %w", syscall.ETIMEDOUT), ClassTimeout},
		{"aws request timeout", awserr.New("RequestTimeout", "secret", nil), ClassTimeout},
		{"http 408", awserr.NewRequestFailure(awserr.New("Timeout", "secret", nil), http.StatusRequestTimeout, "req"), ClassTimeout},
		{"k8s timeout", k8serrors.NewTimeoutError("secret", 5), ClassTimeout},
		{"context canceled", context.Canceled, ClassCanceled},
		{"aws request canceled", awserr.New("RequestCanceled", "secret", nil), ClassCanceled},
		{"aws access denied", awserr.New("AccessDenied", "secret-bucket", nil), ClassAuth},
		{"aws signature mismatch", awserr.New("SignatureDoesNotMatch", "secret-key", nil), ClassAuth},
		{"http 403", awserr.NewRequestFailure(awserr.New("Other", "secret", nil), http.StatusForbidden, "req"), ClassAuth},
		{"http 401", awserr.NewRequestFailure(awserr.New("Other", "secret", nil), http.StatusUnauthorized, "req"), ClassAuth},
		{"k8s forbidden", k8serrors.NewForbidden(gr, "secret-bkp", errors.New("denied")), ClassAuth},
		{"aws service unavailable", awserr.New("ServiceUnavailable", "secret", nil), ClassUpstream5xx},
		{"aws slow down", awserr.New("SlowDown", "secret", nil), ClassUpstream5xx},
		{"aws nested multipart 503", awserr.New("MultipartUploadFailure", "secret", awserr.NewRequestFailure(awserr.New("ServiceUnavailable", "secret", nil), http.StatusServiceUnavailable, "req")), ClassUpstream5xx},
		{"k8s internal error", k8serrors.NewInternalError(errors.New("secret")), ClassUpstream5xx},
		{"age no identity match", fmt.Errorf("secret-key: %w", &age.NoIdentityMatchError{}), ClassDecrypt},
		{"decrypt hint", WithClass(errors.New("secret-key: failed to parse header"), ClassDecrypt), ClassDecrypt},
		{"decrypt truncated eof", WithClass(fmt.Errorf("secret-key: %w", io.ErrUnexpectedEOF), ClassDecrypt), ClassDecrypt},
		{"decrypt preserves timeout precedence", WithClass(fmt.Errorf("secret-key: %w", context.DeadlineExceeded), ClassDecrypt), ClassTimeout},
		{"decrypt preserves 503 precedence", WithClass(awserr.NewRequestFailure(awserr.New("ServiceUnavailable", "secret", nil), 503, "req"), ClassDecrypt), ClassUpstream5xx},
		{"decrypt preserves reset precedence", WithClass(&net.OpError{Op: "read", Net: "tcp", Err: syscall.ECONNRESET}, ClassDecrypt), ClassNetwork},
		{"gocloud not found", memNotFound, ClassNotFound},
		{"aws no such key", awserr.New("NoSuchKey", "secret-key", nil), ClassNotFound},
		{"aws no such bucket", awserr.New("NoSuchBucket", "secret-bucket", nil), ClassNotFound},
		{"k8s not found", k8serrors.NewNotFound(gr, "secret-bkp"), ClassNotFound},
		{"connection reset", syscall.ECONNRESET, ClassNetwork},
		{"dns error", &net.DNSError{Err: "no such host", Name: "secret.internal"}, ClassNetwork},
		{"aws networking error", awserr.New("NetworkingError", "secret", nil), ClassNetwork},
		{"unexpected eof", io.ErrUnexpectedEOF, ClassNetwork},
		{"zfs backup failed", errors.New("zfs: error in uploading snapshot, status:{Failed}"), ClassZFS},
		{"zfs transfer failed", errors.New("zfs: cloud stream transfer failed"), ClassZFS},
		{"zfs magic invalid", fmt.Errorf("torvalds/zfs/stream: %w", errors.New("invalid ZFS stream magic")), ClassZFS},
		{"zfs missing parent guid", errors.New("ZFS chain daily-2 missing parent GUID 42"), ClassZFS},
		{"zfs wrapped 503 prefers upstream_5xx", fmt.Errorf("zfs: sweeping schedule: %w", awserr.NewRequestFailure(awserr.New("ServiceUnavailable", "secret", nil), 503, "req")), ClassUpstream5xx},
		{"key containing zfs path stays unknown", errors.New("torvalds/zfs/backups/secret-bucket: arbitrary failure"), ClassUnknown},
		{"plain unknown error", errors.New("something unexpected with secret-bucket/key"), ClassUnknown},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := ClassifyError(tc.err); got != tc.want {
				t.Fatalf("ClassifyError(%v) = %q, want %q", tc.err, got, tc.want)
			}
		})
	}
}

func TestPrivacyAndRedactionInvariants(t *testing.T) {
	t.Setenv("ERRORS_DSN", "http://publickey@errors.test/46")
	received := make(chan string, 8)
	old := client
	client = &http.Client{Transport: transportFunc(func(r *http.Request) (*http.Response, error) {
		data, err := io.ReadAll(r.Body)
		if err != nil {
			t.Error(err)
		}
		received <- string(data)
		return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader("{}")), Header: make(http.Header)}, nil
	})}
	defer func() {
		waitForPending(t)
		client = old
	}()

	sensitiveTokens := []string{
		"prod-secret-bucket",
		"torvalds/zfs/backups/daily/secret-pv.tar.gz",
		"TOPSECRET123",
		"backblazeb2.com",
		"req-id-99999",
		"leaked-class",
	}

	inputs := []func(){
		func() {
			err := awserr.NewRequestFailure(
				awserr.New("AccessDenied", "s3://prod-secret-bucket/torvalds/zfs/backups/daily/secret-pv.tar.gz token=TOPSECRET123 https://s3.us-west-004.backblazeb2.com", nil),
				http.StatusForbidden,
				"req-id-99999",
			)
			var e error = err
			defer ObserveAllowNotFound("object.get", &e)
		},
		func() {
			err := errors.New("zfs: failed on prod-secret-bucket torvalds/zfs/backups/daily/secret-pv.tar.gz TOPSECRET123")
			defer Observe("snapshot.create", &err)
		},
		func() {
			// Forged non-enum ErrorClass must be clamped to unknown.
			ReportClass("object.put", ErrorClass("leaked-class-prod-secret-bucket"))
		},
	}

	allowedPattern := regexp.MustCompile(`^Velero plugin failure: [a-z.-]+ \([a-z0-9_]+\)$`)
	for _, fn := range inputs {
		fn()
		select {
		case raw := <-received:
			msg := decodeEnvelopeMessage(t, raw)
			if !allowedPattern.MatchString(msg) {
				t.Fatalf("message %q violates bounded format", msg)
			}
			for _, token := range sensitiveTokens {
				if strings.Contains(raw, token) {
					t.Fatalf("envelope leaked sensitive token %q: %s", token, raw)
				}
			}
		case <-time.After(time.Second):
			t.Fatal("missing event")
		}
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
		waitForPending(t)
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
