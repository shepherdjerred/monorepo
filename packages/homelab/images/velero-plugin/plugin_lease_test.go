package plugin

import (
	"context"
	"testing"
	"time"

	coordination "k8s.io/api/coordination/v1"
	k8serrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime/schema"
	typed "k8s.io/client-go/kubernetes/typed/coordination/v1"
)

type testLeases struct {
	typed.LeaseInterface
	held *coordination.Lease
}

func (l *testLeases) Create(_ context.Context, lease *coordination.Lease, _ metav1.CreateOptions) (*coordination.Lease, error) {
	if l.held != nil {
		return nil, k8serrors.NewAlreadyExists(schema.GroupResource{Resource: "leases"}, sweepLeaseName)
	}
	lease.ResourceVersion, lease.UID = "1", "fixture"
	l.held = lease.DeepCopy()
	return lease, nil
}

func (l *testLeases) Get(context.Context, string, metav1.GetOptions) (*coordination.Lease, error) {
	return l.held.DeepCopy(), nil
}

func (l *testLeases) Update(_ context.Context, lease *coordination.Lease, _ metav1.UpdateOptions) (*coordination.Lease, error) {
	if lease.ResourceVersion != l.held.ResourceVersion {
		return nil, k8serrors.NewConflict(schema.GroupResource{Resource: "leases"}, sweepLeaseName, nil)
	}
	lease.ResourceVersion = "2"
	l.held = lease.DeepCopy()
	return lease, nil
}

func TestSweepLeaseRejectsOverlapAndRecoversAfterCrash(t *testing.T) {
	ctx, leases, now := context.Background(), &testLeases{}, time.Now()
	first, err := acquireSweepLease(ctx, leases, now)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := acquireSweepLease(ctx, leases, now.Add(sweepDuration-1)); err == nil {
		t.Fatal("allowed overlapping sweeps")
	}
	next, err := acquireSweepLease(ctx, leases, now.Add(sweepDuration))
	if err != nil || first.ResourceVersion == next.ResourceVersion || *first.Spec.HolderIdentity == *next.Spec.HolderIdentity {
		t.Fatalf("failed to reclaim abandoned lease: %v", err)
	}
	leases.held.Spec.RenewTime = nil
	if _, err := acquireSweepLease(ctx, leases, now.Add(3*sweepDuration)); err == nil {
		t.Fatal("took over a malformed lease")
	}
}
