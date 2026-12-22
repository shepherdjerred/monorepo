package caddys3proxy

import (
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"github.com/aws/aws-sdk-go/aws"
	"github.com/aws/aws-sdk-go/service/s3"
)

type jTestCase struct {
	root     string
	path     string
	expected string
}

func TestJoinPath(t *testing.T) {
	testCases := []jTestCase{
		{
			root:     "",
			path:     "/foo",
			expected: "/foo",
		},
		{
			root:     "",
			path:     "/",
			expected: "/",
		},
		{
			root:     "/",
			path:     "/",
			expected: "/",
		},
		{
			root:     "/",
			path:     "/foo",
			expected: "/foo",
		},
		{
			root:     "/cat",
			path:     "/dog",
			expected: "/cat/dog",
		},
		{
			root:     "/cat/",
			path:     "/dog",
			expected: "/cat/dog",
		},
		{
			root:     "/cat/",
			path:     "/dog/",
			expected: "/cat/dog/",
		},
		{
			root:     "",
			path:     "/dog/",
			expected: "/dog/",
		},
	}
	for _, tc := range testCases {
		r := joinPath(tc.root, tc.path)
		if r != tc.expected {
			t.Errorf("When joining '%s' and '%s' we expected '%s' but got '%s'", tc.root, tc.path, tc.expected, r)
		}
	}
}

func TestFileHidden(t *testing.T) {
	for i, tc := range []struct {
		inputHide []string
		inputPath string
		expect    bool
	}{
		{
			inputHide: nil,
			inputPath: "",
			expect:    false,
		},
		{
			inputHide: []string{".gitignore"},
			inputPath: "/.gitignore",
			expect:    true,
		},
		{
			inputHide: []string{".git"},
			inputPath: "/.gitignore",
			expect:    false,
		},
		{
			inputHide: []string{"/.git"},
			inputPath: "/.gitignore",
			expect:    false,
		},
		{
			inputHide: []string{".git"},
			inputPath: "/.git",
			expect:    true,
		},
		{
			inputHide: []string{".git"},
			inputPath: "/.git/foo",
			expect:    true,
		},
		{
			inputHide: []string{".git"},
			inputPath: "/foo/.git/bar",
			expect:    true,
		},
		{
			inputHide: []string{"/prefix"},
			inputPath: "/prefix/foo",
			expect:    true,
		},
		{
			inputHide: []string{"/foo/*/bar"},
			inputPath: "/foo/asdf/bar",
			expect:    true,
		},
		{
			inputHide: []string{"/foo"},
			inputPath: "/foo",
			expect:    true,
		},
		{
			inputHide: []string{"/foo"},
			inputPath: "/foobar",
			expect:    false,
		},
	} {
		// for Windows' sake
		tc.inputPath = filepath.FromSlash(tc.inputPath)
		for i := range tc.inputHide {
			tc.inputHide[i] = filepath.FromSlash(tc.inputHide[i])
		}

		actual := fileHidden(tc.inputPath, tc.inputHide)
		if actual != tc.expect {
			t.Errorf("Test %d: Is %s hidden in %v? Got %t but expected %t",
				i, tc.inputPath, tc.inputHide, actual, tc.expect)
		}
	}
}

func TestWriteResponseFromGetObjectFullObject(t *testing.T) {
	p := S3Proxy{}
	w := httptest.NewRecorder()
	obj := &s3.GetObjectOutput{
		ContentType: aws.String("video/mp4"),
		Body:        io.NopCloser(strings.NewReader("full body")),
	}

	if err := p.writeResponseFromGetObject(w, obj); err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if w.Code != http.StatusOK {
		t.Errorf("expected 200 for full object, got %d", w.Code)
	}
	if got := w.Header().Get("Accept-Ranges"); got != "bytes" {
		t.Errorf("expected Accept-Ranges: bytes, got %q", got)
	}
	if got := w.Body.String(); got != "full body" {
		t.Errorf("unexpected body %q", got)
	}
}

func TestWriteResponseFromGetObjectPartialContent(t *testing.T) {
	p := S3Proxy{}
	w := httptest.NewRecorder()
	obj := &s3.GetObjectOutput{
		ContentType:  aws.String("video/mp4"),
		ContentRange: aws.String("bytes 0-99/276000"),
		Body:         io.NopCloser(strings.NewReader("partial body")),
	}

	if err := p.writeResponseFromGetObject(w, obj); err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if w.Code != http.StatusPartialContent {
		t.Errorf("expected 206 for range response, got %d", w.Code)
	}
	if got := w.Header().Get("Content-Range"); got != "bytes 0-99/276000" {
		t.Errorf("expected Content-Range to survive WriteHeader ordering, got %q", got)
	}
	if got := w.Header().Get("Content-Type"); got != "video/mp4" {
		t.Errorf("expected Content-Type to survive WriteHeader ordering, got %q", got)
	}
	if got := w.Header().Get("Accept-Ranges"); got != "bytes" {
		t.Errorf("expected Accept-Ranges: bytes, got %q", got)
	}
	if got := w.Body.String(); got != "partial body" {
		t.Errorf("unexpected body %q", got)
	}
}
