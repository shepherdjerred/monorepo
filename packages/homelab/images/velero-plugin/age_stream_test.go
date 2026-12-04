package clouduploader

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/binary"
	"io"
	"reflect"
	"strings"
	"syscall"
	"testing"

	"github.com/sirupsen/logrus"
	"gocloud.dev/blob"
	"gocloud.dev/blob/memblob"
)

var testPassphrase = strings.Repeat("generated-passphrase-", 4)

func plainBackupStream(w *blob.Writer) *backupStream {
	return &backupStream{object: w, abort: func() {}}
}

func plainRestoreStream(r *rangeRestoreReader) *restoreStream {
	return &restoreStream{object: r, plain: r}
}

func testAgeKey(t *testing.T, passphrase string) *ageKey {
	t.Helper()
	key, err := newAgeKey(passphrase)
	if err != nil {
		t.Fatal(err)
	}
	return key
}

func zfsHeader(to, from uint64, size int) []byte {
	data := make([]byte, size)
	binary.LittleEndian.PutUint64(data[8:16], 0x2f5bacbac)
	binary.LittleEndian.PutUint64(data[40:48], to)
	binary.LittleEndian.PutUint64(data[48:56], from)
	return data
}

func sealed(t *testing.T, key *ageKey, plain []byte) []byte {
	t.Helper()
	var out bytes.Buffer
	w, err := key.encrypt(&out)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := w.Write(plain); err != nil {
		t.Fatal(err)
	}
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	return out.Bytes()
}

func TestLoadAgeKeyRequiresExplicitModeAndGeneratedPassphrase(t *testing.T) {
	t.Setenv(AgePassphraseEnv, testPassphrase)
	if key, err := loadAgeKey(map[string]string{}); key != nil || err != nil {
		t.Fatal("a location without encryption must stay plaintext")
	}
	if key, err := loadAgeKey(map[string]string{EncryptionConfig: EncryptionAge}); key == nil || err != nil {
		t.Fatalf("age location rejected: %v", err)
	}
	if _, err := loadAgeKey(map[string]string{EncryptionConfig: "aes"}); err == nil {
		t.Fatal("unknown encryption accepted")
	}
	t.Setenv(AgePassphraseEnv, "short")
	if _, err := loadAgeKey(map[string]string{EncryptionConfig: EncryptionAge}); err == nil || strings.Contains(err.Error(), "short") {
		t.Fatal("weak passphrase accepted or echoed")
	}
	t.Setenv(AgePassphraseEnv, "")
	if _, err := loadAgeKey(map[string]string{EncryptionConfig: EncryptionAge}); err == nil {
		t.Fatal("missing passphrase fell back to plaintext")
	}
}

// The production backup path: socket bytes through Create(OpBackup) land in
// the bucket as an age file that decrypts to exactly those bytes.
func TestEncryptedBackupStoresOnlyCiphertext(t *testing.T) {
	bucket := memblob.OpenBucket(nil)
	defer bucket.Close()
	key := testAgeKey(t, testPassphrase)
	connection := &Conn{Log: streamLogger(), ctx: context.Background(), bucket: bucket, file: "stream", age: key}
	c, peer := socketClient(t)
	if err := syscall.SetNonblock(c.fd, true); err != nil {
		t.Fatal(err)
	}
	c.file = connection.Create(OpBackup)
	if c.file == nil {
		t.Fatal("production writer not created")
	}
	s := &Server{OpType: OpBackup, Log: streamLogger(), cl: connection}
	event, epfd := registeredEvent(t, s, c, syscall.EPOLLIN)
	plain := append(zfsHeader(7, 0, 312), bytes.Repeat([]byte("plaintext-secret"), 64)...)
	if _, err := syscall.Write(peer, plain); err != nil {
		t.Fatal(err)
	}
	syscall.Shutdown(peer, syscall.SHUT_WR)
	event.Events = syscall.EPOLLIN | syscall.EPOLLHUP
	s.dispatchClientEvent(event, epfd)
	if s.state.firstFailure != nil || s.state.successCount != 1 || c.readBytes != int64(len(plain)) {
		t.Fatalf("encrypted backup failed: %v", s.state.firstFailure)
	}
	stored, err := bucket.ReadAll(context.Background(), "stream")
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.HasPrefix(stored, []byte("age-encryption.org/v1\n-> scrypt ")) || bytes.Contains(stored, []byte("plaintext-secret")) {
		t.Fatal("stored object is not an age file or leaks plaintext")
	}
	if _, _, err := ParseZFSHeader(stored[:312]); err == nil {
		t.Fatal("stored object exposes a ZFS header")
	}
	reader, err := key.decrypt(bytes.NewReader(stored))
	if err != nil {
		t.Fatal(err)
	}
	if got, err := io.ReadAll(reader); err != nil || !bytes.Equal(got, plain) {
		t.Fatal("ciphertext does not decrypt to the received stream")
	}
}

