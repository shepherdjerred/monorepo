package clouduploader

import (
	"encoding/json"
	"fmt"
	"io"
	"reflect"
	"testing"
)

const (
	monthly = "monthly-backup-v2"
	weekly  = "weekly-backup-v2"
	sixHour = "6hourly-backup-v2"
)

func sharedFixture(t *testing.T) *gcFixture {
	t.Helper()
	f := newGCFixture(t)
	f.c.backupPathPrefix = "isolated-recovery"
	f.c.age = testAgeKey(t, testPassphrase)
	if err := f.c.configureZFSChains(map[string]string{"chainMode": "shared-v2"}); err != nil {
		t.Fatal(err)
	}
	return f
}

func (f *gcFixture) encrypted(schedule, name string, to, from uint64, publish bool) string {
	f.t.Helper()
	key := f.c.GenerateRemoteFileWithSchd(pv, schedule, name)
	for object, data := range map[string][]byte{
		key:             sealed(f.t, f.c.age, zfsHeader(to, from, 70000)),
		key + ".zfsvol": []byte("{}"),
	} {
		if err := f.c.bucket.WriteAll(f.ctx, object, data, nil); err != nil {
			f.t.Fatal(err)
		}
	}
	if publish {
		if err := f.c.PublishZFSStream(pv, schedule, name); err != nil {
			f.t.Fatal(err)
		}
	}
	return key
}

func TestSharedWritesRequireExplicitEncryptedLocation(t *testing.T) {
	f := newGCFixture(t)
	mode := map[string]string{"chainMode": "shared-v2"}
	if err := f.c.configureZFSChains(mode); err == nil {
		t.Fatal("enabled plaintext shared writes")
	}
	f.c.age = testAgeKey(t, testPassphrase)
	if err := f.c.configureZFSChains(nil); err != nil || f.c.SharedZFSWrites(dailyN) || !f.c.SharedZFSFamily(dailyN) {
		t.Fatalf("reader-only mode: %v", err)
	}
	if err := f.c.configureZFSChains(map[string]string{"chainMode": "other"}); err == nil {
		t.Fatal("accepted unknown chain mode")
	}
	if err := f.c.configureZFSChains(mode); err != nil || f.c.SharedZFSWrites(daily) || f.c.SharedZFSWrites("") {
		t.Fatalf("legacy or manual schedule joined family: %v", err)
	}
}

func TestReaderOnlyPreservesV1Eligibility(t *testing.T) {
	f := sharedFixture(t)
	if err := f.c.configureZFSChains(nil); err != nil {
		t.Fatal(err)
	}
	points := names(dailyN, 1, 2, 3)
	f.encrypted(dailyN, points[0], 1, 0, true)
	key := f.encrypted(dailyN, points[1], 2, 1, true)
	f.encrypted(dailyN, points[2], 3, 0, true)
	other := backupName(weekly, 4)
	f.encrypted(weekly, other, 4, 0, true)
	data, err := f.c.bucket.ReadAll(f.ctx, key+".chain.json")
	var manifest ZFSStream
	if err != nil || json.Unmarshal(data, &manifest) != nil || manifest.Version != 1 {
		t.Fatalf("expected a v1 manifest: %v, %s", err, data)
	}
	if got, err := f.c.PreviousZFSStream(pv, dailyN, points[1], 6); err != nil || got != points[1] {
		t.Fatalf("legacy parent changed: %s %v", got, err)
	}
	retained := map[string]bool{points[1]: true}
	own, err := f.c.scheduleStreams(pv, dailyN, points[2])
	if err != nil {
		t.Fatal(err)
	}
	_, before, err := PlanZFSSweep(own, dailyN, points[2], retained)
	if err != nil {
		t.Fatal(err)
	}
	result, err := f.c.SweepZFSFamily(pv, dailyN, points[2], retained)
	if err != nil || !reflect.DeepEqual(result.Deleted, before) || !reflect.DeepEqual(before, points[2:]) ||
		!reflect.DeepEqual(result.Protected, points[:2]) || len(f.streamsOf(pv, weekly, other)) != 1 {
		t.Fatalf("reader widened eligibility: %+v %v", result, err)
	}
}

