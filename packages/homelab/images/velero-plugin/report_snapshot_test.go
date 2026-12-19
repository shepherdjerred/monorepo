package main

import (
	"errors"
	"testing"

	"k8s.io/apimachinery/pkg/runtime"
)

type snapshotStub struct{ err error }

func (s snapshotStub) Init(map[string]string) error { return s.err }
func (s snapshotStub) CreateVolumeFromSnapshot(string, string, string, *int64) (string, error) {
	return "volume", s.err
}

func (s snapshotStub) GetVolumeInfo(string, string) (string, *int64, error) {
	return "type", nil, s.err
}
func (s snapshotStub) IsVolumeReady(string, string) (bool, error) { return true, s.err }
func (s snapshotStub) CreateSnapshot(string, string, map[string]string) (string, error) {
	return "snap", s.err
}
func (s snapshotStub) DeleteSnapshot(string) error                      { return s.err }
func (s snapshotStub) GetVolumeID(runtime.Unstructured) (string, error) { return "id", s.err }
func (s snapshotStub) SetVolumeID(p runtime.Unstructured, _ string) (runtime.Unstructured, error) {
	return p, s.err
}

func TestSnapshotWrapperPreservesError(t *testing.T) {
	original := errors.New("private")
	p := &reportedSnapshotter{snapshotStub{original}}
	if _, err := p.CreateSnapshot("secret", "", nil); err != original {
		t.Fatal("error changed")
	}
}
