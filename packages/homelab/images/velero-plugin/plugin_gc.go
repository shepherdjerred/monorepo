// SPDX-License-Identifier: Apache-2.0
package plugin

import (
	"time"

	cloud "github.com/openebs/velero-plugin/pkg/clouduploader"
	"github.com/openebs/velero-plugin/pkg/velero"
	"github.com/openebs/velero-plugin/pkg/zfs/utils"
	apis "github.com/openebs/zfs-localpv/pkg/apis/openebs.io/zfs/v1"
	"github.com/openebs/zfs-localpv/pkg/builder/bkpbuilder"
	"github.com/pkg/errors"
	velerov1api "github.com/vmware-tanzu/velero/pkg/apis/velero/v1"
	k8serrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

// Phases after which a Velero backup can no longer select a new parent.
var settledBackupPhases = map[velerov1api.BackupPhase]bool{
	velerov1api.BackupPhaseCompleted:        true,
	velerov1api.BackupPhasePartiallyFailed:  true,
	velerov1api.BackupPhaseFailed:           true,
	velerov1api.BackupPhaseFailedValidation: true,
	velerov1api.BackupPhaseDeleting:         true,
}

// retainedZFSBackups names every backup whose stream must stay restorable for
// volume.
//
// It is the union of Velero backups that are not being deleted, backup
// metadata still in a storage location, and every ZFSBackup snapshot and
// parent belonging to volume (or with an empty VolumeName, fail-safe). The
// backup being deleted is excluded only from the records its own deletion has
// not removed yet. It stays retained while a ZFSBackup for volume names it as
// a parent, or while another backup of its schedule is unsettled and may have
// chosen it as a parent before its ZFSBackup was deleted. An unknown Velero
// phase counts as unsettled.
func retainedZFSBackups(volume, current, schedule string, backups []velerov1api.Backup, metadata []string, zfsBackups []apis.ZFSBackup) map[string]bool {
	deleting := map[string]bool{current: true}
	retained := map[string]bool{}
	for _, backup := range backups {
		if backup.Status.Phase == velerov1api.BackupPhaseDeleting {
			deleting[backup.Name] = true
			continue
		}
		retained[backup.Name] = true
		if !settledBackupPhases[backup.Status.Phase] && schedule != "" &&
			backup.Labels[velerov1api.ScheduleNameLabel] == schedule {
			retained[current] = true
		}
	}
	for _, name := range metadata {
		if !deleting[name] {
			retained[name] = true
		}
	}
	for _, zfsBackup := range zfsBackups {
		if volume != "" && zfsBackup.Spec.VolumeName != "" && zfsBackup.Spec.VolumeName != volume {
			continue
		}
		if zfsBackup.Spec.SnapName != current {
			retained[zfsBackup.Spec.SnapName] = true
		}
		if zfsBackup.Spec.PrevSnapName != "" {
			retained[zfsBackup.Spec.PrevSnapName] = true
		}
	}
	delete(retained, "")
	return retained
}

// retainedBackups reads the live retention records for volume. The current
// ZFSBackup is deleted first, so a backup that starts later cannot choose it
// as a parent.
func (p *Plugin) retainedBackups(volume, current, schedule string, streams []cloud.ZFSStream, proof *string) (map[string]bool, error) {
	backups, err := velero.ListBackups()
	if err != nil {
		return nil, err
	}
	if proof != nil && p.cl.ExpiryRetry(schedule) {
		backup, err := expiredBackup(backups, schedule, current, time.Now())
		if err != nil {
			return nil, err
		}
		if backup != nil {
			for _, stream := range streams {
				if stream.Schedule == schedule && stream.Backup == current {
					*proof, err = p.cl.RecordExpiry(stream, string(backup.UID), backup.Status.Expiration.Time)
					if err != nil {
						return nil, err
					}
				}
			}
		}
	}
	locations, err := velero.ListBackupStorageLocations()
	if err != nil {
		return nil, err
	}
	if len(locations) == 0 {
		return nil, errors.New("zfs: no backup storage locations available to verify retention")
	}
	metadata := []string{}
	for _, location := range locations {
		storage := location.Spec.ObjectStorage
		if storage == nil || storage.Bucket != p.config[cloud.BUCKET] ||
			location.Spec.Config[cloud.AWSUrl] != p.config[cloud.AWSUrl] {
			return nil, errors.Errorf("zfs: storage location %s is outside the snapshot bucket; its backups cannot be checked", location.Name)
		}
		names, err := p.cl.ListBackupNames(storage.Prefix)
		if err != nil {
			return nil, errors.Wrapf(err, "zfs: listing backups in storage location %s", location.Name)
		}
		metadata = append(metadata, names...)
	}
	zfsBackups, err := bkpbuilder.NewKubeclient().WithNamespace(p.namespace).List(metav1.ListOptions{})
	if err != nil {
		return nil, errors.Wrap(err, "zfs: listing ZFSBackups")
	}
	retained := retainedZFSBackups(volume, current, schedule, backups, metadata, zfsBackups.Items)
	if current == "" {
		// Retries have no deleting backup of their own. Even a deleting
		// Backup or its metadata is reason to defer the queued stream.
		for _, backup := range backups {
			retained[backup.Name] = true
		}
		for _, name := range metadata {
			retained[name] = true
		}
	}
	restores, err := velero.ListRestores()
	if err != nil {
		return nil, err
	}
	if unsettledRestore(restores) || (p.cl.SharedZFSFamily(schedule) && unsettledSharedBackup(backups, p.cl.SharedZFSFamily)) {
		// A concurrent TTL deletion may have removed the chosen parent's
		// ZFSBackup before the child recorded its prevSnapName.
		for _, stream := range streams {
			retained[stream.Backup] = true
		}
	}
	return retained, nil
}

func unsettledRestore(restores []velerov1api.Restore) bool {
	for _, restore := range restores {
		switch restore.Status.Phase {
		case velerov1api.RestorePhaseCompleted, velerov1api.RestorePhaseFailed,
			velerov1api.RestorePhaseFailedValidation, velerov1api.RestorePhasePartiallyFailed:
			continue
		default:
			return true
		}
	}
	return false
}

// An explicit DeleteSnapshot before TTL or an orphan stream without the
// matching live Velero record cannot create a retry ticket.
func expiredBackup(backups []velerov1api.Backup, schedule, current string, now time.Time) (*velerov1api.Backup, error) {
	var found *velerov1api.Backup
	for i := range backups {
		if backups[i].Name == current {
			if found != nil {
				return nil, errors.Errorf("ambiguous backup %s", current)
			}
			found = &backups[i]
		}
	}
	if found == nil || found.UID == "" || found.Status.Phase != velerov1api.BackupPhaseDeleting ||
		found.Labels[velerov1api.ScheduleNameLabel] != schedule || !cloud.ScheduledBackupName(schedule, current) ||
		found.Status.Expiration == nil || found.Status.Expiration.IsZero() || found.Status.Expiration.Time.After(now) {
		return nil, nil
	}
	return found, nil
}

func unsettledSharedBackup(backups []velerov1api.Backup, member func(string) bool) bool {
	for _, backup := range backups {
		if !settledBackupPhases[backup.Status.Phase] && member(backup.Labels[velerov1api.ScheduleNameLabel]) {
			return true
		}
	}
	return false
}

// deleteSnapshot removes one backup's ZFSBackup, then sweeps its family's
// expired streams from object storage. Both steps are idempotent, and any
// failure is returned so Velero records the deletion as failed.
func (p *Plugin) deleteSnapshot(snapshotID string) error {
	pvname, schdname, snapname, err := utils.GetInfoFromSnapshotID(snapshotID)
	if err != nil {
		return err
	}
	if p.cl.SharedZFSWrites(schdname) || p.cl.ExpiryRetry(schdname) {
		return p.withSweepLease(pvname, schdname, snapname)
	}
	return p.deleteAndSweep(pvname, schdname, snapname)
}

func (p *Plugin) deleteAndSweep(pvname, schdname, snapname string) error {
	bkpname := utils.GenerateResourceName(pvname, snapname)
	err := bkpbuilder.NewKubeclient().WithNamespace(p.namespace).Delete(bkpname)
	if err != nil && !k8serrors.IsNotFound(err) {
		return errors.Wrapf(err, "zfs: deleting ZFSBackup %s", bkpname)
	}
	var proof string
	sweep, err := p.cl.SweepLiveZFSFamily(pvname, schdname, snapname, func(streams []cloud.ZFSStream) (map[string]bool, error) {
		return p.retainedBackups(pvname, snapname, schdname, streams, &proof)
	})
	if err != nil {
		return errors.Wrapf(err, "zfs: sweeping schedule %q volume %s", schdname, pvname)
	}
	p.Log.Infof("zfs: swept schedule %q volume %s: deleted %v, protected %d", schdname, pvname, sweep.Deleted, len(sweep.Protected))
	deleted := false
	for _, name := range sweep.Deleted {
		if name == snapname {
			deleted = true
		}
	}
	if !p.cl.ExpiryRetry(schdname) {
		return nil
	}
	return p.cl.RetryExpiry(proof, deleted, func(volume, schedule string, streams []cloud.ZFSStream) (map[string]bool, error) {
		return p.retainedBackups(volume, "", schedule, streams, nil)
	})
}