type restoreRun struct {
	client   *Client
	err      error
	received []byte
}

// restoreFromBucket sends an encrypted object to a socket peer the way
// handleWrite does, and returns what the peer received.
func restoreFromBucket(t *testing.T, key *ageKey, stored []byte) (restoreRun, error) {
	t.Helper()
	bucket := memblob.OpenBucket(nil)
	t.Cleanup(func() { bucket.Close() })
	if err := bucket.WriteAll(context.Background(), "stream", stored, nil); err != nil {
		t.Fatal(err)
	}
	object, err := bucket.NewReader(context.Background(), "stream", nil)
	if err != nil {
		t.Fatal(err)
	}
	ranged := &rangeRestoreReader{reader: object, size: object.Size()}
	t.Cleanup(func() { ranged.Close() })
	plain, err := key.decrypt(ranged)
	if err != nil {
		return restoreRun{}, err
	}
	stream := &restoreStream{object: ranged, plain: plain, encrypted: true}
	c, peer := socketClient(t)
	received := make(chan []byte, 1)
	go func() {
		var got bytes.Buffer
		buf := make([]byte, 65536)
		for {
			n, err := syscall.Read(peer, buf)
			if n <= 0 || err != nil {
				received <- got.Bytes()
				return
			}
			got.Write(buf[:n])
		}
	}()
	s := &Server{OpType: OpRestore, Log: streamLogger()}
	for i := 0; i < 1000 && err == nil; i++ {
		err = s.restoreRead(c, stream, stream.Expected())
	}
	syscall.Close(c.fd)
	c.closed = true
	return restoreRun{c, err, <-received}, nil
}

// Several 64 KiB age chunks and several socket buffers: every plaintext byte
// arrives, and completion is set by the authenticated final chunk.
func TestEncryptedRestoreSendsAuthenticatedPlaintext(t *testing.T) {
	key := testAgeKey(t, testPassphrase)
	plain := make([]byte, 3*65536+123)
	if _, err := rand.Read(plain); err != nil {
		t.Fatal(err)
	}
	run, err := restoreFromBucket(t, key, sealed(t, key, plain))
	if err != nil {
		t.Fatal(err)
	}
	c := run.client
	if run.err != io.EOF || c.status != TransferStatusDone || c.expectedBytes != int64(len(plain)) || c.sentBytes != int64(len(plain)) {
		t.Fatalf("encrypted restore incomplete: err=%v sent=%d", run.err, c.sentBytes)
	}
	if !bytes.Equal(run.received, plain) {
		t.Fatal("restored plaintext differs")
	}
}

// A real S3 body cut mid-ciphertext resumes at the exact ciphertext offset
// beneath age, and the restore still authenticates every chunk.
func TestEncryptedRestoreResumesBeneathAge(t *testing.T) {
	key := testAgeKey(t, testPassphrase)
	plain := bytes.Repeat([]byte("0123456789abcdef"), 9000)
	object, requests := s3RestoreFixtureWith(t, "success", string(sealed(t, key, plain)))
	decrypted, err := key.decrypt(object)
	if err != nil {
		t.Fatal(err)
	}
	stream := &restoreStream{object: object, plain: decrypted, encrypted: true}
	c, peer := socketClient(t)
	received := make(chan []byte, 1)
	go func() {
		var got bytes.Buffer
		buf := make([]byte, 65536)
		for {
			n, err := syscall.Read(peer, buf)
			if n <= 0 || err != nil {
				received <- got.Bytes()
				return
			}
			got.Write(buf[:n])
		}
	}()
	s := &Server{OpType: OpRestore, Log: streamLogger()}
	for i := 0; i < 100 && err == nil; i++ {
		err = s.restoreRead(c, stream, stream.Expected())
	}
	syscall.Close(c.fd)
	c.closed = true
	if err != io.EOF || c.status != TransferStatusDone || c.sentBytes != int64(len(plain)) || !bytes.Equal(<-received, plain) {
		t.Fatalf("resumed encrypted restore failed: kind=%s sent=%d", safeErrorKind(err), c.sentBytes)
	}
	if len(*requests) != 2 || (*requests)[1] != "bytes=312-" {
		t.Fatalf("resume requests %v", *requests)
	}
}

