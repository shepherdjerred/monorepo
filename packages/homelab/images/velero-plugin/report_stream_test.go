package plugin

import "testing"

func TestStreamPanicIsRethrownUnchanged(t *testing.T) {
	sentinel := &struct{ value string }{"secret"}
	defer func() {
		if recover() != sentinel {
			t.Fatal("stream panic changed")
		}
	}()
	func() { defer reportStreamPanic(); panic(sentinel) }()
}
