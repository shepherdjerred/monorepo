package provider_test

import (
	"encoding/json"
	"fmt"
	"os"
	"strings"
)

var mockErrorFormatJSON bool

func stripMockErrorFormat(args []string) []string {
	if len(args) >= 2 && args[0] == "--error-format" {
		mockErrorFormatJSON = args[1] == "json"
		return args[2:]
	}
	return args
}

func emitError(msg string) int {
	if mockErrorFormatJSON {
		errType := "command_failed"
		exitCode := 1
		if strings.HasPrefix(msg, "404 not found:") {
			errType = "resource_not_found"
			exitCode = 4
		}
		envelope := map[string]any{
			"schema_version": 1,
			"error": map[string]any{
				"type":      errType,
				"exit_code": exitCode,
				"message":   msg,
			},
		}
		_ = json.NewEncoder(os.Stderr).Encode(envelope)
		return exitCode
	}
	_, _ = fmt.Fprintln(os.Stderr, msg)
	return 1
}
