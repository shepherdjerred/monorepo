package clouduploader

import (
	"io"
	"time"

	er "github.com/openebs/velero-plugin/pkg/errorreporting"
	velero "github.com/vmware-tanzu/velero/pkg/plugin/velero"
)

type reportedObjectStore struct{ *AgeObjectStore }

var _ velero.ObjectStore = (*reportedObjectStore)(nil)

func (o *reportedObjectStore) Init(c map[string]string) (err error) {
	defer er.Observe("object.init", &err)
	return o.AgeObjectStore.Init(c)
}

func (o *reportedObjectStore) PutObject(bucket, key string, body io.Reader) (err error) {
	defer er.Observe("object.put", &err)
	return o.AgeObjectStore.PutObject(bucket, key, body)
}

func (o *reportedObjectStore) ObjectExists(bucket, key string) (exists bool, err error) {
	defer er.Observe("object.exists", &err)
	return o.AgeObjectStore.ObjectExists(bucket, key)
}

// GetObject suppresses expected missing-object NotFound errors from Errors
// reporting because Velero routinely probes optional backup metadata objects,
// while still returning the NotFound error intact to Velero.
func (o *reportedObjectStore) GetObject(bucket, key string) (reader io.ReadCloser, err error) {
	defer er.ObserveAllowNotFound("object.get", &err)
	reader, err = o.AgeObjectStore.GetObject(bucket, key)
	if err == nil {
		reader = &reportedReader{ReadCloser: reader}
	}
	return reader, err
}

type reportedReader struct{ io.ReadCloser }

func (r *reportedReader) Read(b []byte) (n int, err error) {
	defer er.Observe("object.read", &err)
	return r.ReadCloser.Read(b)
}

func (r *reportedReader) Close() (err error) {
	defer er.Observe("object.close", &err)
	return r.ReadCloser.Close()
}

func (o *reportedObjectStore) ListCommonPrefixes(bucket, prefix, delimiter string) (result []string, err error) {
	defer er.Observe("object.list-prefixes", &err)
	return o.AgeObjectStore.ListCommonPrefixes(bucket, prefix, delimiter)
}

func (o *reportedObjectStore) ListObjects(bucket, prefix string) (result []string, err error) {
	defer er.Observe("object.list", &err)
	return o.AgeObjectStore.ListObjects(bucket, prefix)
}

func (o *reportedObjectStore) DeleteObject(bucket, key string) (err error) {
	defer er.Observe("object.delete", &err)
	return o.AgeObjectStore.DeleteObject(bucket, key)
}

// Signed URLs are deliberately unsupported for encrypted objects. Preserve
// that expected error without reporting it, but still report a panic.
func (o *reportedObjectStore) CreateSignedURL(bucket, key string, ttl time.Duration) (string, error) {
	defer er.RecoverPanic("object.signed-url")
	return o.AgeObjectStore.CreateSignedURL(bucket, key, ttl)
}
