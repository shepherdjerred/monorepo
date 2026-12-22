package caddys3proxy

import (
	"bytes"
	"errors"
	"io"
	"net/http"
	"path"
	"reflect"
	"strconv"
	"strings"
	"time"

	"github.com/aws/aws-sdk-go/aws"
	"github.com/aws/aws-sdk-go/service/s3"
	"github.com/caddyserver/caddy/v2/modules/caddyhttp"
	"go.uber.org/zap"
)

func (p S3Proxy) getS3Object(bucket, path string, headers, responseHeaders http.Header) (*s3.GetObjectOutput, error) {
	oi := &s3.GetObjectInput{
		Bucket: aws.String(bucket),
		Key:    aws.String(path),
	}

	if rg := headers.Get("Range"); rg != "" {
		oi = oi.SetRange(rg)
	}
	if ifMatch := headers.Get("If-Match"); ifMatch != "" {
		oi = oi.SetIfMatch(ifMatch)
	}
	if ifNoneMatch := headers.Get("If-None-Match"); ifNoneMatch != "" {
		oi = oi.SetIfNoneMatch(ifNoneMatch)
	}
	if ifModifiedSince := headers.Get("If-Modified-Since"); ifModifiedSince != "" {
		t, err := time.Parse(http.TimeFormat, ifModifiedSince)
		if err == nil {
			oi = oi.SetIfModifiedSince(t)
		}
	}
	if ifUnmodifiedSince := headers.Get("If-Unmodified-Since"); ifUnmodifiedSince != "" {
		t, err := time.Parse(http.TimeFormat, ifUnmodifiedSince)
		if err == nil {
			oi = oi.SetIfUnmodifiedSince(t)
		}
	}

	p.log.Debug("get from S3",
		zap.String("bucket", bucket),
		zap.String("key", path),
	)

	// TODO: GetObject could return the aws error InternalError, if that happens it is best practice to retry the
	// the call.  That retry logic should go here...
	req, obj := p.client.GetObjectRequest(oi)
	err := req.Send()
	copyConditionalHeaders(responseHeaders, req.HTTPResponse)
	return obj, err
}

func copyConditionalHeaders(dst http.Header, response *http.Response) {
	if response == nil || response.StatusCode != http.StatusNotModified {
		return
	}
	for _, name := range []string{"ETag", "Cache-Control", "Date", "Expires", "Vary", "Content-Location", "Last-Modified"} {
		for _, value := range response.Header.Values(name) {
			dst.Add(name, value)
		}
	}
}

func (p S3Proxy) PutHandler(w http.ResponseWriter, r *http.Request, key string) error {
	isDir := strings.HasSuffix(key, "/")
	if isDir || !p.EnablePut {
		err := errors.New("method not allowed")
		return caddyhttp.Error(http.StatusMethodNotAllowed, err)
	}

	// The request gives us r.Body a ReadCloser.  However, Put needs a ReadSeeker.
	// So we need to read the entire object in memory and create the ReadSeeker.
	// TODO: this will not work well for very large files - will run out of memory
	buf, err := io.ReadAll(r.Body)
	if err != nil {
		return convertToCaddyError(err)
	}

	oi := s3.PutObjectInput{
		Bucket:             aws.String(p.Bucket),
		Key:                aws.String(key),
		CacheControl:       makeAwsString(r.Header.Get("Cache-Control")),
		ContentDisposition: makeAwsString(r.Header.Get("Content-Disposition")),
		ContentEncoding:    makeAwsString(r.Header.Get("Content-Encoding")),
		ContentLanguage:    makeAwsString(r.Header.Get("Content-Language")),
		ContentType:        makeAwsString(r.Header.Get("Content-Type")),
		Body:               bytes.NewReader(buf),
	}
	po, err := p.client.PutObject(&oi)
	if err != nil {
		return convertToCaddyError(err)
	}

	setStrHeader(w, "ETag", po.ETag)

	return nil
}

func (p S3Proxy) DeleteHandler(w http.ResponseWriter, r *http.Request, key string) error {
	isDir := strings.HasSuffix(key, "/")
	if isDir || !p.EnableDelete {
		err := errors.New("method not allowed")
		return caddyhttp.Error(http.StatusMethodNotAllowed, err)
	}

	di := s3.DeleteObjectInput{
		Bucket: aws.String(p.Bucket),
		Key:    aws.String(key),
	}
	_, err := p.client.DeleteObject(&di)
	if err != nil {
		return convertToCaddyError(err)
	}

	return nil
}

func (p S3Proxy) BrowseHandler(w http.ResponseWriter, r *http.Request, key string) error {
	input := p.ConstructListObjInput(r, key)

	result, err := p.client.ListObjectsV2(&input)
	if err != nil {
		p.log.Debug("error in ListObjectsV2",
			zap.String("bucket", p.Bucket),
			zap.String("key", key),
			zap.String("err", err.Error()),
		)
		return convertToCaddyError(err)
	}

	pageObj := p.MakePageObj(result)

	if r.Header.Get("Content-type") == "application/json" {
		// Give JSON output of dir
		err = pageObj.GenerateJson(w)
	} else {
		// Generate html response of dir
		err = pageObj.GenerateHtml(w, p.dirTemplate)
	}
	if err != nil {
		return convertToCaddyError(err)
	}
	return nil
}

