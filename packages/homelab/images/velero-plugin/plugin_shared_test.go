package plugin

import (
	"reflect"
	"testing"
	"time"

	apis "github.com/openebs/zfs-localpv/pkg/apis/openebs.io/zfs/v1"
	velerov1api "github.com/vmware-tanzu/velero/pkg/apis/velero/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

func TestLiveZFSSnapshotsAreCompletedAndVolumeBound(t *testing.T) {
	candidate := func(name string) apis.ZFSBackup {
		b := zfsBackup(volume, name, "")
		b.Status = apis.BKPZFSStatusDone
		b.Labels = map[string]string{VeleroSchdKey: schedule, VeleroVolKey: volume}
		return b
	}
	deleting, failed := candidate("deleting"), candidate("failed")
	deleting.DeletionTimestamp = &metav1.Time{}
	failed.Status = apis.BKPZFSStatusFailed
	wrongLabel, wrongVolume := candidate("wrong-label"), candidate("wrong-volume")
	wrongLabel.Labels[VeleroVolKey] = "other"
	wrongVolume.Spec.VolumeName = "other"
	live := liveZFSSnapshots(volume, []apis.ZFSBackup{candidate(current), deleting, failed, wrongLabel, wrongVolume})
	if !reflect.DeepEqual(live, map[string]string{current: schedule}) {
		t.Fatalf("live=%v", live)
	}
}

func TestCrossScheduleSelectionWindow(t *testing.T) {
	member := func(s string) bool { return s == schedule || s == "weekly-backup-v2" }
	for phase, want := range map[velerov1api.BackupPhase]bool{
		velerov1api.BackupPhaseInProgress: true,
		"UnknownPhase":                    true,
		velerov1api.BackupPhaseDeleting:   false,
		velerov1api.BackupPhaseCompleted:  false,
	} {
		backups := []velerov1api.Backup{veleroBackup("weekly", "weekly-backup-v2", phase)}
		if unsettledSharedBackup(backups, member) != want {
			t.Errorf("phase %q: expected unsettled=%v", phase, want)
		}
	}
}

func TestUnknownAndActiveRestoresHoldSweep(t *testing.T) {
	for phase, want := range map[velerov1api.RestorePhase]bool{
		velerov1api.RestorePhaseInProgress: true,
		velerov1api.RestorePhaseNew:        true,
		"WaitingForPluginOperations":       true,
		"":                                 true,
		velerov1api.RestorePhaseCompleted:  false,
		velerov1api.RestorePhaseFailed:     false,
	} {
		restore := velerov1api.Restore{}
		restore.Status.Phase = phase
		if unsettledRestore([]velerov1api.Restore{restore}) != want {
			t.Fatalf("phase %q: expected hold=%v", phase, want)
		}
	}
}

func TestOnlyExpiredDeletingVeleroBackupCanIssueRetry(t *testing.T) {
	now := time.Now()
	expired := veleroBackup(current, schedule, velerov1api.BackupPhaseDeleting)
	expired.UID = "fixture-uid"
	expired.Status.Expiration = &metav1.Time{Time: now.Add(-time.Hour)}
	missing, unrelated, live := expired, expired, expired
	missing.Status.Expiration = nil
	unrelated.Labels = map[string]string{velerov1api.ScheduleNameLabel: "other"}
	live.Status.Phase = velerov1api.BackupPhaseCompleted
	for _, list := range [][]velerov1api.Backup{nil, {missing}, {unrelated}, {live}} {
		if got, err := expiredBackup(list, schedule, current, now); err != nil || got != nil {
			t.Fatalf("ineligible proof: %v %v", got, err)
		}
	}
	if got, _ := expiredBackup([]velerov1api.Backup{expired}, schedule, current, now.Add(-2*time.Hour)); got != nil {
		t.Fatal("accepted an early explicit deletion")
	}
	if got, err := expiredBackup([]velerov1api.Backup{expired}, schedule, current, now); err != nil || got == nil {
		t.Fatalf("missing TTL proof: %v", err)
	}
	if _, err := expiredBackup([]velerov1api.Backup{expired, expired}, schedule, current, now); err == nil {
		t.Fatal("accepted ambiguous backup")
	}
}