func TestEncryptedRestoreRejectsTamperingTruncationAndPlaintext(t *testing.T) {
	key := testAgeKey(t, testPassphrase)
	plain := bytes.Repeat([]byte("z"), 2*65536+10)
	stored := sealed(t, key, plain)
	flipped := append([]byte{}, stored...)
	flipped[len(flipped)-40] ^= 1
	for name, object := range map[string][]byte{
		"truncated-at-chunk": stored[:len(stored)-(10+16)],
		"truncated-mid":      stored[:len(stored)-5],
		"trailing-bytes":     append(append([]byte{}, stored...), 'x'),
		"flipped-bit":        flipped,
	} {
		t.Run(name, func(t *testing.T) {
			run, err := restoreFromBucket(t, key, object)
			if err != nil {
				t.Fatal(err)
			}
			if run.err == nil || run.err == io.EOF || run.client.status == TransferStatusDone {
				t.Fatal("damaged age stream completed a restore")
			}
			if kind := safeErrorKind(run.err); kind != "age-stream" && kind != "early-eof" {
				t.Fatalf("unexpected failure kind %s", kind)
			}
		})
	}
	if _, err := restoreFromBucket(t, key, zfsHeader(1, 0, 400)); err == nil {
		t.Fatal("plaintext stream accepted by an encrypted location")
	}
	if _, err := restoreFromBucket(t, testAgeKey(t, strings.Repeat("another-generated-key", 4)), stored); err == nil {
		t.Fatal("wrong passphrase accepted")
	}
}

// Chain resolution, rotation and the expiry sweep read GUIDs from encrypted
// stream headers exactly as from plaintext ones.
func TestEncryptedLineageAndSweep(t *testing.T) {
	ctx := context.Background()
	bucket := memblob.OpenBucket(nil)
	defer bucket.Close()
	key := testAgeKey(t, testPassphrase)
	c := &Conn{ctx: ctx, bucket: bucket, Log: logrus.New(), prefix: "torvalds/zfs/", backupPathPrefix: "zfspv-age", age: key}
	write := func(name string, to, from uint64) {
		t.Helper()
		object := c.GenerateRemoteFileWithSchd(pv, dailyN, name)
		if err := bucket.WriteAll(ctx, object+".zfsvol", []byte("{}"), nil); err != nil {
			t.Fatal(err)
		}
		if err := bucket.WriteAll(ctx, object, sealed(t, key, zfsHeader(to, from, 70000)), nil); err != nil {
			t.Fatal(err)
		}
		if err := c.PublishZFSStream(pv, dailyN, name); err != nil {
			t.Fatal(err)
		}
	}
	all := names(dailyN, 1, 2, 3, 4)
	write(all[0], 1, 0)
	write(all[1], 2, 1)
	write(all[2], 3, 0)
	write(all[3], 4, 3)
	chain, err := c.ZFSChain(pv, dailyN, all[1])
	if err != nil || !reflect.DeepEqual(chain, all[:2]) {
		t.Fatalf("chain=%v err=%v", chain, err)
	}
	if base, err := c.PreviousZFSStream(pv, dailyN, all[3], 1); err != nil || base != "" {
		t.Fatalf("rotation base=%s err=%v", base, err)
	}
	sweep, err := c.SweepZFSFamily(pv, dailyN, all[1], map[string]bool{all[3]: true})
	if err != nil || !reflect.DeepEqual(sweep.Deleted, all[:2]) {
		t.Fatalf("sweep deleted=%v err=%v", sweep.Deleted, err)
	}
	// A plaintext stream in an encrypted location is an error, not a fallback.
	plainKey := c.GenerateRemoteFileWithSchd(pv, dailyN, names(dailyN, 5)[0])
	if err := bucket.WriteAll(ctx, plainKey, zfsHeader(5, 0, 400), nil); err != nil {
		t.Fatal(err)
	}
	if _, err := c.ZFSChain(pv, dailyN, all[3]); err == nil {
		t.Fatal("plaintext stream read by an encrypted location")
	}
}
