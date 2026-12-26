package plugin

import er "github.com/openebs/velero-plugin/pkg/errorreporting"

func reportStreamPanic() {
	if value := recover(); value != nil {
		er.ReportPanic("stream.panic", value)
		panic(value)
	}
}
