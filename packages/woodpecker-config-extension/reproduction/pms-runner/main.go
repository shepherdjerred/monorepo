package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/signal"
	"path/filepath"
	"reflect"
	"runtime/debug"
	"slices"
	"strings"
	"syscall"
	"time"

	"github.com/urfave/cli/v3"
	kubeBackend "go.woodpecker-ci.org/woodpecker/v3/pipeline/backend/kubernetes"
	backend "go.woodpecker-ci.org/woodpecker/v3/pipeline/backend/types"
	"go.woodpecker-ci.org/woodpecker/v3/pipeline/frontend/builder"
	"go.woodpecker-ci.org/woodpecker/v3/pipeline/frontend/metadata"
	"go.woodpecker-ci.org/woodpecker/v3/pipeline/frontend/yaml/compiler"
	runner "go.woodpecker-ci.org/woodpecker/v3/pipeline/runtime"
)

// Set only by the reviewed build. This binary accepts one plan, not arbitrary YAML.
var (
	runnerSource       string
	reviewedPlanSHA256 string
)

// maxStepLog bounds the stdout copied from one step.
const maxStepLog = 8 << 20

var errStepLogOverflow = errors.New("step log exceeded bounded output")

func compilePlan(p *Plan, yaml []byte) (*backend.Config, error) {
	m := metadata.Metadata{
		Repo: metadata.Repo{Name: "monorepo", Owner: "shepherdjerred", Branch: "main", CloneURL: "https://github.com/shepherdjerred/monorepo.git"},
		Curr: metadata.Pipeline{Event: "manual", Status: "success", Commit: metadata.Commit{Sha: p.Source, Branch: p.Branch, Ref: "refs/heads/" + p.Branch}},
		Sys:  metadata.System{Name: "pms-component-reproduction", Platform: "linux/amd64", Version: "3.21.0"},
	}
	b := builder.PipelineBuilder{
		Yamls:               []*builder.YamlFile{{Name: "media-pms-wire", Data: yaml}},
		RepoTrusted:         &metadata.TrustedConfiguration{Volumes: true},
		TrustedClonePlugins: []string{p.Steps[0].Image, p.Steps[1].Image},
		CompilerOptions:     []compiler.Option{compiler.WithPrefix("pms-" + p.RequestID), compiler.WithLocal(false), compiler.WithWorkspace("/woodpecker", "src")},
		GetWorkflowMetadata: func(*builder.Workflow) metadata.Metadata { return m },
	}
	items, err := b.Build()
	if err != nil {
		return nil, fmt.Errorf("compile workflow: %w", err)
	}
	if err := checkWorkflowItems(p, items); err != nil {
		return nil, err
	}
	config := items[0].Config
	if err := bindCompiledSteps(p, config, items[0].Labels); err != nil {
		return nil, err
	}
	return config, nil
}

// checkWorkflowItems requires one standalone, credentialless workflow routed
// to the reviewed pool and workspace.
func checkWorkflowItems(p *Plan, items []*builder.Item) error {
	if len(items) != 1 || items[0].ConcurrencyLimit != 1 || items[0].ConcurrencyGroup != "media-pms-wire" || len(items[0].DependsOn) != 0 {
		return errors.New("expected one standalone PMS workflow")
	}
	if items[0].Labels["backend"] != "kubernetes" || items[0].Labels["ci-pool"] != "pr" || items[0].Labels["kueue.x-k8s.io/priority-class"] != "ci-draft" {
		return errors.New("workflow routing differs")
	}
	if len(items[0].Config.Secrets) != 0 || items[0].Config.Volume != "pms-"+p.RequestID+"_default" {
		return errors.New("unexpected credentials/workspace")
	}
	return nil
}

// bindCompiledSteps checks each compiled step, in order, against the plan and
// gives it the planned UUID and the workflow labels.
func bindCompiledSteps(p *Plan, config *backend.Config, labels map[string]string) error {
	index := 0
	for _, stage := range config.Stages {
		if len(stage.Steps) != 1 {
			return errors.New("PMS stages must be sequential")
		}
		step := stage.Steps[0]
		if index >= len(p.Steps) {
			return errors.New("extra compiled step")
		}
		expected := &p.Steps[index]
		index++
		if err := validateStep(p, expected, step); err != nil {
			return fmt.Errorf("compiled step %s: %w", expected.Name, err)
		}
		step.UUID = expected.UUID
		step.WorkflowLabels = labels
	}
	if index != len(p.Steps) {
		return errors.New("missing compiled step")
	}
	return nil
}

