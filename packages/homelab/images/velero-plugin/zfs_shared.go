// SPDX-License-Identifier: Apache-2.0
package clouduploader

import (
	"encoding/json"
	"fmt"
	"strings"
	"time"
)

// This order is part of the on-disk format. Only borrow from a schedule
// with at least as long a retention period. A shared writer must never
// create an edge to a family whose expiry sweep cannot see the child.
var sharedSchedules = []string{
	"6hourly-backup-v2", "daily-backup-v2", "weekly-backup-v2", "monthly-backup-v2",
}

const (
	maxSharedIncrements = 11
	maxFullAge          = 90 * 24 * time.Hour
)

func (c *Conn) configureZFSChains(config map[string]string) error {
	mode, present := config["chainMode"]
	if present && (mode != "shared-v2" || c.age == nil || c.backupPathPrefix == "") {
		return fmt.Errorf("chainMode requires shared-v2, age encryption and a backupPathPrefix")
	}
	retry, enabled := config["expiryRetry"]
	if enabled && (retry != "ttl-v1" || c.age == nil || c.backupPathPrefix == "") {
		return fmt.Errorf("expiryRetry requires ttl-v1, age encryption and a backupPathPrefix")
	}
	c.expiryRetry = enabled
	c.sharedWrites = present
	return nil
}

func scheduleRank(schedule string) int {
	for i, name := range sharedSchedules {
		if name == schedule {
			return i
		}
	}
	return -1
}

// Reading and protecting a chain must not depend on today's writer mode.
func (c *Conn) SharedZFSFamily(schedule string) bool {
	return c.age != nil && scheduleRank(schedule) >= 0
}

func (c *Conn) SharedZFSWrites(schedule string) bool {
	return c.sharedWrites && c.SharedZFSFamily(schedule)
}

func recoveryTime(schedule, backup string) (time.Time, error) {
	if !ScheduledBackupName(schedule, backup) {
		return time.Time{}, fmt.Errorf("unexpected ZFS recovery point %q for %q", backup, schedule)
	}
	return time.Parse(scheduleTimestamp, strings.TrimPrefix(backup, schedule+"-"))
}

// SharedZFSParent intersects live, completed ZFSBackup snapshots with real,
// decryptable streams in this bucket/prefix. Order by recovery point, not by
// the schedule prefix. Only consider the newest snapshot of each cadence:
// falling back to earlier snapshots of the same cadence defeats full rotation.
func (c *Conn) SharedZFSParent(volume, schedule, target string, incremental uint64, live map[string]string) (string, error) {
	if !c.SharedZFSWrites(schedule) {
		return "", fmt.Errorf("shared ZFS writes disabled for %q", schedule)
	}
	at, err := recoveryTime(schedule, target)
	if err != nil {
		return "", err
	}
	streams, err := c.ZFSFamily(volume, schedule, target, nil)
	if err != nil {
		return "", err
	}
	newest := map[string]ZFSStream{}
	for _, s := range streams {
		if live[s.Backup] != s.Schedule || scheduleRank(s.Schedule) < scheduleRank(schedule) {
			continue
		}
		when, err := recoveryTime(s.Schedule, s.Backup)
		if err != nil {
			return "", err
		}
		if when.Before(at) && s.Backup > newest[s.Schedule].Backup {
			newest[s.Schedule] = s
		}
	}
	var chosen string
	var latest time.Time
	for _, cadence := range sharedSchedules {
		s, ok := newest[cadence]
		if !ok {
			continue
		}
		chain, err := resolveStreams(streams, s.Backup)
		if err != nil {
			return "", err
		}
		full, err := recoveryTime(chain[0].Schedule, chain[0].Backup)
		if err != nil {
			return "", err
		}
		if len(chain) > maxSharedIncrements || at.Sub(full) >= maxFullAge {
			continue
		}
		var consecutive uint64
		for i := len(chain) - 1; i >= 0 && chain[i].Schedule == schedule; i-- {
			consecutive++
		}
		if consecutive > incremental || incremental == 0 {
			continue
		}
		when, _ := recoveryTime(s.Schedule, s.Backup)
		if !when.Before(latest) {
			chosen, latest = s.Backup, when
		}
	}
	return chosen, nil
}

// Stream headers are authoritative. A manifest describes that identity for
// inventory and recovery tools, never an unchecked path to read or delete.
type sharedManifest struct {
	ZFSStream
	Schedule      string `json:"schedule"`
	RecoveryPoint string `json:"recoveryPoint"`
	ParentKey     string `json:"parentKey,omitempty"`
	Encryption    string `json:"encryption"`
	Integrity     string `json:"integrity"`
}

func manifestFor(stream ZFSStream, parentKey string) (sharedManifest, error) {
	at, err := recoveryTime(stream.Schedule, stream.Backup)
	if err != nil {
		return sharedManifest{}, err
	}
	stream.Version = 2
	schedule := stream.Schedule
	stream.Schedule = "" // encoded once, outside the v1 fields
	return sharedManifest{
		ZFSStream: stream, Schedule: schedule,
		RecoveryPoint: at.Format(time.RFC3339), ParentKey: parentKey,
		Encryption: EncryptionAge, Integrity: "age-v1",
	}, nil
}

func (c *Conn) publishSharedManifest(volume, schedule, backup string) error {
	chain, err := c.ZFSRestoreChain(volume, schedule, backup)
	if err != nil {
		return err
	}
	var parentKey string
	if len(chain) > 1 {
		parentKey = chain[len(chain)-2].Key
	}
	manifest, err := manifestFor(chain[len(chain)-1], parentKey)
	if err != nil {
		return err
	}
	return c.writeManifest(manifest.Key, manifest)
}

// Legacy chains may predate manifests. Cross-schedule edges cannot, so
// require the child's metadata to corroborate its authenticated header
// before any sweep can remove a potential dependency.
func (c *Conn) checkSharedEdges(streams []ZFSStream, protected map[string]bool) error {
	parents := map[string]ZFSStream{}
	for _, stream := range streams {
		parents[stream.ToGUID] = stream
	}
	for _, child := range streams {
		parent, ok := parents[child.FromGUID]
		if !protected[child.Backup] || !ok || child.Schedule == parent.Schedule {
			continue
		}
		want, err := manifestFor(child, parent.Key)
		if err != nil {
			return err
		}
		data, err := c.bucket.ReadAll(c.ctx, child.Key+".chain.json")
		if err != nil {
			return fmt.Errorf("reading ZFS manifest for %s: %w", child.Backup, err)
		}
		var got sharedManifest
		if err := json.Unmarshal(data, &got); err != nil || got != want {
			return fmt.Errorf("inconsistent ZFS manifest for %s", child.Backup)
		}
	}
	return nil
}
