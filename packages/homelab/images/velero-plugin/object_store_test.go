package clouduploader

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
	"time"

	"gocloud.dev/blob/memblob"
	"gocloud.dev/gcerrors"
)

func ageStoreFixture(t *testing.T) *AgeObjectStore {
	t.Helper()
	bucket := memblob.OpenBucket(nil)
	t.Cleanup(func() { bucket.Close() })
	conn := &Conn{Log: streamLogger(), ctx: context.Background(), bucket: bucket, bucketname: "velero", age: testAgeKey(t, testPassphrase)}
	return &AgeObjectStore{Log: streamLogger(), conn: conn}
}

func TestReportedObjectStorePreservesEncryptedRoundTrip(t *testing.T) {
	store := &reportedObjectStore{AgeObjectStore: ageStoreFixture(t)}
	if _, err := store.CreateSignedURL("velero", "sealed", time.Minute); err == nil {
		t.Fatal("reported store allowed a signed URL for encrypted content")
	}
	if err := store.PutObject("velero", "private-key", strings.NewReader("private-content")); err != nil {
		t.Fatal(err)
	}
	reader, err := store.GetObject("velero", "private-key")
	if err != nil {
		t.Fatal(err)
	}
	data, err := io.ReadAll(reader)
	if err != nil {
		t.Fatal(err)
	}
	if err := reader.Close(); err != nil {
		t.Fatal(err)
	}
	if string(data) != "private-content" {
		t.Fatal("plaintext changed")
	}
}

func TestAgeObjectStoreRoundTripsOnlyCiphertext(t *testing.T) {
	store := ageStoreFixture(t)
	secret := []byte(`{"kind":"Secret","data":{"password":"cGxhaW50ZXh0"}}`)
	key := "torvalds/age/backups/daily/daily.tar.gz"
	if err := store.PutObject("velero", key, bytes.NewReader(secret)); err != nil {
		t.Fatal(err)
	}
	stored, err := store.conn.bucket.ReadAll(context.Background(), key)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.HasPrefix(stored, []byte("age-encryption.org/v1\n")) || bytes.Contains(stored, []byte("cGxhaW50ZXh0")) {
		t.Fatal("stored metadata is not an age file or leaks plaintext")
	}
	reader, err := store.GetObject("velero", key)
	if err != nil {
		t.Fatal(err)
	}
	got, err := io.ReadAll(reader)
	if err != nil || !bytes.Equal(got, secret) || reader.Close() != nil {
		t.Fatal("GetObject did not return the stored plaintext")
	}
	if exists, err := store.ObjectExists("velero", key); err != nil || !exists {
		t.Fatal("stored object not found")
	}
}

func TestAgeObjectStoreRejectsPlaintextTamperingAndOtherBuckets(t *testing.T) {
	store := ageStoreFixture(t)
	ctx := context.Background()
	if err := store.conn.bucket.WriteAll(ctx, "plain", []byte("legacy plaintext metadata"), nil); err != nil {
		t.Fatal(err)
	}
	if _, err := store.GetObject("velero", "plain"); err == nil {
		t.Fatal("plaintext object read as encrypted")
	}
	if err := store.PutObject("velero", "sealed", strings.NewReader("contents")); err != nil {
		t.Fatal(err)
	}
	stored, _ := store.conn.bucket.ReadAll(ctx, "sealed")
	stored[len(stored)-1] ^= 1
	if err := store.conn.bucket.WriteAll(ctx, "sealed", stored, nil); err != nil {
		t.Fatal(err)
	}
	reader, err := store.GetObject("velero", "sealed")
	if err == nil {
		_, err = io.ReadAll(reader)
	}
	if err == nil {
		t.Fatal("tampered object decrypted")
	}
	if err := store.PutObject("other", "x", strings.NewReader("x")); err == nil {
		t.Fatal("wrote to a bucket the store was not initialized for")
	}
	if _, err := store.CreateSignedURL("velero", "sealed", time.Minute); err == nil {
		t.Fatal("signed URL would hand out ciphertext")
	}
}

func TestAgeObjectStoreListsLikeVelerosAWSStore(t *testing.T) {
	store := ageStoreFixture(t)
	for _, key := range []string{"p/backups/a/a.tar.gz", "p/backups/a/velero-backup.json", "p/backups/b/velero-backup.json", "p/restores/r/log.gz"} {
		if err := store.PutObject("velero", key, strings.NewReader(key)); err != nil {
			t.Fatal(err)
		}
	}
	prefixes, err := store.ListCommonPrefixes("velero", "p/backups/", "/")
	if err != nil || !reflect.DeepEqual(prefixes, []string{"p/backups/a/", "p/backups/b/"}) {
		t.Fatalf("prefixes=%v err=%v", prefixes, err)
	}
	objects, err := store.ListObjects("velero", "p/backups/a/")
	if err != nil || !reflect.DeepEqual(objects, []string{"p/backups/a/a.tar.gz", "p/backups/a/velero-backup.json"}) {
		t.Fatalf("objects=%v err=%v", objects, err)
	}
	if err := store.DeleteObject("velero", "p/backups/a/a.tar.gz"); err != nil {
		t.Fatal(err)
	}
	if err := store.DeleteObject("velero", "p/backups/a/a.tar.gz"); err != nil {
		t.Fatal("deleting a missing object must succeed")
	}
}

