package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/aws/aws-sdk-go/aws/awserr"
	"k8s.io/apimachinery/pkg/runtime"
)

type snapshotStub struct{ err error }

func (s snapshotStub) Init(map[string]string) error { return s.err }
func (s snapshotStub) CreateVolumeFromSnapshot(string, string, string, *int64) (string, error) {
	return "volume", s.err
}

func (s snapshotStub) GetVolumeInfo(string, string) (string, *int64, error) {
	return "type", nil, s.err
}
func (s snapshotStub) IsVolumeReady(string, string) (bool, error) { return true, s.err }
func (s snapshotStub) CreateSnapshot(string, string, map[string]string) (string, error) {
	return "snap", s.err
}
func (s snapshotStub) DeleteSnapshot(string) error                      { return s.err }
func (s snapshotStub) GetVolumeID(runtime.Unstructured) (string, error) { return "id", s.err }
func (s snapshotStub) SetVolumeID(p runtime.Unstructured, _ string) (runtime.Unstructured, error) {
	return p, s.err
}

func TestSnapshotWrapperPreservesError(t *testing.T) {
	original := errors.New("private")
	p := &reportedSnapshotter{snapshotStub{original}}
	if _, err := p.CreateSnapshot("secret", "", nil); err != original {
		t.Fatal("error changed")
	}
}

func TestSnapshotWrapperClassifiesFailuresAndKeepsTheirDetails(t *testing.T) {
	received := make(chan string, 8)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		received <- string(body)
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("{}"))
	}))
	defer srv.Close()
	t.Setenv("ERRORS_DSN", "http://publickey@"+srv.Listener.Addr().String()+"/46")

	cases := []struct {
		name string
		err  error
		want string
		kept []string
	}{
		{
			name: "zfs backup failure",
			err:  errors.New("zfs: error in uploading snapshot, status:{Failed} pvc=pv-7"),
			want: "Velero plugin failure: snapshot.create (zfs)",
			kept: []string{"pvc=pv-7", "status:{Failed}"},
		},
		{
			name: "timeout",
			err:  context.DeadlineExceeded,
			want: "Velero plugin failure: snapshot.create (timeout)",
			kept: []string{"context deadline exceeded"},
		},
		{
			name: "upstream 5xx",
			err:  awserr.NewRequestFailure(awserr.New("ServiceUnavailable", "b2-host", nil), http.StatusServiceUnavailable, "req-7"),
			want: "Velero plugin failure: snapshot.create (upstream_5xx)",
			kept: []string{"b2-host", "req-7"},
		},
		{
			name: "auth",
			err:  awserr.New("AccessDenied", "no access to backups", nil),
			want: "Velero plugin failure: snapshot.create (auth)",
			kept: []string{"no access to backups"},
		},
		{
			name: "unknown",
			err:  errors.New("bucket=backups object=daily-7"),
			want: "Velero plugin failure: snapshot.create (unknown)",
			kept: []string{"bucket=backups", "object=daily-7"},
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			p := &reportedSnapshotter{snapshotStub{tc.err}}
			if _, err := p.CreateSnapshot("pv-7", "us-west-004", nil); err != tc.err {
				t.Fatalf("error changed: got %v, want %v", err, tc.err)
			}
			select {
			case raw := <-received:
				lines := strings.Split(strings.TrimSpace(raw), "\n")
				if len(lines) < 3 {
					t.Fatalf("malformed envelope: %q", raw)
				}
				var payload struct {
					Message string `json:"message"`
				}
				if err := json.Unmarshal([]byte(lines[2]), &payload); err != nil {
					t.Fatalf("unmarshal envelope: %v", err)
				}
				if payload.Message != tc.want {
					t.Fatalf("envelope message = %q, want %q", payload.Message, tc.want)
				}
				for _, detail := range tc.kept {
					if !strings.Contains(raw, detail) {
						t.Fatalf("envelope lost %q: %s", detail, raw)
					}
				}
			case <-time.After(2 * time.Second):
				t.Fatalf("timed out waiting for %q", tc.want)
			}
		})
	}
}
