package plugin

import er "github.com/openebs/velero-plugin/pkg/errorreporting"

func reportStreamPanic() {
	if value := recover(); value != nil {
		er.ReportPanic("stream.panic")
		panic(value)
	}
}
