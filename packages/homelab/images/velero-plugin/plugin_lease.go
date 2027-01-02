// SPDX-License-Identifier: Apache-2.0
package plugin

import (
	"context"
	"fmt"
	"time"

	"github.com/openebs/velero-plugin/pkg/velero"
	coordination "k8s.io/api/coordination/v1"
	k8serrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/util/uuid"
	typed "k8s.io/client-go/kubernetes/typed/coordination/v1"
)

const (
	sweepLeaseName    = "velero-zfs-expiry"
	sweepDuration     = 5 * time.Minute
	leaseSafetyMargin = 30 * time.Second
)

// A single lease covers every cadence, including a retry for a different PV.
// Object-store requests have a hard deadline inside the lease, so no worker
// can keep sweeping after another process takes over an abandoned lease.
func (p *Plugin) withSweepLease(volume, schedule, backup string) error {
	ns, err := velero.Namespace()
	if err != nil {
		return err
	}
	leases := p.K8sClient.CoordinationV1().Leases(ns)
	now := time.Now()
	ctx, cancel := context.WithDeadline(context.Background(), now.Add(sweepDuration-leaseSafetyMargin))
	defer cancel()
	lease, err := acquireSweepLease(ctx, leases, now)
	if err != nil {
		return fmt.Errorf("acquiring ZFS expiry lease: %w", err)
	}
	worker := *p
	worker.cl = p.cl.WithSweepContext(ctx)
	err = worker.deleteAndSweep(volume, schedule, backup)
	cancel()
	// Even a slow caller can never release a successor's lease. On a crash,
	// the next callback can reclaim the stale record via resourceVersion.
	releaseCtx, stop := context.WithTimeout(context.Background(), 10*time.Second)
	defer stop()
	releaseErr := leases.Delete(releaseCtx, sweepLeaseName, metav1.DeleteOptions{
		Preconditions: &metav1.Preconditions{UID: &lease.UID, ResourceVersion: &lease.ResourceVersion},
	})
	if err != nil {
		return err
	}
	return releaseErr
}

func acquireSweepLease(ctx context.Context, leases typed.LeaseInterface, now time.Time) (*coordination.Lease, error) {
	holder := string(uuid.NewUUID())
	seconds := int32(sweepDuration / time.Second)
	stamp := metav1.NewMicroTime(now)
	lease := &coordination.Lease{
		ObjectMeta: metav1.ObjectMeta{Name: sweepLeaseName},
		Spec: coordination.LeaseSpec{
			HolderIdentity: &holder, LeaseDurationSeconds: &seconds, AcquireTime: &stamp, RenewTime: &stamp,
		},
	}
	created, err := leases.Create(ctx, lease, metav1.CreateOptions{})
	if !k8serrors.IsAlreadyExists(err) {
		return created, err
	}
	current, err := leases.Get(ctx, sweepLeaseName, metav1.GetOptions{})
	if err != nil {
		return nil, err
	}
	if current.ResourceVersion == "" || current.UID == "" || current.Spec.RenewTime == nil ||
		current.Spec.LeaseDurationSeconds == nil || *current.Spec.LeaseDurationSeconds != seconds ||
		current.Spec.HolderIdentity == nil || *current.Spec.HolderIdentity == "" {
		return nil, fmt.Errorf("unrecognized expiry lease")
	}
	if now.Before(current.Spec.RenewTime.Time.Add(sweepDuration)) {
		return nil, fmt.Errorf("another ZFS expiry sweep is in progress")
	}
	current.Spec = lease.Spec
	return leases.Update(ctx, current, metav1.UpdateOptions{})
}