// compiledSecurityContext is the security context a step's backend options may set.
type compiledSecurityContext struct {
	RunAsUser                *int64 `json:"runAsUser"`
	RunAsGroup               *int64 `json:"runAsGroup"`
	AllowPrivilegeEscalation *bool  `json:"allowPrivilegeEscalation"`
}

// compiledKubernetesOptions is the complete set of Kubernetes backend options a
// compiled step may carry; any other field fails decoding.
type compiledKubernetesOptions struct {
	Resources          map[string]map[string]string `json:"resources"`
	NodeSelector       map[string]string            `json:"nodeSelector"`
	Tolerations        []map[string]string          `json:"tolerations"`
	ServiceAccountName string                       `json:"serviceAccountName"`
	Labels             map[string]string            `json:"labels"`
	Annotations        map[string]string            `json:"annotations"`
	SecurityContext    *compiledSecurityContext     `json:"securityContext"`
}

type compiledBackendOptions struct {
	Kubernetes compiledKubernetesOptions `json:"kubernetes"`
}

func validateStep(p *Plan, expected *PlannedStep, s *backend.Step) error {
	expectedType := backend.StepTypeCommands
	if expected.Name == "clone" || isGoldenCleanup(expected.Name) {
		expectedType = backend.StepTypeClone
	}
	if s.Type != expectedType {
		return errors.New("compiled step role differs")
	}
	if !runsAsPlanned(s, expected) || !hasNoHostAccess(s) {
		return errors.New("compiled command/image/security differs")
	}
	if !hasPlannedSourceAndVolumes(p, expected, s) {
		return errors.New("compiled source/platform/volumes differ")
	}
	o, err := decodeKubernetesOptions(s)
	if err != nil {
		return err
	}
	if err := checkCompiledSecurityContext(expected, o.SecurityContext); err != nil {
		return err
	}
	if !hasReviewedPlacement(expected, o) {
		return errors.New("compiled resource/placement/tokenless policy differs")
	}
	return checkCompiledAttribution(p, expected, o)
}

// hasPlannedSourceAndVolumes reports whether s mounts exactly the workspace
// and planned volumes and builds the reviewed source on linux/amd64.
func hasPlannedSourceAndVolumes(p *Plan, expected *PlannedStep, s *backend.Step) bool {
	volumes := append([]string{"pms-" + p.RequestID + "_default:/woodpecker"}, expected.Volumes...)
	return slices.Equal(s.Volumes, volumes) && s.Environment["CI_COMMIT_SHA"] == p.Source && s.Environment["CI_SYSTEM_PLATFORM"] == "linux/amd64"
}

// hasReviewedPlacement reports whether o requests the planned resources on
// liskov's CI taint with the tokenless job account.
func hasReviewedPlacement(expected *PlannedStep, o *compiledKubernetesOptions) bool {
	return reflect.DeepEqual(o.Resources, expected.Resources) && reflect.DeepEqual(o.NodeSelector, map[string]string{"kubernetes.io/hostname": "liskov"}) &&
		o.ServiceAccountName == "woodpecker-job" && reflect.DeepEqual(o.Tolerations, []map[string]string{{"key": "ci", "operator": "Equal", "value": "only", "effect": "NoSchedule"}})
}

// runsAsPlanned reports whether s runs the planned image and commands, once,
// failing the workflow when it fails.
func runsAsPlanned(s *backend.Step, expected *PlannedStep) bool {
	return s.Name == expected.Name && s.Image == expected.Image && slices.Equal(s.Commands, expected.Commands) &&
		!s.Detached && !s.OnFailure && s.OnSuccess && s.Failure == "fail"
}

// hasNoHostAccess reports whether s has no privilege, credential, entrypoint,
// host, device, port or network override.
func hasNoHostAccess(s *backend.Step) bool {
	return !s.Privileged && len(s.SecretMapping) == 0 && reflect.ValueOf(s.AuthConfig).IsZero() && len(s.Entrypoint) == 0 &&
		len(s.ExtraHosts) == 0 && len(s.Tmpfs) == 0 && len(s.Devices) == 0 && len(s.Ports) == 0 && s.NetworkMode == ""
}