func TestAgeObjectStoreInitRequiresThePassphrase(t *testing.T) {
	t.Setenv(AgePassphraseEnv, "")
	store := &AgeObjectStore{Log: streamLogger()}
	config := map[string]string{"bucket": "velero", "region": "us-west-004", "s3Url": "http://127.0.0.1:1"}
	if err := store.Init(config); err == nil {
		t.Fatal("initialized without a passphrase")
	}
	t.Setenv(AgePassphraseEnv, testPassphrase)
	if err := store.Init(map[string]string{"bucket": "velero", "region": "us-west-004", EncryptionConfig: "none"}); err == nil {
		t.Fatal("accepted another encryption mode")
	}
}

func TestReportedObjectStoreSuppressesNotFoundAndClassifiesRealFailures(t *testing.T) {
	received := make(chan string, 8)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		received <- string(body)
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("{}"))
	}))
	defer srv.Close()
	t.Setenv("ERRORS_DSN", "http://publickey@"+srv.Listener.Addr().String()+"/46")

	store := &reportedObjectStore{AgeObjectStore: ageStoreFixture(t)}
	ctx := context.Background()

	// Missing object probe must return gcerrors.NotFound to Velero without reporting.
	if _, err := store.GetObject("velero", "backups/daily/optional-missing.json"); err == nil || gcerrors.Code(err) != gcerrors.NotFound {
		t.Fatalf("expected gcerrors.NotFound for missing object, got %v", err)
	}

	// Successful encrypted round-trip (including clean io.EOF) emits no report.
	if err := store.PutObject("velero", "backups/daily/valid.json", strings.NewReader("ok")); err != nil {
		t.Fatal(err)
	}
	reader, err := store.GetObject("velero", "backups/daily/valid.json")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := io.ReadAll(reader); err != nil {
		t.Fatal(err)
	}
	if err := reader.Close(); err != nil {
		t.Fatal(err)
	}

	// Plaintext object fails decryption and emits object.get (decrypt) as the FIRST event,
	// proving the earlier NotFound probe and clean EOF emitted nothing.
	if err := store.conn.bucket.WriteAll(ctx, "secret-plain-key", []byte("not-age"), nil); err != nil {
		t.Fatal(err)
	}
	if _, err := store.GetObject("velero", "secret-plain-key"); err == nil {
		t.Fatal("expected decrypt failure on plaintext object")
	}
	expectEnvelope := func(wantMsg string, forbidden ...string) {
		t.Helper()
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
			if payload.Message != wantMsg {
				t.Fatalf("envelope message = %q, want %q", payload.Message, wantMsg)
			}
			for _, token := range forbidden {
				if strings.Contains(raw, token) {
					t.Fatalf("envelope leaked %q: %s", token, raw)
				}
			}
		case <-time.After(2 * time.Second):
			t.Fatalf("timed out waiting for %q", wantMsg)
		}
	}
	expectEnvelope("Velero plugin failure: object.get (decrypt)", "secret-plain-key", "velero")

	// Tampered ciphertext fails on Read and emits object.read (decrypt).
	if err := store.PutObject("velero", "secret-tampered-key", strings.NewReader("contents")); err != nil {
		t.Fatal(err)
	}
	stored, err := store.conn.bucket.ReadAll(ctx, "secret-tampered-key")
	if err != nil {
		t.Fatal(err)
	}
	stored[len(stored)-1] ^= 1
	if err := store.conn.bucket.WriteAll(ctx, "secret-tampered-key", stored, nil); err != nil {
		t.Fatal(err)
	}
	reader, err = store.GetObject("velero", "secret-tampered-key")
	if err != nil {
		t.Fatalf("expected header parse to succeed before chunk read, got %v", err)
	}
	if _, err := io.ReadAll(reader); err == nil {
		t.Fatal("expected read failure on tampered object")
	}
	_ = reader.Close()
	expectEnvelope("Velero plugin failure: object.read (decrypt)", "secret-tampered-key", "velero")

	// Wrong-bucket error is never suppressed as NotFound and leaks no bucket name.
	if _, err := store.GetObject("other-secret-bucket", "secret-key"); err == nil {
		t.Fatal("expected wrong-bucket error")
	}
	expectEnvelope("Velero plugin failure: object.get (unknown)", "other-secret-bucket", "secret-key")
}
