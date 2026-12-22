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

func TestSnapshotWrapperClassifiesFailuresWithoutLeakingDetails(t *testing.T) {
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
		name      string
		err       error
		want      string
		forbidden []string
	}{
		{
			name:      "zfs backup failure",
			err:       errors.New("zfs: error in uploading snapshot, status:{Failed} pvc=secret-pv-id"),
			want:      "Velero plugin failure: snapshot.create (zfs)",
			forbidden: []string{"secret-pv-id", "status:{Failed}"},
		},
		{
			name:      "timeout",
			err:       context.DeadlineExceeded,
			want:      "Velero plugin failure: snapshot.create (timeout)",
			forbidden: []string{"secret-pv-id"},
		},
		{
			name:      "upstream 5xx",
			err:       awserr.NewRequestFailure(awserr.New("ServiceUnavailable", "secret-b2-host", nil), http.StatusServiceUnavailable, "req-secret"),
			want:      "Velero plugin failure: snapshot.create (upstream_5xx)",
			forbidden: []string{"secret-b2-host", "req-secret"},
		},
		{
			name:      "auth",
			err:       awserr.New("AccessDenied", "secret-token", nil),
			want:      "Velero plugin failure: snapshot.create (auth)",
			forbidden: []string{"secret-token"},
		},
		{
			name:      "unknown",
			err:       errors.New("bucket=secret-bucket key=secret-key"),
			want:      "Velero plugin failure: snapshot.create (unknown)",
			forbidden: []string{"secret-bucket", "secret-key"},
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			p := &reportedSnapshotter{snapshotStub{tc.err}}
			if _, err := p.CreateSnapshot("secret-pv-id", "us-west-004", nil); err != tc.err {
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
				for _, token := range tc.forbidden {
					if strings.Contains(raw, token) {
						t.Fatalf("envelope leaked %q: %s", token, raw)
					}
				}
			case <-time.After(2 * time.Second):
				t.Fatalf("timed out waiting for %q", tc.want)
			}
		})
	}
}
