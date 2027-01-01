// Renders the Alertmanager ops-email.tmpl exactly as Alertmanager would
// (text/template for subject and text, html/template for HTML).
//
// Usage: go run alertmanager-render.go <template-file> [single|multi]
//
// Shared by the cdk8s alertmanager-routing test and the ops-model preview
// gallery so both exercise the real template.
package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	htmltemplate "html/template"
	"os"
	"path/filepath"
	texttemplate "text/template"
)

// Alert represents a single Alertmanager alert entry.
type Alert struct {
	Status      string
	Labels      map[string]string
	Annotations map[string]string
}

// Alerts is a slice of Alertmanager alerts.
type Alerts []Alert

// Firing returns only the alerts currently in the firing state.
func (a Alerts) Firing() Alerts {
	var out Alerts
	for _, item := range a {
		if item.Status == "firing" {
			out = append(out, item)
		}
	}
	return out
}

// Data is the Alertmanager notification template payload.
type Data struct {
	Receiver     string
	Status       string
	Alerts       Alerts
	CommonLabels map[string]string
}

func singleData() Data {
	return Data{
		Receiver: "mail-fallback",
		Status:   "firing",
		CommonLabels: map[string]string{
			"alertname":                "TemporalWorkflowNondeterministic",
			"severity":                 "critical",
			"alert_dashboard_fallback": "true",
		},
		Alerts: Alerts{
			{
				Status: "firing",
				Labels: map[string]string{
					"alertname":                "TemporalWorkflowNondeterministic",
					"severity":                 "critical",
					"namespace":                "temporal",
					"pod":                      "temporal-worker-7b9d8f-abc12",
					"node":                     "torvalds",
					"workflow_type":            "runHomelabAudit",
					"task_queue":               "monorepo-workflows",
					"instance":                 "10.244.0.48:9100",
					"job":                      "temporal-worker-metrics",
					"endpoint":                 "http-metrics",
					"prometheus":               "prometheus/prometheus-kube-prometheus-prometheus",
					"alert_dashboard_fallback": "true",
				},
				Annotations: map[string]string{
					"summary":     "Workflow stuck after a code change",
					"description": "Workflow runHomelabAudit on queue monorepo-workflows failed replay due to a nondeterministic code change. Pause the worker rollout and test replay before shipping a fix.",
				},
			},
		},
	}
}

func multiData() Data {
	return Data{
		Receiver: "mail-fallback",
		Status:   "firing",
		CommonLabels: map[string]string{
			"alert_dashboard_fallback": "true",
		},
		Alerts: Alerts{
			{
				Status: "firing",
				Labels: map[string]string{
					"alertname": "TemporalWorkflowNondeterministic",
					"severity":  "critical",
					"namespace": "temporal",
					"pod":       "temporal-worker-7b9d8f-abc12",
					"node":      "torvalds",
				},
				Annotations: map[string]string{
					"summary":     "Workflow stuck after a code change",
					"description": "A workflow failed replay due to a nondeterministic code change. Pause the worker rollout and test replay before shipping a fix.",
				},
			},
			{
				Status: "firing",
				Labels: map[string]string{
					"alertname":             "PersistentVolumeFillingUp",
					"severity":              "warning",
					"namespace":             "ci",
					"persistentvolumeclaim": "woodpecker-cache-pvc",
				},
				Annotations: map[string]string{
					"summary":     "CI cache disk is 83% full",
					"description": "The Woodpecker CI cache volume will fill up in about 9 days.",
				},
			},
			{
				Status: "firing",
				Labels: map[string]string{
					"alertname":  "ZfsPoolDegraded",
					"severity":   "warning",
					"node":       "liskov",
					"zpool_name": "tank",
				},
				Annotations: map[string]string{
					"summary": "ZFS pool tank is degraded",
				},
			},
		},
	}
}

func renderTemplates(templatePath string, data Data) (map[string]string, error) {
	cleanPath := filepath.Clean(templatePath)
	root, err := os.OpenRoot(filepath.Dir(cleanPath))
	if err != nil {
		return nil, fmt.Errorf("open template dir for %q: %w", cleanPath, err)
	}
	defer func() { _ = root.Close() }()

	// Alertmanager provides stringSlice in its template functions.
	funcs := map[string]any{
		"stringSlice": func(s ...string) []string { return s },
	}
	baseName := filepath.Base(cleanPath)
	tt, err := texttemplate.New("ops").Funcs(funcs).ParseFS(root.FS(), baseName)
	if err != nil {
		return nil, fmt.Errorf("parse text template: %w", err)
	}
	ht, err := htmltemplate.New("ops").Funcs(funcs).ParseFS(root.FS(), baseName)
	if err != nil {
		return nil, fmt.Errorf("parse html template: %w", err)
	}

	var subjBuf, textBuf, htmlBuf bytes.Buffer
	if execErr := tt.ExecuteTemplate(&subjBuf, "ops.email.subject", data); execErr != nil {
		return nil, fmt.Errorf("render subject: %w", execErr)
	}
	if execErr := tt.ExecuteTemplate(&textBuf, "ops.email.text", data); execErr != nil {
		return nil, fmt.Errorf("render text: %w", execErr)
	}
	if execErr := ht.ExecuteTemplate(&htmlBuf, "ops.email.html", data); execErr != nil {
		return nil, fmt.Errorf("render html: %w", execErr)
	}
	return map[string]string{
		"subject": subjBuf.String(),
		"text":    textBuf.String(),
		"html":    htmlBuf.String(),
	}, nil
}

func render(args []string) ([]byte, error) {
	if len(args) < 1 {
		return nil, errors.New("usage: alertmanager-render <template-file> [single|multi]")
	}
	data := singleData()
	if len(args) > 1 && args[1] == "multi" {
		data = multiData()
	}
	rendered, err := renderTemplates(args[0], data)
	if err != nil {
		return nil, err
	}
	out, err := json.Marshal(rendered)
	if err != nil {
		return nil, fmt.Errorf("marshal rendered output: %w", err)
	}
	return out, nil
}

func main() {
	out, err := render(os.Args[1:])
	if err != nil {
		_, _ = fmt.Fprintf(os.Stderr, "alertmanager-render: %v\n", err)
		os.Exit(1)
	}
	if _, err = os.Stdout.Write(out); err != nil {
		_, _ = fmt.Fprintf(os.Stderr, "alertmanager-render: write output: %v\n", err)
		os.Exit(1)
	}
}