func (p S3Proxy) writeResponseFromGetObject(w http.ResponseWriter, obj *s3.GetObjectOutput) error {
	// Copy headers from AWS response to our response
	setStrHeader(w, "Cache-Control", obj.CacheControl)
	setStrHeader(w, "Content-Disposition", obj.ContentDisposition)
	setStrHeader(w, "Content-Encoding", obj.ContentEncoding)
	setStrHeader(w, "Content-Language", obj.ContentLanguage)
	setStrHeader(w, "Content-Range", obj.ContentRange)
	setStrHeader(w, "Content-Type", obj.ContentType)
	setStrHeader(w, "ETag", obj.ETag)
	setStrHeader(w, "Expires", obj.Expires)
	setTimeHeader(w, "Last-Modified", obj.LastModified)

	// Adds all custom headers which where used on this object
	for key, value := range obj.Metadata {
		setStrHeader(w, key, value)
	}

	// S3 supports byte-range requests and we forward Range headers through,
	// so advertise that to clients. Safari in particular refuses to play
	// video from origins that do not support ranges.
	w.Header().Set("Accept-Ranges", "bytes")

	// Preserve the authoritative object (or range) length before flushing.
	// io.Copy does not infer this for streamed bodies; Cloudflare needs it
	// to serve byte ranges for large archive downloads.
	if obj.ContentLength != nil {
		w.Header().Set("Content-Length", strconv.FormatInt(*obj.ContentLength, 10))
	}

	// When S3 served a partial object (Range request honored), the response
	// status must be 206 with the Content-Range header set above. This must
	// happen after all header writes: WriteHeader flushes the header set.
	if obj.ContentRange != nil && *obj.ContentRange != "" {
		w.WriteHeader(http.StatusPartialContent)
	} else {
		// io.Copy may use ResponseWriter.ReadFrom, which bypasses Caddy's
		// deferred response-header flush unless the status is written first.
		w.WriteHeader(http.StatusOK)
	}

	var err error
	if obj.Body != nil {
		_, err = io.Copy(w, obj.Body)
	}

	return err
}

func (p S3Proxy) GetHandler(w http.ResponseWriter, r *http.Request, fullPath string) error {
	// If file is hidden - return 404
	if fileHidden(fullPath, p.Hide) {
		return caddyhttp.Error(http.StatusNotFound, nil)
	}

	isDir := strings.HasSuffix(fullPath, "/")
	var obj *s3.GetObjectOutput
	var err error
	allIndexNotFound := false

	if isDir && len(p.IndexNames) > 0 {
		allIndexNotFound = true
		for _, indexPage := range p.IndexNames {
			indexPath := path.Join(fullPath, indexPage)
			obj, err = p.getS3Object(p.Bucket, indexPath, r.Header, w.Header())
			if err == nil {
				// We found an index!
				isDir = false
				break
			}
			// An index lookup that returns 304 IS a successful resolution —
			// the client's cached copy is current. Surface that immediately
			// instead of falling through to refetch the directory path (which
			// would 404 / 403 and discard the user's conditional request).
			// Fixes lindenlab/caddy-s3-proxy#63.
			caddyErr := convertToCaddyError(err)
			if caddyErr.StatusCode == http.StatusNotModified {
				return caddyErr
			}
			if isNotFoundError(err) {
				// Getting no such key here could be rather common
				// So only log a warning if we get any other type of error
				continue
			}
			allIndexNotFound = false
			p.log.Warn("error when looking for index",
				zap.String("bucket", p.Bucket),
				zap.String("key", fullPath),
				zap.String("err", err.Error()),
			)
		}
	}

	// If this is still a dir then browse or throw an error
	if isDir {
		if p.EnableBrowse {
			return p.BrowseHandler(w, r, fullPath)
		} else if allIndexNotFound {
			return caddyhttp.Error(http.StatusNotFound, err)
		} else {
			err = errors.New("can not view a directory")
			return caddyhttp.Error(http.StatusForbidden, err)
		}
	}

	// Get the obj from S3 (skip if we already did when looking for an index)
	if obj == nil {
		obj, err = p.getS3Object(p.Bucket, fullPath, r.Header, w.Header())
	}
	if err != nil {
		caddyErr := convertToCaddyError(err)
		if caddyErr.StatusCode == http.StatusNotFound {
			// Log as debug as this one may be quite common
			p.log.Debug("not found",
				zap.String("bucket", p.Bucket),
				zap.String("key", fullPath),
				zap.String("err", caddyErr.Error()),
			)
		} else if caddyErr.StatusCode != http.StatusNotModified {
			p.log.Error("failed to get object",
				zap.String("bucket", p.Bucket),
				zap.String("key", fullPath),
				zap.String("err", caddyErr.Error()),
			)
		}

		return caddyErr
	}

	return p.writeResponseFromGetObject(w, obj)
}

