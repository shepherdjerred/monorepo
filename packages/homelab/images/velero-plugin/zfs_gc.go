// SPDX-License-Identifier: Apache-2.0
package clouduploader

import (
	"context"
	"fmt"
	"io"
	"sort"
	"strings"
	"time"

	"gocloud.dev/blob"
	"gocloud.dev/gcerrors"
)

// scheduleTimestamp is the suffix Velero appends to scheduled backup names.
const scheduleTimestamp = "20060102150405"

// Only the sweep gets the lease deadline. Never change another RPC's context
// on a reused plugin instance.
func (c *Conn) WithSweepContext(ctx context.Context) *Conn {
	copy := *c
	copy.ctx = ctx
	return &copy
}

// ZFSSweep reports what one family sweep kept and removed.
type ZFSSweep struct {
	Protected []string
	Deleted   []string
}

// ScheduledBackupName reports whether Velero generated name for schedule:
// exactly "<schedule>-<yyyymmddhhmmss>". This rejects a longer schedule that
// shares the prefix, such as "daily-backup-v2-..." for "daily-backup".
func ScheduledBackupName(schedule, name string) bool {
	stamp := strings.TrimPrefix(name, schedule+"-")
	if schedule == "" || stamp == name || len(stamp) != len(scheduleTimestamp) {
		return false
	}
	_, err := time.Parse(scheduleTimestamp, stamp)
	return err == nil
}

// PlanZFSSweep selects the unprotected streams of one family.
//
// Retained backups are roots. Retention comes from live evidence, not object
// age: an upload in progress has a Velero Backup that is not being deleted and
// a ZFSBackup naming it, so it is retained until its own deletion. A root
// protects its whole GUID ancestry, and a root whose ancestry cannot be
// resolved fails the plan rather than exposing its remaining ancestors.
// Only streams whose names positively identify them as this schedule's
// backups (or, without a schedule, the current backup) are ever deleted.
func PlanZFSSweep(streams []ZFSStream, schedule, current string, retained map[string]bool) (map[string]bool, []string, error) {
	protected := map[string]bool{}
	seenNames, seenGUIDs := map[string]bool{}, map[string]bool{}
	for _, stream := range streams {
		if seenNames[stream.Backup] || seenGUIDs[stream.ToGUID] {
			return nil, nil, fmt.Errorf("ambiguous ZFS stream %s GUID %s", stream.Backup, stream.ToGUID)
		}
		seenNames[stream.Backup], seenGUIDs[stream.ToGUID] = true, true
		if !retained[stream.Backup] {
			continue
		}
		chain, err := ResolveZFSChain(streams, stream.Backup)
		if err != nil {
			return nil, nil, fmt.Errorf("protecting %s: %w", stream.Backup, err)
		}
		for _, name := range chain {
			protected[name] = true
		}
	}
	deletions := []string{}
	for _, stream := range streams {
		if protected[stream.Backup] || stream.Schedule != schedule {
			continue
		}
		owned := ScheduledBackupName(schedule, stream.Backup)
		if schedule == "" {
			owned = stream.Backup == current
		}
		if owned {
			deletions = append(deletions, stream.Backup)
		}
	}
	sort.Strings(deletions)
	return protected, deletions, nil
}

// readFamilyStream returns the completed stream at the exact family key.
func (c *Conn) readFamilyStream(volume, schedule, backup string) (ZFSStream, bool, error) {
	key := c.GenerateRemoteFileWithSchd(volume, schedule, backup)
	exists, err := c.bucket.Exists(c.ctx, key)
	if err != nil || !exists {
		return ZFSStream{}, false, err
	}
	stream, err := c.ReadZFSStream(volume, schedule, backup)
	if err != nil {
		return ZFSStream{}, false, err
	}
	return stream, true, nil
}

// ZFSFamily returns the same universe for restore and GC, even after rolling
// the writer back to independent schedules. Deletion ownership stays narrow.
func (c *Conn) ZFSFamily(volume, schedule, current string, retained map[string]bool) ([]ZFSStream, error) {
	schedules := []string{schedule}
	if c.SharedZFSFamily(schedule) {
		schedules = sharedSchedules
	}
	var streams []ZFSStream
	for _, member := range schedules {
		listed, err := c.scheduleStreams(volume, member, current)
		if err != nil {
			return nil, err
		}
		streams = append(streams, listed...)
	}
	if err := c.verifyRetainedListing(volume, schedule, streams, retained); err != nil {
		return nil, err
	}
	return streams, nil
}

func (c *Conn) scheduleStreams(volume, schedule, current string) ([]ZFSStream, error) {
	if schedule == "" {
		stream, ok, err := c.readFamilyStream(volume, schedule, current)
		if err != nil || !ok {
			return nil, err
		}
		return []ZFSStream{stream}, nil
	}
	// List the cadence once. GetSnapListFromCloud issues another list per
	// backup directory, plus checking for a stream would need a HEAD per PV.
	base := c.bkpPathPrefix("")
	objects := c.bucket.List(&blob.ListOptions{Prefix: base + schedule})
	streams := []ZFSStream{}
	for {
		obj, err := objects.Next(c.ctx)
		if err == io.EOF {
			return streams, nil
		}
		if err != nil {
			return nil, err
		}
		name := strings.SplitN(strings.TrimPrefix(obj.Key, base), "/", 2)[0]
		if obj.Key != c.GenerateRemoteFileWithSchd(volume, schedule, name) {
			continue // A .zfsvol alone is an incomplete or in-flight upload.
		}
		stream, err := c.readSizedStream(volume, schedule, name, obj.Key, obj.Size)
		if err != nil {
			return nil, err
		}
		streams = append(streams, stream)
	}
}

