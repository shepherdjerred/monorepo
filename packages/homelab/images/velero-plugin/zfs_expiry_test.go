package clouduploader

import (
	"errors"
	"reflect"
	"testing"
	"time"

	"github.com/aws/aws-sdk-go/aws"
	"github.com/aws/aws-sdk-go/service/s3"
)

func TestS3ExpiryRequiresVersionAndETag(t *testing.T) {
	for _, head := range []s3.HeadObjectOutput{
		{ETag: aws.String("etag")},
		{VersionId: aws.String("version")},
		{ETag: aws.String("etag"), VersionId: aws.String("null")},
	} {
		if _, err := s3ExpiryIdentity(head); err == nil {
			t.Fatal("accepted incomplete S3 identity")
		}
	}
	got, err := s3ExpiryIdentity(s3.HeadObjectOutput{ETag: aws.String("etag"), VersionId: aws.String("version")})
	if err != nil || got.ETag != "etag" || got.VersionID != "version" {
		t.Fatalf("lost S3 identity: %v %v", got, err)
	}
}

func expiryFixture(t *testing.T) (*gcFixture, ZFSStream, string) {
	t.Helper()
	f := sharedFixture(t)
	f.c.bucketname = "synthetic"
	name := weekly + "-20080101023000"
	f.encrypted(weekly, name, 1, 0, true)
	stream, err := f.c.ReadZFSStream(pv, weekly, name)
	if err != nil {
		t.Fatal(err)
	}
	expired := time.Date(2008, 2, 1, 0, 0, 0, 0, time.UTC)
	if _, err := f.c.RecordExpiry(stream, "fake-uid", expired); err == nil {
		t.Fatal("retry enabled without opt-in")
	}
	if err := f.c.configureZFSChains(map[string]string{"expiryRetry": "ttl-v1"}); err != nil {
		t.Fatal(err)
	}
	key, err := f.c.RecordExpiry(stream, "fake-uid", expired)
	if err != nil {
		t.Fatal(err)
	}
	return f, stream, key
}

func TestExpiryRevalidatesGraphAndDeletesOnlyProvenStream(t *testing.T) {
	f, stream, ticket := expiryFixture(t)
	unrelated := weekly + "-20080108023000"
	f.encrypted(weekly, unrelated, 3, 0, false)
	child := dailyN + "-20080102023000"
	f.c.sharedWrites = true
	f.encrypted(dailyN, child, 2, 1, true)
	calls := 0
	retained := map[string]bool{child: true}
	roots := func(volume, schedule string, _ []ZFSStream) (map[string]bool, error) {
		calls++
		if volume != stream.Volume || schedule != stream.Schedule {
			t.Fatalf("wrong retention scope %q %q", volume, schedule)
		}
		return retained, nil
	}
	if err := f.c.RetryExpiry(ticket, false, roots); err != nil || calls != 0 {
		t.Fatalf("retried the same callback: %v", err)
	}
	// A later callback for a different volume sees this queued proof.
	if err := f.c.RetryExpiry("", false, roots); err != nil || calls != 1 {
		t.Fatalf("protected retry: %v", err)
	}
	if got := f.streamsOf(pv, weekly, stream.Backup, unrelated); len(got) != 2 {
		t.Fatalf("lost a protected stream: %v", got)
	}
	delete(retained, child)
	if err := f.c.RetryExpiry("", false, roots); err != nil || calls != 2 {
		t.Fatalf("retry: %v", err)
	}
	if got := f.streamsOf(pv, weekly, stream.Backup, unrelated); !reflect.DeepEqual(got, []string{unrelated}) {
		t.Fatalf("retry exceeded the proof: %v", got)
	}
	if err := f.c.RetryExpiry("", false, roots); err != nil || calls != 2 {
		t.Fatalf("retry was not idempotent: %v", err)
	}
}

func TestExpiryProofFailClosed(t *testing.T) {
	for _, reason := range []string{"tampered ticket", "replaced object", ".zfsvol", ".chain.json", "retention failure", "disabled"} {
		t.Run(reason, func(t *testing.T) {
			f, s, key := expiryFixture(t)
			switch reason {
			case "tampered ticket":
				if err := f.c.bucket.WriteAll(f.ctx, key, []byte("{}"), nil); err != nil {
					t.Fatal(err)
				}
			case "replaced object":
				// Same length and GUIDs but distinct ciphertext.
				f.encrypted(weekly, s.Backup, 1, 0, false)
			case ".zfsvol", ".chain.json":
				if err := f.c.bucket.WriteAll(f.ctx, s.Key+reason, []byte("changed"), nil); err != nil {
					t.Fatal(err)
				}
			case "disabled":
				if err := f.c.configureZFSChains(nil); err != nil {
					t.Fatal(err)
				}
			}
			before := f.keys()
			err := f.c.RetryExpiry("", false, func(string, string, []ZFSStream) (map[string]bool, error) {
				if reason == "retention failure" {
					return nil, errors.New("synthetic retention failure")
				}
				return nil, nil
			})
			if (err == nil) != (reason == "disabled") || !reflect.DeepEqual(before, f.keys()) {
				t.Fatalf("retry did not fail closed: err=%v", err)
			}
		})
	}
}

func TestExpiryRetryBoundedToOnePriorTicket(t *testing.T) {
	f, stream, _ := expiryFixture(t)
	f.encrypted(weekly, weekly+"-20080108023000", 2, 0, false)
	second, err := f.c.ReadZFSStream(pv, weekly, weekly+"-20080108023000")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.c.RecordExpiry(second, "other-uid", time.Date(2008, 2, 8, 0, 0, 0, 0, time.UTC)); err != nil {
		t.Fatal(err)
	}
	protectFirst := func(string, string, []ZFSStream) (map[string]bool, error) {
		return map[string]bool{stream.Backup: true}, nil
	}
	for _, count := range []int{2, 1} {
		if err := f.c.RetryExpiry("", false, protectFirst); err != nil {
			t.Fatal(err)
		}
		if got := f.streamsOf(pv, weekly, stream.Backup, second.Backup); len(got) != count || got[0] != stream.Backup {
			t.Fatalf("unexpected retry order: %v", got)
		}
	}
}
