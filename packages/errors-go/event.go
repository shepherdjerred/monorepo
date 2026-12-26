package errorsgo

import (
	"encoding/json"
	"fmt"
	"runtime"
	"slices"
)

const (
	maxCauses = 16
	maxFrames = 64
)

// Event describes one failure. Every text in it is scrubbed before it is sent.
type Event struct {
	// Message says what the program was doing.
	Message string
	// Err is reported with its type, its message and its whole chain of causes.
	Err error
	// Stack comes from CaptureStack, because a Go error has no stack of its own.
	Stack []uintptr
	// Environment defaults to production.
	Environment string
	Release     string
	// Tags hold searchable context, such as service, operation, requestId and
	// traceId. Never pass request bodies, headers or user details.
	Tags map[string]string
	// Fingerprint groups events into issues when the default does not fit.
	Fingerprint []string
}

type wireEvent struct {
	Message     string            `json:"message,omitempty"`
	Level       string            `json:"level"`
	Platform    string            `json:"platform"`
	Environment string            `json:"environment"`
	Release     string            `json:"release,omitempty"`
	Tags        map[string]string `json:"tags,omitempty"`
	Fingerprint []string          `json:"fingerprint,omitempty"`
	Exception   *wireExceptions   `json:"exception,omitempty"`
}

type wireExceptions struct {
	Values []wireException `json:"values"`
}

type wireException struct {
	Type       string          `json:"type"`
	Value      string          `json:"value"`
	Stacktrace *wireStacktrace `json:"stacktrace,omitempty"`
}

type wireStacktrace struct {
	Frames []wireFrame `json:"frames"`
}

type wireFrame struct {
	Function string `json:"function"`
	Filename string `json:"filename"`
	Line     int    `json:"lineno"`
}

// CaptureStack records the calling goroutine's stack. Call it where the failure
// is noticed, before handing the report to another goroutine.
func CaptureStack() []uintptr {
	counters := make([]uintptr, maxFrames)
	// Skip runtime.Callers and CaptureStack.
	return counters[:runtime.Callers(2, counters)]
}

func marshalEvent(event *Event) ([]byte, error) {
	environment := event.Environment
	if environment == "" {
		environment = "production"
	}
	encoded, err := json.Marshal(wireEvent{
		Message:     ScrubText(event.Message),
		Level:       "error",
		Platform:    "go",
		Environment: environment,
		Release:     event.Release,
		Tags:        ScrubTags(event.Tags),
		Fingerprint: event.Fingerprint,
		Exception:   describeError(event.Err, event.Stack),
	})
	if err != nil {
		return nil, fmt.Errorf("encode errors event: %w", err)
	}
	return encoded, nil
}

// describeError lists the deepest cause first, as the protocol expects, and
// gives the stack to the outermost error.
func describeError(err error, stack []uintptr) *wireExceptions {
	if err == nil {
		return nil
	}
	chain := errorChain(err)
	values := make([]wireException, 0, len(chain))
	for _, cause := range slices.Backward(chain) {
		values = append(values, wireException{Type: fmt.Sprintf("%T", cause), Value: ScrubText(cause.Error())})
	}
	values[len(values)-1].Stacktrace = describeStack(stack)
	return &wireExceptions{Values: values}
}

// errorChain lists err and everything it wraps, outermost first.
func errorChain(err error) []error {
	chain := []error{err}
	for index := 0; index < len(chain) && len(chain) < maxCauses; index++ {
		chain = append(chain, causesOf(chain[index])...)
	}
	return chain[:min(len(chain), maxCauses)]
}

// causesOf also follows Cause and OrigErr, which pkg/errors and the AWS SDK used
// before the standard library had Unwrap.
func causesOf(err error) []error {
	var causes []error
	switch wrapper := any(err).(type) {
	case interface{ Unwrap() error }:
		causes = []error{wrapper.Unwrap()}
	case interface{ Unwrap() []error }:
		causes = wrapper.Unwrap()
	case interface{ Cause() error }:
		causes = []error{wrapper.Cause()}
	case interface{ OrigErr() error }:
		causes = []error{wrapper.OrigErr()}
	}
	return slices.DeleteFunc(slices.Clone(causes), func(cause error) bool { return cause == nil })
}

func describeStack(stack []uintptr) *wireStacktrace {
	if len(stack) == 0 {
		return nil
	}
	described := make([]wireFrame, 0, len(stack))
	frames := runtime.CallersFrames(stack)
	for {
		frame, more := frames.Next()
		described = append(described, wireFrame{Function: frame.Function, Filename: frame.File, Line: frame.Line})
		if !more {
			break
		}
	}
	slices.Reverse(described)
	return &wireStacktrace{Frames: described}
}
