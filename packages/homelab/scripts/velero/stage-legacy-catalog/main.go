// SPDX-License-Identifier: Apache-2.0
package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"os"
	"path"
	"regexp"
	"time"

	"filippo.io/age"
	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/config"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/smithy-go"
)

const (
	bucket      = "sjerred-velero"
	sourceRoot  = "torvalds/backups/backups/"
	stagingRoot = "torvalds/catalog-migration-v1/backups/"
	region      = "us-west-004"
	endpoint    = "https://s3.us-west-004.backblazeb2.com"
	// Match the age-s3 plugin. Its identity rejects larger work factors.
	workFactor    = 10
	maxObjectSize = 16 << 20
)

var backupName = regexp.MustCompile(`^(weekly|monthly)-backup-v2-\d{14}$`)

type catalogMetadata struct {
	Kind     string `json:"kind"`
	Metadata struct {
		Name string `json:"name"`
	} `json:"metadata"`
	Spec struct {
		StorageLocation         string   `json:"storageLocation"`
		VolumeSnapshotLocations []string `json:"volumeSnapshotLocations"`
	} `json:"spec"`
	Status struct {
		Phase      string    `json:"phase"`
		Expiration time.Time `json:"expiration"`
	} `json:"status"`
}

func readMetadata(data []byte, name string, now time.Time) (catalogMetadata, error) {
	var m catalogMetadata
	err := json.Unmarshal(data, &m)
	if err != nil || m.Kind != "Backup" || m.Metadata.Name != name ||
		m.Spec.StorageLocation != "default" || m.Status.Phase != "Completed" ||
		len(m.Spec.VolumeSnapshotLocations) != 1 || !m.Status.Expiration.After(now) {
		return m, errors.New("unexpected or expired legacy backup metadata")
	}
	match := backupName.FindStringSubmatch(name)
	if len(match) != 2 || m.Spec.VolumeSnapshotLocations[0] != "zfspv-"+match[1]+"-v2" {
		return m, errors.New("unexpected snapshot location in legacy backup metadata")
	}
	return m, nil
}

func seal(recipient *age.ScryptRecipient, data []byte) ([]byte, error) {
	var out bytes.Buffer
	w, err := age.Encrypt(&out, recipient)
	if err != nil {
		return nil, fmt.Errorf("create age writer: %w", err)
	}
	if _, err = w.Write(data); err != nil {
		return nil, fmt.Errorf("write encrypted payload: %w", err)
	}
	if err = w.Close(); err != nil {
		return nil, fmt.Errorf("close age writer: %w", err)
	}
	return out.Bytes(), nil
}

func verify(identity *age.ScryptIdentity, ciphertext, source []byte) error {
	reader, err := age.Decrypt(bytes.NewReader(ciphertext), identity)
	if err != nil {
		return errors.New("staged object failed age decryption")
	}
	plain, err := io.ReadAll(io.LimitReader(reader, int64(len(source))+1))
	if err != nil || !bytes.Equal(plain, source) {
		return errors.New("staged object does not match legacy bytes")
	}
	return nil
}

func get(ctx context.Context, s3client *s3.Client, key, etag string) (body []byte, err error) {
	input := &s3.GetObjectInput{Bucket: aws.String(bucket), Key: aws.String(key)}
	if etag != "" {
		input.IfMatch = aws.String(etag)
	}
	res, err := s3client.GetObject(ctx, input)
	if err != nil {
		return nil, fmt.Errorf("get s3 object %s: %w", key, err)
	}
	defer func() {
		if closeErr := res.Body.Close(); closeErr != nil && err == nil {
			err = fmt.Errorf("close s3 object %s: %w", key, closeErr)
		}
	}()
	body, err = io.ReadAll(io.LimitReader(res.Body, maxObjectSize+1))
	if err != nil {
		return nil, fmt.Errorf("read s3 object %s: %w", key, err)
	}
	if len(body) > maxObjectSize {
		return nil, errors.New("object exceeds catalog size limit")
	}
	return body, nil
}

func missing(err error) bool {
	var apiErr smithy.APIError
	return errors.As(err, &apiErr) && (apiErr.ErrorCode() == "NoSuchKey" || apiErr.ErrorCode() == "NotFound")
}

func listSourceETags(ctx context.Context, s3client *s3.Client, prefix, name string) (map[string]string, error) {
	res, err := s3client.ListObjectsV2(ctx, &s3.ListObjectsV2Input{
		Bucket: aws.String(bucket), Prefix: aws.String(prefix),
	})
	if err != nil {
		return nil, fmt.Errorf("list source catalog: %w", err)
	}
	if aws.ToBool(res.IsTruncated) {
		return nil, errors.New("unexpected pagination in a single legacy catalog")
	}
	etags := make(map[string]string, len(res.Contents))
	for _, object := range res.Contents {
		key := aws.ToString(object.Key)
		file := path.Base(key)
		if key != prefix+file || aws.ToString(object.ETag) == "" || aws.ToInt64(object.Size) <= 0 || aws.ToInt64(object.Size) >= maxObjectSize {
			return nil, errors.New("unexpected legacy catalog object")
		}
		etags[file] = aws.ToString(object.ETag)
	}
	required := []string{"velero-backup.json", name + ".tar.gz", name + "-volumesnapshots.json.gz"}
	for _, file := range required {
		if etags[file] == "" {
			return nil, fmt.Errorf("missing required source object %s", file)
		}
	}
	return etags, nil
}

