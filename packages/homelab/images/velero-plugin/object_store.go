// SPDX-License-Identifier: Apache-2.0
package clouduploader

import (
	"context"
	"fmt"
	"io"
	"time"

	er "github.com/openebs/velero-plugin/pkg/errorreporting"
	"github.com/sirupsen/logrus"
	"gocloud.dev/blob"
	"gocloud.dev/gcerrors"
)

// AgeObjectStoreName is the BackupStorageLocation provider of the encrypted
// object store.
const AgeObjectStoreName = "sjer.red/age-s3"

// AgeObjectStore is Velero's object store for backup metadata on S3, with
// every object body an age file. Keys, sizes and listings stay visible to
// the provider; the contents, including backed-up Secrets, do not.
type AgeObjectStore struct {
	Log  logrus.FieldLogger
	conn *Conn
}

// NewAgeObjectStore is the plugin initializer.
func NewAgeObjectStore(log logrus.FieldLogger) (interface{}, error) {
	return &reportedObjectStore{AgeObjectStore: &AgeObjectStore{Log: log}}, nil
}

// Init opens the location's S3 bucket with the snapshot locations' keys
// (region, s3Url, s3ForcePathStyle). Encryption is not optional here.
func (o *AgeObjectStore) Init(config map[string]string) error {
	settings := map[string]string{}
	for key, value := range config {
		settings[key] = value
	}
	if mode, ok := settings[EncryptionConfig]; ok && mode != EncryptionAge {
		return fmt.Errorf("%s encrypts with %q, not %q", AgeObjectStoreName, EncryptionAge, mode)
	}
	settings[EncryptionConfig] = EncryptionAge
	settings[PROVIDER] = AWS
	conn := &Conn{Log: o.Log}
	if err := conn.Init(settings); err != nil {
		return err
	}
	o.conn = conn
	return nil
}

func (o *AgeObjectStore) bucketFor(bucket string) (*blob.Bucket, error) {
	if bucket != o.conn.bucketname {
		return nil, fmt.Errorf("%s was initialized for bucket %q, not %q", AgeObjectStoreName, o.conn.bucketname, bucket)
	}
	return o.conn.bucket, nil
}

// PutObject stores body as an age file. A failed upload is aborted, never
// committed short.
func (o *AgeObjectStore) PutObject(bucket, key string, body io.Reader) error {
	b, err := o.bucketFor(bucket)
	if err != nil {
		return err
	}
	ctx, abort := context.WithCancel(o.conn.ctx)
	defer abort()
	object, err := b.NewWriter(ctx, key, &blob.WriterOptions{ContentType: "application/octet-stream"})
	if err != nil {
		return err
	}
	sealer, err := o.conn.age.encrypt(object)
	if err == nil {
		_, err = io.Copy(sealer, body)
		if err == nil {
			err = sealer.Close()
		}
	}
	if err != nil {
		abort()
		_ = object.Close()
		return err
	}
	return object.Close()
}

// ObjectExists reports whether key exists.
func (o *AgeObjectStore) ObjectExists(bucket, key string) (bool, error) {
	b, err := o.bucketFor(bucket)
	if err != nil {
		return false, err
	}
	return b.Exists(o.conn.ctx, key)
}

type decryptedObject struct {
	io.Reader
	object *blob.Reader
}

func (d *decryptedObject) Read(p []byte) (int, error) {
	n, err := d.Reader.Read(p)
	if err != nil && err != io.EOF {
		return n, er.WithClass(err, er.ClassDecrypt)
	}
	return n, err
}

func (d *decryptedObject) Close() error { return d.object.Close() }

// GetObject returns key's plaintext. Reading to EOF authenticates the whole
// object; a plaintext, truncated or altered object fails.
func (o *AgeObjectStore) GetObject(bucket, key string) (io.ReadCloser, error) {
	b, err := o.bucketFor(bucket)
	if err != nil {
		return nil, err
	}
	object, err := b.NewReader(o.conn.ctx, key, nil)
	if err != nil {
		return nil, err
	}
	plain, err := o.conn.age.decrypt(object)
	if err != nil {
		_ = object.Close()
		return nil, er.WithClass(fmt.Errorf("%s: %w", key, err), er.ClassDecrypt)
	}
	return &decryptedObject{plain, object}, nil
}

func (o *AgeObjectStore) list(bucket, prefix, delimiter string, dirs bool) ([]string, error) {
	b, err := o.bucketFor(bucket)
	if err != nil {
		return nil, err
	}
	keys := []string{}
	iter := b.List(&blob.ListOptions{Prefix: prefix, Delimiter: delimiter})
	for {
		obj, err := iter.Next(o.conn.ctx)
		if err == io.EOF {
			return keys, nil
		}
		if err != nil {
			return nil, err
		}
		if obj.IsDir == dirs {
			keys = append(keys, obj.Key)
		}
	}
}

// ListCommonPrefixes returns the full prefixes under prefix up to and
// including the next delimiter, as Velero's AWS object store does.
func (o *AgeObjectStore) ListCommonPrefixes(bucket, prefix, delimiter string) ([]string, error) {
	return o.list(bucket, prefix, delimiter, true)
}

// ListObjects returns every key under prefix.
func (o *AgeObjectStore) ListObjects(bucket, prefix string) ([]string, error) {
	return o.list(bucket, prefix, "", false)
}

// DeleteObject deletes key; a missing key is already deleted.
func (o *AgeObjectStore) DeleteObject(bucket, key string) error {
	b, err := o.bucketFor(bucket)
	if err != nil {
		return err
	}
	if err := b.Delete(o.conn.ctx, key); err != nil && gcerrors.Code(err) != gcerrors.NotFound {
		return err
	}
	return nil
}

// CreateSignedURL refuses: a signed URL would hand the Velero CLI ciphertext.
// Read logs and results from the Velero server and the Backup and Restore
// resources instead.
func (o *AgeObjectStore) CreateSignedURL(bucket, key string, ttl time.Duration) (string, error) {
	return "", fmt.Errorf("%s stores age-encrypted objects; %s cannot be downloaded through a signed URL", AgeObjectStoreName, key)
}
