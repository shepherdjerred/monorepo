// SPDX-License-Identifier: Apache-2.0
package clouduploader

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io"
	"strings"
	"time"

	"github.com/aws/aws-sdk-go/aws"
	"github.com/aws/aws-sdk-go/service/s3"
	"gocloud.dev/blob"
	"gocloud.dev/gcerrors"
)

// Expiry proofs are age-authenticated and stored outside backups/. A marker
// is an instruction to recheck this exact stream, never a deletion plan.
type expiryProof struct {
	Version   int           `json:"version"`
	Bucket    string        `json:"bucket"`
	BackupUID string        `json:"backupUID"`
	ExpiredAt time.Time     `json:"expiredAt"`
	Schedule  string        `json:"schedule"`
	Stream    ZFSStream     `json:"stream"`
	Objects   expiryObjects `json:"objects"`
	QueuedAt  int64         `json:"queuedAt"`
}

func (c *Conn) ExpiryRetry(schedule string) bool {
	return c.expiryRetry && c.SharedZFSFamily(schedule)
}

func (c *Conn) expiryPrefix() string { return c.backupPathPrefix + "/expiry/v1/" }

func (c *Conn) proofKey(proof expiryProof) string {
	id := sha256.Sum256([]byte(proof.BackupUID + "/" + proof.Stream.Key))
	return fmt.Sprintf("%s%020d-%x.age", c.expiryPrefix(), proof.QueuedAt, id)
}

type expiryIdentity struct {
	ETag      string `json:"etag"`
	VersionID string `json:"versionId"`
}

type expiryObjects struct {
	Stream   expiryIdentity `json:"stream"`
	Manifest expiryIdentity `json:"manifest"`
	Volume   expiryIdentity `json:"volume"`
}

func s3ExpiryIdentity(head s3.HeadObjectOutput) (expiryIdentity, error) {
	id := expiryIdentity{ETag: aws.StringValue(head.ETag), VersionID: aws.StringValue(head.VersionId)}
	if id.ETag == "" || id.VersionID == "" || id.VersionID == "null" {
		return expiryIdentity{}, fmt.Errorf("expiry requires S3 object version and ETag")
	}
	return id, nil
}

func (c *Conn) expiryIdentity(key string, optional bool) (expiryIdentity, error) {
	attrs, err := c.bucket.Attributes(c.ctx, key)
	if err != nil {
		if optional && gcerrors.Code(err) == gcerrors.NotFound {
			return expiryIdentity{}, nil
		}
		return expiryIdentity{}, err
	}
	var head s3.HeadObjectOutput
	if attrs.As(&head) {
		return s3ExpiryIdentity(head)
	}
	if c.provider != AWS && len(attrs.MD5) != 0 {
		return expiryIdentity{ETag: fmt.Sprintf("md5:%x", attrs.MD5), VersionID: attrs.ModTime.UTC().Format(time.RFC3339Nano)}, nil
	}
	return expiryIdentity{}, fmt.Errorf("no immutable object identity for %s", key)
}

func (c *Conn) expiryObjects(key string) (expiryObjects, error) {
	var ids expiryObjects
	var err error
	if ids.Stream, err = c.expiryIdentity(key, false); err != nil {
		return ids, err
	}
	if ids.Manifest, err = c.expiryIdentity(key+".chain.json", true); err != nil {
		return ids, err
	}
	ids.Volume, err = c.expiryIdentity(key+".zfsvol", true)
	return ids, err
}

func (c *Conn) confirmExpiryIdentity(proof expiryProof) error {
	s := proof.Stream
	current, err := c.ReadZFSStream(s.Volume, s.Schedule, s.Backup)
	if err != nil {
		return err
	}
	objects, err := c.expiryObjects(s.Key)
	if err != nil {
		return err
	}
	// A partially completed primary sweep may have removed either sibling.
	// A new or replaced sibling is never covered by this ticket.
	if current != s || objects.Stream != proof.Objects.Stream ||
		(objects.Manifest != (expiryIdentity{}) && objects.Manifest != proof.Objects.Manifest) ||
		(objects.Volume != (expiryIdentity{}) && objects.Volume != proof.Objects.Volume) {
		return fmt.Errorf("ZFS stream changed since expiry %s", s.Backup)
	}
	return nil
}