// Only list the given catalog directory. A stage operation can be repeated
// after interruption and must verify any existing ciphertext before proceeding.
func stage(ctx context.Context, s3client *s3.Client, recipient *age.ScryptRecipient, identity *age.ScryptIdentity, name string, write bool) error {
	if !backupName.MatchString(name) {
		return errors.New("expected a weekly or monthly legacy backup name")
	}
	prefix := sourceRoot + name + "/"
	etags, err := listSourceETags(ctx, s3client, prefix, name)
	if err != nil {
		return err
	}

	const metadataFile = "velero-backup.json"
	blob, err := get(ctx, s3client, prefix+metadataFile, etags[metadataFile])
	if err != nil {
		return fmt.Errorf("read source metadata: %w", err)
	}
	metadata, err := readMetadata(blob, name, time.Now())
	if err != nil {
		return err
	}

	// Finish the metadata file last. It is the marker Velero uses to
	// distinguish complete backups from incomplete uploads.
	if stageErr := stagePayloadObjects(ctx, s3client, recipient, identity, prefix, name, metadataFile, etags, write); stageErr != nil {
		return stageErr
	}
	if metaErr := stageObject(ctx, s3client, recipient, identity, name+"/"+metadataFile, blob, write); metaErr != nil {
		return metaErr
	}
	if _, printErr := fmt.Fprintf(os.Stdout, "%s: %d encrypted objects matched source, expiry %s\n", name, len(etags), metadata.Status.Expiration.UTC().Format(time.RFC3339)); printErr != nil {
		return fmt.Errorf("write summary: %w", printErr)
	}
	return nil
}

func stagePayloadObjects(ctx context.Context, s3client *s3.Client, recipient *age.ScryptRecipient, identity *age.ScryptIdentity, prefix, name, metadataFile string, etags map[string]string, write bool) error {
	for file, etag := range etags {
		if file == metadataFile {
			continue
		}
		source, readErr := get(ctx, s3client, prefix+file, etag)
		if readErr != nil {
			return fmt.Errorf("read source %s: %w", file, readErr)
		}
		if stageErr := stageObject(ctx, s3client, recipient, identity, name+"/"+file, source, write); stageErr != nil {
			return stageErr
		}
	}
	return nil
}

func stageObject(ctx context.Context, s3client *s3.Client, recipient *age.ScryptRecipient, identity *age.ScryptIdentity, relativeKey string, source []byte, write bool) error {
	key := stagingRoot + relativeKey
	ciphertext, err := get(ctx, s3client, key, "")
	if missing(err) && write {
		payload, sealErr := seal(recipient, source)
		if sealErr != nil {
			return fmt.Errorf("encrypt %s: %w", relativeKey, sealErr)
		}
		_, putErr := s3client.PutObject(ctx, &s3.PutObjectInput{
			Bucket: aws.String(bucket), Key: aws.String(key),
			Body: bytes.NewReader(payload), ContentType: aws.String("application/octet-stream"),
		})
		if putErr != nil {
			return fmt.Errorf("stage %s: %w", relativeKey, putErr)
		}
		ciphertext, err = get(ctx, s3client, key, "")
	}
	if err != nil {
		return fmt.Errorf("read staging object %s: %w", relativeKey, err)
	}
	if err = verify(identity, ciphertext, source); err != nil {
		return fmt.Errorf("verify %s: %w", relativeKey, err)
	}
	return nil
}

func run(ctx context.Context, write bool, names []string) error {
	if len(names) == 0 {
		return errors.New("provide one or more explicitly reviewed backup names")
	}
	passphrase := os.Getenv("VELERO_BACKUP_AGE_PASSPHRASE")
	if len(passphrase) < 64 {
		return errors.New("velero's generated age passphrase is required")
	}
	recipient, err := age.NewScryptRecipient(passphrase)
	if err != nil {
		return fmt.Errorf("create scrypt recipient: %w", err)
	}
	recipient.SetWorkFactor(workFactor)
	identity, err := age.NewScryptIdentity(passphrase)
	if err != nil {
		return fmt.Errorf("create scrypt identity: %w", err)
	}
	identity.SetMaxWorkFactor(workFactor)

	cfg, err := config.LoadDefaultConfig(ctx, config.WithRegion(region), config.WithSharedConfigProfile("b2-velero"))
	if err != nil {
		return fmt.Errorf("load aws config: %w", err)
	}
	client := s3.NewFromConfig(cfg, func(o *s3.Options) {
		o.BaseEndpoint = aws.String(endpoint)
		o.UsePathStyle = true
		o.RequestChecksumCalculation = aws.RequestChecksumCalculationWhenRequired
		o.DisableLogOutputChecksumValidationSkipped = true
	})
	for _, name := range names {
		if err = stage(ctx, client, recipient, identity, name, write); err != nil {
			return fmt.Errorf("%s: %w", name, err)
		}
	}
	return nil
}

func main() {
	write := flag.Bool("stage", false, "write encrypted copies to the unsynced staging prefix")
	flag.Parse()
	if err := runWithTimeout(*write, flag.Args()); err != nil {
		log.Fatal(err)
	}
}

func runWithTimeout(write bool, names []string) error {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
	defer cancel()
	return run(ctx, write, names)
}