func decodeKubernetesOptions(s *backend.Step) (*compiledKubernetesOptions, error) {
	b, err := json.Marshal(s.BackendOptions)
	if err != nil {
		return nil, err
	}
	var options compiledBackendOptions
	d := json.NewDecoder(bytes.NewReader(b))
	d.DisallowUnknownFields()
	if err := d.Decode(&options); err != nil {
		return nil, err
	}
	return &options.Kubernetes, nil
}

func checkCompiledSecurityContext(expected *PlannedStep, security *compiledSecurityContext) error {
	if !isGoldenCleanup(expected.Name) {
		if security != nil {
			return errors.New("unexpected compiled security context")
		}
		return nil
	}
	if security == nil || !int64Zero(security.RunAsUser) || !int64Zero(security.RunAsGroup) || !boolIs(security.AllowPrivilegeEscalation, false) {
		return errors.New("golden cleanup security context differs")
	}
	return nil
}

func checkCompiledAttribution(p *Plan, expected *PlannedStep, o *compiledKubernetesOptions) error {
	label := "media-pms-wire"
	if expected.Name == "media-pms-native" {
		label = expected.Name
	}
	if !reflect.DeepEqual(o.Labels, map[string]string{"ci.sjer.red/step-key": label, "ci.sjer.red/commit": p.Source}) || o.Annotations["ci.sjer.red/branch"] != p.Branch || o.Annotations["ci.sjer.red/event"] != "manual" {
		return errors.New("compiled attribution differs")
	}
	return nil
}

func backendArguments(p *Plan) []string {
	return []string{
		"pms-runner", "--backend-k8s-namespace=woodpecker-ci", "--backend-k8s-namespace-per-org=false",
		"--backend-k8s-storage-class=ci-workspace", "--backend-k8s-volume-size=32G", "--backend-k8s-storage-rwx=true",
		"--backend-k8s-priority-class=batch-low", "--backend-k8s-allow-native-secrets=false",
		"--backend-k8s-pod-labels={\"kueue.x-k8s.io/queue-name\":\"default\"}",
		"--backend-k8s-pod-node-selector={\"kubernetes.io/hostname\":\"liskov\"}",
		"--backend-k8s-pod-tolerations=[{\"key\":\"ci\",\"operator\":\"Equal\",\"value\":\"only\",\"effect\":\"NoSchedule\"}]",
		"--backend-k8s-pod-labels-allow-from-step=true", "--backend-k8s-pod-annotations-allow-from-step=true",
		"--backend-k8s-pod-node-selector-allow-from-step=true", "--backend-k8s-pod-tolerations-allow-from-step=true",
		"--backend-k8s-service-account-name-allow-from-step=true", "--backend-k8s-permission-init-image=" + p.PermissionImage,
	}
}

// invocation is one parsed command line: the mode and the artifact names
// inside the shared artifact directory.
type invocation struct {
	cleanup                        bool
	planName, yamlName, ledgerName string
}

func run(ctx context.Context, args []string) error {
	if len(args) != 4 || (args[0] != "run" && args[0] != "cleanup") {
		return errors.New("usage: pms-runner run|cleanup PLAN YAML LEDGER")
	}
	if err := rejectBackendEnvironment(); err != nil {
		return err
	}
	root, err := openArtifacts(args[1], args[2], args[3])
	if err != nil {
		return err
	}
	inv := invocation{cleanup: args[0] == "cleanup", planName: filepath.Base(args[1]), yamlName: filepath.Base(args[2]), ledgerName: filepath.Base(args[3])}
	runErr := runFromArtifacts(ctx, root, inv)
	if err := errors.Join(runErr, root.Close()); err != nil {
		return fmt.Errorf("pms-runner %s: %w", args[0], err)
	}
	return nil
}