func (c *Conn) validateProof(proof expiryProof) error {
	s := proof.Stream
	when, err := recoveryTime(proof.Schedule, s.Backup)
	if err != nil || !c.ExpiryRetry(proof.Schedule) || proof.Version != 1 || proof.BackupUID == "" ||
		proof.QueuedAt <= 0 || proof.Objects.Stream.ETag == "" || proof.Objects.Stream.VersionID == "" ||
		proof.Bucket == "" || proof.Bucket != c.bucketname ||
		!proof.ExpiredAt.After(when) || proof.ExpiredAt.After(time.Now()) || s.Version != 1 ||
		s.Volume == "" || strings.Contains(s.Volume, "/") || s.Schedule != proof.Schedule ||
		s.Key != c.GenerateRemoteFileWithSchd(s.Volume, s.Schedule, s.Backup) {
		return fmt.Errorf("invalid Velero TTL expiry proof")
	}
	return nil
}

func (c *Conn) writeProof(proof expiryProof) (string, error) {
	proof.QueuedAt = time.Now().UnixNano()
	if err := c.validateProof(proof); err != nil {
		return "", err
	}
	var ciphertext bytes.Buffer
	w, err := c.age.encrypt(&ciphertext)
	if err != nil {
		return "", err
	}
	if err := json.NewEncoder(w).Encode(proof); err != nil {
		return "", err
	}
	if err := w.Close(); err != nil {
		return "", err
	}
	key := c.proofKey(proof)
	return key, c.bucket.WriteAll(c.ctx, key, ciphertext.Bytes(), nil)
}

// RecordExpiry runs before the primary sweep, so a protected ancestor or
// interrupted deletion remains discoverable after Velero drops its metadata.
func (c *Conn) RecordExpiry(stream ZFSStream, backupUID string, expiredAt time.Time) (string, error) {
	if !c.ExpiryRetry(stream.Schedule) {
		return "", fmt.Errorf("expiry retry disabled")
	}
	objects, err := c.expiryObjects(stream.Key)
	if err != nil {
		return "", err
	}
	return c.writeProof(expiryProof{
		Version: 1, Bucket: c.bucketname, BackupUID: backupUID, ExpiredAt: expiredAt,
		Schedule: stream.Schedule, Stream: stream, Objects: objects,
	})
}

func (c *Conn) readProof(key string) (expiryProof, error) {
	var proof expiryProof
	r, err := c.bucket.NewReader(c.ctx, key, nil)
	if err != nil {
		return proof, err
	}
	defer r.Close()
	if r.Size() > 8192 {
		return proof, fmt.Errorf("oversized expiry proof")
	}
	plain, err := c.age.decrypt(r)
	if err != nil {
		return proof, err
	}
	data, err := io.ReadAll(plain) // authenticated EOF required
	if err != nil {
		return proof, err
	}
	if err := json.Unmarshal(data, &proof); err != nil {
		return proof, err
	}
	proof.Stream.Schedule = proof.Schedule
	if c.proofKey(proof) != key {
		return proof, fmt.Errorf("misplaced expiry proof")
	}
	return proof, c.validateProof(proof)
}

// RetryExpiry takes one oldest ticket per subsequent callback, including
// volumes which no longer receive backups. A still-protected ticket moves
// behind the others. Persist its replacement first in case of interruption.
func (c *Conn) RetryExpiry(created string, deleted bool, roots func(volume, schedule string, streams []ZFSStream) (map[string]bool, error)) error {
	if !c.expiryRetry || c.age == nil {
		return nil
	}
	if created != "" && deleted {
		if err := c.removeProof(created); err != nil {
			return err
		}
	}
	next, err := c.bucket.List(&blob.ListOptions{Prefix: c.expiryPrefix()}).Next(c.ctx)
	if err == io.EOF {
		return nil
	}
	if err != nil || next.Key == created {
		return err
	}
	proof, err := c.readProof(next.Key)
	if err != nil {
		return err
	}
	s := proof.Stream
	sweep, err := c.sweepZFSFamily(s.Volume, s.Schedule, s.Backup, func(streams []ZFSStream) (map[string]bool, error) {
		return roots(s.Volume, s.Schedule, streams)
	}, &proof)
	if err != nil {
		return err
	}
	if len(sweep.Deleted) == 0 {
		exists, err := c.bucket.Exists(c.ctx, s.Key)
		if err != nil {
			return err
		}
		if exists {
			if _, err := c.writeProof(proof); err != nil {
				return err
			}
		}
	}
	return c.removeProof(next.Key)
}

func (c *Conn) removeProof(key string) error {
	if !strings.HasPrefix(key, c.expiryPrefix()) {
		return fmt.Errorf("expiry marker outside queue")
	}
	if err := c.bucket.Delete(c.ctx, key); err != nil && gcerrors.Code(err) != gcerrors.NotFound {
		return err
	}
	return nil
}
