package main

import (
	er "github.com/openebs/velero-plugin/pkg/errorreporting"
	velero "github.com/vmware-tanzu/velero/pkg/plugin/velero"
	"k8s.io/apimachinery/pkg/runtime"
)

type reportedSnapshotter struct{ velero.VolumeSnapshotter }

var _ velero.VolumeSnapshotter = (*reportedSnapshotter)(nil)

func (p *reportedSnapshotter) Init(c map[string]string) (err error) {
	defer er.Observe("snapshot.init", &err)
	return p.VolumeSnapshotter.Init(c)
}

func (p *reportedSnapshotter) CreateVolumeFromSnapshot(id, typ, az string, iops *int64) (result string, err error) {
	defer er.Observe("snapshot.restore", &err)
	return p.VolumeSnapshotter.CreateVolumeFromSnapshot(id, typ, az, iops)
}

func (p *reportedSnapshotter) GetVolumeInfo(id, az string) (typ string, iops *int64, err error) {
	defer er.Observe("snapshot.info", &err)
	return p.VolumeSnapshotter.GetVolumeInfo(id, az)
}

func (p *reportedSnapshotter) CreateSnapshot(id, az string, tags map[string]string) (result string, err error) {
	defer er.Observe("snapshot.create", &err)
	return p.VolumeSnapshotter.CreateSnapshot(id, az, tags)
}

func (p *reportedSnapshotter) DeleteSnapshot(id string) (err error) {
	defer er.Observe("snapshot.delete", &err)
	return p.VolumeSnapshotter.DeleteSnapshot(id)
}

func (p *reportedSnapshotter) GetVolumeID(pv runtime.Unstructured) (id string, err error) {
	defer er.Observe("snapshot.get-volume-id", &err)
	return p.VolumeSnapshotter.GetVolumeID(pv)
}

func (p *reportedSnapshotter) SetVolumeID(pv runtime.Unstructured, id string) (result runtime.Unstructured, err error) {
	defer er.Observe("snapshot.set-volume-id", &err)
	return p.VolumeSnapshotter.SetVolumeID(pv, id)
}