func runFromArtifacts(ctx context.Context, root *os.Root, inv invocation) error {
	loaded, err := loadPlan(root, inv.planName, inv.yamlName)
	if err != nil {
		return err
	}
	if provErr := checkProvenance(&loaded); provErr != nil {
		return provErr
	}
	config, err := compilePlan(&loaded.plan, loaded.yaml)
	if err != nil {
		return err
	}
	api, err := newKubeResources(ctx, &loaded.plan)
	if err != nil {
		return err
	}
	l, err := openLedger(root, inv.ledgerName, inv.cleanup)
	if err != nil {
		return err
	}
	b := &ownedBackend{api: api, ledger: l, plan: loaded.plan, hash: loaded.hash}
	runErr := execute(ctx, b, config, inv.cleanup)
	if err := errors.Join(runErr, l.file.Close()); err != nil {
		return fmt.Errorf("request %s: %w", loaded.plan.RequestID, err)
	}
	return nil
}

// checkProvenance requires the exact reviewed source, plan digest and pinned
// Woodpecker module this binary was built for.
func checkProvenance(loaded *loadedPlan) error {
	if loaded.plan.Source != runnerSource {
		return errors.New("runner must be built from the exact reviewed source revision")
	}
	if loaded.hash != reviewedPlanSHA256 {
		return errors.New("runner accepts only its compiled-in reviewed plan digest")
	}
	info, ok := debug.ReadBuildInfo()
	if !ok {
		return errors.New("missing build provenance")
	}
	pinned := false
	for _, dep := range info.Deps {
		if dep.Path == "go.woodpecker-ci.org/woodpecker/v3" {
			pinned = dep.Version == "v3.21.0" && dep.Replace == nil
		}
	}
	if !pinned {
		return errors.New("runner backend is not pinned Woodpecker v3.21.0")
	}
	return nil
}

// execute either recovers cleanup from the ledger or reserves, runs and then
// always cleans up the workflow.
func execute(ctx context.Context, b *ownedBackend, config *backend.Config, cleanup bool) error {
	if cleanup {
		return destroyWithin(ctx, b, config)
	}
	if err := b.reserve(ctx); err != nil {
		return err
	}
	b.Backend = kubeBackend.New()
	command := &cli.Command{Flags: b.Flags(), Action: func(ctx context.Context, c *cli.Command) error {
		return b.runWorkflow(context.WithValue(ctx, backend.CliCommand, c), config)
	}}
	runErr := command.Run(ctx, backendArguments(&b.plan))
	destroyErr := destroyWithin(ctx, b, config)
	if err := errors.Join(runErr, destroyErr, b.cleanupErr); err != nil {
		return fmt.Errorf("run workflow: %w", err)
	}
	return nil
}

// destroyWithin cleans up the workflow under its own two-minute budget, even
// after ctx is canceled.
func destroyWithin(ctx context.Context, b *ownedBackend, config *backend.Config) error {
	cleanupCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 2*time.Minute)
	defer cancel()
	return b.DestroyWorkflow(cleanupCtx, config, b.plan.RequestID)
}

func (b *ownedBackend) runWorkflow(ctx context.Context, config *backend.Config) error {
	if _, err := b.Load(ctx); err != nil {
		return fmt.Errorf("load Kubernetes backend: %w", err)
	}
	workCtx, cancel := context.WithTimeout(ctx, 20*time.Minute)
	defer cancel()
	r := runner.New(config, b, runner.WithContext(workCtx), runner.WithTaskUUID(b.plan.RequestID), runner.WithLogger(copyStepLog))
	if err := errors.Join(r.Run(context.WithoutCancel(ctx)), r.Err(), b.cleanupErr); err != nil {
		return fmt.Errorf("run steps: %w", err)
	}
	return nil
}

// copyStepLog copies only this credentialless lane's bounded stdout; the PMS
// harness sanitizes its report.
func copyStepLog(_ *backend.Step, logs io.ReadCloser) error {
	n, copyErr := io.Copy(os.Stdout, io.LimitReader(logs, maxStepLog+1))
	closeErr := logs.Close()
	var overflow error
	if n > maxStepLog {
		overflow = errStepLogOverflow
	}
	if err := errors.Join(copyErr, overflow, closeErr); err != nil {
		return fmt.Errorf("copy step log: %w", err)
	}
	return nil
}

func main() {
	os.Exit(exitCode())
}

func exitCode() int {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := run(ctx, os.Args[1:]); err != nil {
		if _, writeErr := os.Stderr.WriteString(strings.TrimSpace(err.Error()) + "\n"); writeErr != nil {
			return 2
		}
		return 1
	}
	return 0
}
