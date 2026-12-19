package main

import (
	"context"
	"errors"

	backend "go.woodpecker-ci.org/woodpecker/v3/pipeline/backend/types"
)

// fakeResources is a ResourceAPI over in-memory UIDs with injectable read and
// delete failures.
type fakeResources struct {
	uids               map[string]string
	readErr, deleteErr map[string]error
	deleted            []Record
}

func (a *fakeResources) UID(_ context.Context, r *Record) (string, error) {
	return a.uids[r.key()], a.readErr[r.key()]
}

func (a *fakeResources) Delete(_ context.Context, r *Record) error {
	if err := a.deleteErr[r.key()]; err != nil {
		return err
	}
	if r.UID == "" || a.uids[r.key()] != r.UID {
		return errors.New("UID precondition failed")
	}
	a.deleted = append(a.deleted, *r)
	delete(a.uids, r.key())
	return nil
}

func (a *fakeResources) Completed(ctx context.Context, r *Record) error {
	uid, err := a.UID(ctx, r)
	if err != nil {
		return err
	}
	if r.UID == "" || uid != r.UID {
		return errors.New("no exact terminal pod")
	}
	return nil
}

type fakeBackend struct {
	backend.Backend
	setup func() error
	wait  func() (*backend.State, error)
}

func (f *fakeBackend) SetupWorkflow(context.Context, *backend.Config, string) error { return f.setup() }

func (f *fakeBackend) WaitStep(context.Context, *backend.Step, string) (*backend.State, error) {
	return f.wait()
}
