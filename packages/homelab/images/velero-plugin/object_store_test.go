package clouduploader

import (
	"bytes"
	"context"
	"io"
	"reflect"
	"strings"
	"testing"
	"time"

	"gocloud.dev/blob/memblob"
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
