// SPDX-License-Identifier: Apache-2.0
package plugin

import (
	apis "github.com/openebs/zfs-localpv/pkg/apis/openebs.io/zfs/v1"
	"github.com/openebs/zfs-localpv/pkg/builder/bkpbuilder"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

func liveZFSSnapshots(volume string, backups []apis.ZFSBackup) map[string]string {
	live := map[string]string{}
	for _, backup := range backups {
		if backup.Status == apis.BKPZFSStatusDone && backup.DeletionTimestamp == nil &&
			backup.Spec.VolumeName == volume && backup.Labels[VeleroVolKey] == volume {
			live[backup.Spec.SnapName] = backup.Labels[VeleroSchdKey]
		}
	}
	return live
}

func (p *Plugin) sharedParent(volume, schedule, target string) (string, error) {
	backups, err := bkpbuilder.NewKubeclient().WithNamespace(p.namespace).List(metav1.ListOptions{
		LabelSelector: VeleroVolKey + "=" + volume,
	})
	if err != nil {
		return "", err
	}
	return p.cl.SharedZFSParent(volume, schedule, target, p.incremental, liveZFSSnapshots(volume, backups.Items))
}