// HeadHandler serves HTTP HEAD requests. It mirrors GetHandler's path
// resolution (hide-list, directory-index lookup) but uses HeadObject so the
// object body is never fetched from S3 — only metadata. The response is
// headers-only, as required by RFC 9110 §9.3.2.
func (p S3Proxy) HeadHandler(w http.ResponseWriter, r *http.Request, fullPath string) error {
	if fileHidden(fullPath, p.Hide) {
		return caddyhttp.Error(http.StatusNotFound, nil)
	}

	isDir := strings.HasSuffix(fullPath, "/")
	var head *s3.HeadObjectOutput
	var err error
	allIndexNotFound := false

	if isDir && len(p.IndexNames) > 0 {
		allIndexNotFound = true
		for _, indexPage := range p.IndexNames {
			indexPath := path.Join(fullPath, indexPage)
			head, err = p.headS3Object(p.Bucket, indexPath, r.Header, w.Header())
			if err == nil {
				isDir = false
				break
			}
			caddyErr := convertToCaddyError(err)
			if caddyErr.StatusCode == http.StatusNotModified {
				return caddyErr
			}
			if isNotFoundError(err) {
				continue
			}
			allIndexNotFound = false
			p.log.Warn("error when looking for index",
				zap.String("bucket", p.Bucket),
				zap.String("key", fullPath),
				zap.String("err", err.Error()),
			)
		}
	}

	if isDir {
		if !p.EnableBrowse && allIndexNotFound {
			return caddyhttp.Error(http.StatusNotFound, err)
		}
		// HEAD on a directory has no meaningful response — there is no body to
		// describe. EnableBrowse renders an HTML listing which is body-only;
		// surface a 403 consistent with GET's behavior.
		return caddyhttp.Error(http.StatusForbidden, errors.New("can not view a directory"))
	}

	if head == nil {
		head, err = p.headS3Object(p.Bucket, fullPath, r.Header, w.Header())
	}
	if err != nil {
		caddyErr := convertToCaddyError(err)
		if caddyErr.StatusCode == http.StatusNotFound {
			p.log.Debug("not found",
				zap.String("bucket", p.Bucket),
				zap.String("key", fullPath),
				zap.String("err", caddyErr.Error()),
			)
		} else if caddyErr.StatusCode != http.StatusNotModified {
			p.log.Error("failed to head object",
				zap.String("bucket", p.Bucket),
				zap.String("key", fullPath),
				zap.String("err", caddyErr.Error()),
			)
		}
		return caddyErr
	}

	return p.writeResponseFromHeadObject(w, head)
}

func (p S3Proxy) headS3Object(bucket, key string, headers, responseHeaders http.Header) (*s3.HeadObjectOutput, error) {
	in := &s3.HeadObjectInput{
		Bucket: aws.String(bucket),
		Key:    aws.String(key),
	}

	if v := headers.Get("If-Match"); v != "" {
		in.IfMatch = aws.String(v)
	}
	if v := headers.Get("If-None-Match"); v != "" {
		in.IfNoneMatch = aws.String(v)
	}
	if v := headers.Get("If-Modified-Since"); v != "" {
		if t, err := time.Parse(http.TimeFormat, v); err == nil {
			in.IfModifiedSince = aws.Time(t)
		}
	}
	if v := headers.Get("If-Unmodified-Since"); v != "" {
		if t, err := time.Parse(http.TimeFormat, v); err == nil {
			in.IfUnmodifiedSince = aws.Time(t)
		}
	}

	p.log.Debug("head from S3",
		zap.String("bucket", bucket),
		zap.String("key", key),
	)

	req, obj := p.client.HeadObjectRequest(in)
	err := req.Send()
	copyConditionalHeaders(responseHeaders, req.HTTPResponse)
	return obj, err
}

func (p S3Proxy) writeResponseFromHeadObject(w http.ResponseWriter, obj *s3.HeadObjectOutput) error {
	setStrHeader(w, "Cache-Control", obj.CacheControl)
	setStrHeader(w, "Content-Disposition", obj.ContentDisposition)
	setStrHeader(w, "Content-Encoding", obj.ContentEncoding)
	setStrHeader(w, "Content-Language", obj.ContentLanguage)
	setStrHeader(w, "Content-Type", obj.ContentType)
	setStrHeader(w, "ETag", obj.ETag)
	setStrHeader(w, "Expires", obj.Expires)
	setTimeHeader(w, "Last-Modified", obj.LastModified)
	if obj.ContentLength != nil {
		w.Header().Set("Content-Length", strconv.FormatInt(*obj.ContentLength, 10))
	}
	for key, value := range obj.Metadata {
		setStrHeader(w, key, value)
	}
	return nil
}

func setStrHeader(w http.ResponseWriter, key string, value *string) {
	if value != nil && len(*value) > 0 {
		w.Header().Add(key, *value)
	}
}

func setTimeHeader(w http.ResponseWriter, key string, value *time.Time) {
	if value != nil && !reflect.DeepEqual(*value, time.Time{}) {
		w.Header().Add(key, value.UTC().Format(http.TimeFormat))
	}
}