// Look again at retained keys absent from the listing. Metadata alone could
// be an incomplete upload or a lost child with unknown dependencies.
func (c *Conn) verifyRetainedListing(volume, schedule string, streams []ZFSStream, retained map[string]bool) error {
	if len(retained) == 0 || schedule == "" {
		return nil
	}
	listed := map[string]bool{}
	for _, stream := range streams {
		listed[stream.Backup] = true
	}
	schedules := []string{schedule}
	if c.SharedZFSFamily(schedule) {
		schedules = sharedSchedules
	}
	for name := range retained {
		if listed[name] {
			continue
		}
		for _, member := range schedules {
			if !strings.HasPrefix(name, member) {
				continue
			}
			key := c.GenerateRemoteFileWithSchd(volume, member, name)
			if ok, err := c.bucket.Exists(c.ctx, key); err != nil {
				return err
			} else if ok {
				return fmt.Errorf("listing omitted retained ZFS stream %s", name)
			}
			if c.SharedZFSFamily(member) {
				if ok, err := c.bucket.Exists(c.ctx, key+".chain.json"); err != nil {
					return err
				} else if ok {
					return fmt.Errorf("retained ZFS manifest without stream %s", name)
				}
			}
		}
	}
	return nil
}

// SweepZFSFamily deletes every unprotected stream of one schedule+volume
// family with its .zfsvol and .chain.json siblings. It converges whatever
// order Velero expires backups in, and a repeated run is a no-op.
func (c *Conn) SweepZFSFamily(volume, schedule, current string, retained map[string]bool) (ZFSSweep, error) {
	return c.SweepLiveZFSFamily(volume, schedule, current, func([]ZFSStream) (map[string]bool, error) {
		return retained, nil
	})
}

// Take the stream inventory before reading live roots. A backup started after
// that read cannot introduce an unrecorded stream into this sweep's candidates.
func (c *Conn) SweepLiveZFSFamily(volume, schedule, current string, retention func([]ZFSStream) (map[string]bool, error)) (ZFSSweep, error) {
	return c.sweepZFSFamily(volume, schedule, current, retention, nil)
}

func (c *Conn) sweepZFSFamily(volume, schedule, current string, retention func([]ZFSStream) (map[string]bool, error), retry *expiryProof) (ZFSSweep, error) {
	sweep := ZFSSweep{}
	streams, err := c.ZFSFamily(volume, schedule, current, nil)
	if err != nil {
		return sweep, err
	}
	retained, err := retention(streams)
	if err != nil {
		return sweep, err
	}
	if err := c.verifyRetainedListing(volume, schedule, streams, retained); err != nil {
		return sweep, err
	}
	protected, deletions, err := PlanZFSSweep(streams, schedule, current, retained)
	if err != nil {
		return sweep, err
	}
	if err := c.checkSharedEdges(streams, protected); err != nil {
		return sweep, err
	}
	for name := range protected {
		sweep.Protected = append(sweep.Protected, name)
	}
	sort.Strings(sweep.Protected)
	for _, name := range deletions {
		if retry != nil {
			if name != retry.Stream.Backup {
				continue
			}
			// A ticket is never authority to delete a replacement object.
			if err := c.confirmExpiryIdentity(*retry); err != nil {
				return sweep, err
			}
		}
		key := c.GenerateRemoteFileWithSchd(volume, schedule, name)
		// The stream goes last, so an interrupted sweep is rediscovered.
		for _, object := range []string{key + ".chain.json", key + ".zfsvol", key} {
			if retry != nil {
				if object == key+".chain.json" && retry.Objects.Manifest == (expiryIdentity{}) ||
					object == key+".zfsvol" && retry.Objects.Volume == (expiryIdentity{}) {
					continue
				}
			}
			if err := c.ctx.Err(); err != nil {
				return sweep, err
			}
			if err := c.bucket.Delete(c.ctx, object); err != nil && gcerrors.Code(err) != gcerrors.NotFound {
				return sweep, fmt.Errorf("deleting %s: %w", object, err)
			}
		}
		c.Log.Infof("zfs: removed expired stream %s", key)
		sweep.Deleted = append(sweep.Deleted, name)
	}
	return sweep, nil
}

// ListBackupNames lists the backup directories of a Velero storage location.
func (c *Conn) ListBackupNames(storagePrefix string) ([]string, error) {
	base := strings.Trim(storagePrefix, "/")
	if base != "" {
		base += "/"
	}
	base += backupDir + "/"
	dirs, err := c.listKeys(base, ListKeyDir)
	if err != nil {
		return nil, err
	}
	names := make([]string, 0, len(dirs))
	for _, dir := range dirs {
		name := strings.TrimSuffix(strings.TrimPrefix(dir, base), "/")
		if name == "" || strings.Contains(name, "/") {
			return nil, fmt.Errorf("unexpected Velero metadata key %s", dir)
		}
		names = append(names, name)
	}
	return names, nil
}
