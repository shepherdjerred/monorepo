// SPDX-License-Identifier: Apache-2.0
package main

import (
	"bytes"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"filippo.io/age"
)

func TestStageEncryptionMatchesVelero(t *testing.T) {
	recipient, err := age.NewScryptRecipient(strings.Repeat("k", 80))
	if err != nil {
		t.Fatal(err)
	}
	recipient.SetWorkFactor(workFactor)
	identity, err := age.NewScryptIdentity(strings.Repeat("k", 80))
	if err != nil {
		t.Fatal(err)
	}
	identity.SetMaxWorkFactor(workFactor)

	source := bytes.Repeat([]byte("synthetic catalog"), 10_000)
	ciphertext, err := seal(recipient, source)
	if err != nil {
		t.Fatal(err)
	}
	if err := verify(identity, ciphertext, source); err != nil {
		t.Fatal(err)
	}
	if err := verify(identity, ciphertext, []byte("different catalog")); err == nil {
		t.Fatal("accepted different source bytes")
	}
	if err := verify(identity, ciphertext[:len(ciphertext)-1], source); err == nil {
		t.Fatal("accepted truncated ciphertext")
	}
	if err := verify(identity, source, source); err == nil {
		t.Fatal("accepted plaintext")
	}
}

func TestReadMetadataPreservesSnapshotLocationAndExpiry(t *testing.T) {
	const name = "monthly-backup-v2-20261201050017"
	now := time.Date(2026, 12, 28, 0, 0, 0, 0, time.UTC)
	expiry := time.Date(2027, 3, 1, 5, 0, 18, 0, time.UTC)
	var source catalogMetadata
	source.Kind = "Backup"
	source.Metadata.Name = name
	source.Spec.StorageLocation = "default"
	source.Spec.VolumeSnapshotLocations = []string{"zfspv-monthly-v2"}
	source.Status.Phase = "Completed"
	source.Status.Expiration = expiry

	data, err := json.Marshal(source)
	if err != nil {
		t.Fatal(err)
	}
	got, err := readMetadata(data, name, now)
	if err != nil {
		t.Fatal(err)
	}
	if !got.Status.Expiration.Equal(expiry) || got.Spec.VolumeSnapshotLocations[0] != "zfspv-monthly-v2" {
		t.Fatal("metadata did not retain its recovery location and expiry")
	}

	if _, err := readMetadata(data, name, expiry); err == nil {
		t.Fatal("accepted an expired catalog")
	}
	if _, err := readMetadata(data, "weekly-backup-v2-20261130034516", now); err == nil {
		t.Fatal("accepted a different backup name")
	}
}