func TestSharedRestoreAndSweepAfterDisablingWrites(t *testing.T) {
	f := sharedFixture(t)
	schedules := []string{monthly, weekly, dailyN, sixHour}
	keys, points := []string{}, []string{}
	live := map[string]string{}
	for i, schedule := range schedules {
		point := backupName(schedule, i+1)
		parent, err := f.c.SharedZFSParent(pv, schedule, point, 3, live)
		if err != nil || (i == 0 && parent != "") || (i > 0 && parent != points[i-1]) {
			t.Fatalf("parent for %s: %q, %v", point, parent, err)
		}
		// The oldest stream is a legacy encrypted full without a manifest.
		key := f.encrypted(schedule, point, uint64(i+1), uint64(i), i != 0)
		live[point] = schedule
		keys, points = append(keys, key), append(points, point)
	}
	data, err := f.c.bucket.ReadAll(f.ctx, keys[3]+".chain.json")
	var manifest sharedManifest
	if err != nil || json.Unmarshal(data, &manifest) != nil || manifest.Version != 2 ||
		manifest.Volume != pv || manifest.Encryption != EncryptionAge || manifest.ParentKey != keys[2] ||
		manifest.Key != keys[3] || manifest.Schedule != sixHour || manifest.RecoveryPoint != "2026-10-04T02:30:00Z" {
		t.Fatalf("manifest=%s err=%v", data, err)
	}
	if err := f.c.configureZFSChains(nil); err != nil {
		t.Fatal(err)
	}
	if base, err := f.c.PreviousZFSStream(pv, sixHour, points[3], 11); err != nil || base != "" {
		t.Fatalf("rollback extended a shared chain: %s %v", base, err)
	}
	extra := backupName(monthly, 5)
	f.encrypted(monthly, extra, 5, 0, true)
	sweep, err := f.sweep(pv, monthly, points[0], points[3])
	if err != nil || !reflect.DeepEqual(sweep.Deleted, []string{extra}) || len(sweep.Protected) != len(points) {
		t.Fatalf("sweep=%+v err=%v", sweep, err)
	}
	chain, err := f.c.ZFSRestoreChain(pv, sixHour, points[3])
	if err != nil || len(chain) != len(points) {
		t.Fatalf("restore chain=%v err=%v", chain, err)
	}
	f.c.provider = GCP // in-memory bucket uses the non-S3 reader
	for i, step := range chain {
		f.c.file = f.c.GenerateRemoteFileWithSchd(pv, step.Schedule, step.Backup)
		if f.c.file != keys[i] {
			t.Fatalf("restore step %d: %s", i, f.c.file)
		}
		r, err := f.c.newRestoreStream()
		if err != nil {
			t.Fatal(err)
		}
		got, err := io.ReadAll(r)
		if closeErr := r.Close(); err != nil || closeErr != nil || !reflect.DeepEqual(got, zfsHeader(uint64(i+1), uint64(i), 70000)) {
			t.Fatalf("restore step %d: %v %v", i, err, closeErr)
		}
	}
	if _, err := f.c.ZFSRestoreChain(pv, weekly, points[3]); err == nil {
		t.Fatal("accepted target from wrong schedule")
	}
	sweep, err = f.sweep(pv, monthly, points[0])
	if err != nil || !reflect.DeepEqual(sweep.Deleted, points[:1]) {
		t.Fatalf("sweep exceeded owner: %+v %v", sweep, err)
	}
}

func TestSharedParentBoundsAndRetention(t *testing.T) {
	f := sharedFixture(t)
	live := map[string]string{}
	add := func(s, name string, to, from uint64) {
		f.encrypted(s, name, to, from, false)
		live[name] = s
	}
	add(monthly, monthly+"-20260701000000", 1, 0)
	add(sixHour, backupName(sixHour, 1), 2, 0)
	for i := 1; i <= maxSharedIncrements+1; i++ {
		from := uint64(i + 1)
		if i == 1 {
			from = 0
		}
		add(dailyN, backupName(dailyN, i), uint64(i+2), from)
	}
	for _, tc := range []struct {
		schedule, target string
		incremental      uint64
		want             string
	}{
		{monthly, backupName(monthly, 2), 2, ""}, // aged out, no shorter-lived parent
		{weekly, backupName(weekly, 2), 3, ""},
		{dailyN, backupName(dailyN, 3), 1, ""}, // same-cadence rotation
		{dailyN, backupName(dailyN, 3), 2, backupName(dailyN, 2)},
		{dailyN, backupName(dailyN, 13), 20, ""}, // global depth wins even with a larger VSL limit
	} {
		t.Run(fmt.Sprintf("%s-%d", tc.target, tc.incremental), func(t *testing.T) {
			got, err := f.c.SharedZFSParent(pv, tc.schedule, tc.target, tc.incremental, live)
			if err != nil || got != tc.want {
				t.Fatalf("parent=%s want=%s err=%v", got, tc.want, err)
			}
		})
	}
}

func TestSharedSweepRejectsUncertainEdges(t *testing.T) {
	for _, failure := range []string{"missing metadata", "wrong metadata", "missing parent", "missing child", "duplicate GUID"} {
		t.Run(failure, func(t *testing.T) {
			f := sharedFixture(t)
			root, point := backupName(weekly, 1), backupName(dailyN, 2)
			parent := f.encrypted(weekly, root, 1, 0, true)
			child := f.encrypted(dailyN, point, 2, 1, true)
			f.encrypted(weekly, backupName(weekly, 3), 3, 0, false)
			var err error
			switch failure {
			case "missing metadata":
				err = f.c.bucket.Delete(f.ctx, child+".chain.json")
			case "wrong metadata":
				err = f.c.bucket.WriteAll(f.ctx, child+".chain.json", []byte("{}"), nil)
			case "missing parent":
				err = f.c.bucket.Delete(f.ctx, parent)
			case "missing child":
				err = f.c.bucket.Delete(f.ctx, child)
			case "duplicate GUID":
				f.encrypted(monthly, backupName(monthly, 4), 1, 0, false)
			}
			if err != nil {
				t.Fatal(err)
			}
			before := f.keys()
			if _, err := f.sweep(pv, weekly, root, point); err == nil || !reflect.DeepEqual(before, f.keys()) {
				t.Fatalf("sweep did not fail closed: %v", err)
			}
		})
	}
}
