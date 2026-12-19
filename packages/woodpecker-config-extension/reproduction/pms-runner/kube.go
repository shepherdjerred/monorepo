package main

import (
	"context"
	"errors"
	"fmt"
	"os"
	"reflect"
	"slices"
	"strings"
	"time"

	core "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/apimachinery/pkg/util/wait"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/tools/clientcmd"
)

const namespace = "woodpecker-ci"

type kubeResources struct {
	client kubernetes.Interface
	plan   Plan
}

func newKubeResources(ctx context.Context, p *Plan) (*kubeResources, error) {
	if os.Getenv("KUBERNETES_SERVICE_HOST") != "" {
		return nil, errors.New("operator reproduction must run outside the cluster")
	}
	path := os.Getenv("KUBECONFIG")
	if path == "" {
		path = os.Getenv("HOME") + "/.kube/config"
	}
	// This is the same public config loader and path rule as pinned backend 3.21.
	config, err := clientcmd.BuildConfigFromFlags("", path)
	if err != nil {
		return nil, fmt.Errorf("load kubeconfig: %w", err)
	}
	config.Timeout = 20 * time.Second
	client, err := kubernetes.NewForConfig(config)
	if err != nil {
		return nil, fmt.Errorf("create Kubernetes client: %w", err)
	}
	account, err := client.CoreV1().ServiceAccounts(namespace).Get(ctx, "woodpecker-job", metav1.GetOptions{})
	if err != nil {
		return nil, fmt.Errorf("read job service account: %w", err)
	}
	if err := validateJobAccount(account, p); err != nil {
		return nil, err
	}
	return &kubeResources{client, *p}, nil
}

func validateJobAccount(account *core.ServiceAccount, p *Plan) error {
	if account.Name != "woodpecker-job" || account.Namespace != namespace || !boolIs(account.AutomountServiceAccountToken, false) {
		return errors.New("job account is not the exact tokenless identity")
	}
	if !matchesImagePullSecrets(account.ImagePullSecrets, p.JobImagePullSecrets) {
		return errors.New("job account image pull references differ from the reviewed plan")
	}
	return nil
}

func matchesImagePullSecrets(actual []core.LocalObjectReference, expected []string) bool {
	if len(actual) != len(expected) {
		return false
	}
	for i, reference := range actual {
		if reference.Name != expected[i] {
			return false
		}
	}
	return true
}

// boolIs reports whether v is set to want.
func boolIs(v *bool, want bool) bool { return v != nil && *v == want }

// int64Is reports whether v is set to want.
func int64Is(v *int64, want int64) bool { return v != nil && *v == want }

// isGoldenCleanup names the two clone-role steps that run as root to clear and
// finalize the golden checkout.
func isGoldenCleanup(name string) bool { return name == "clear-golden" || name == "finalize-clone" }

// UID returns the live UID of r once its object matches the reviewed shape,
// or "" when the object does not exist.
func (k *kubeResources) UID(ctx context.Context, r *Record) (string, error) {
	var uid types.UID
	var err error
	switch r.Resource {
	case "pods":
		uid, err = k.podUID(ctx, r.Name)
	case "services":
		uid, err = k.serviceUID(ctx, r.Name)
	case "persistentvolumeclaims":
		uid, err = k.claimUID(ctx, r)
	default:
		return "", errors.New("unknown resource kind")
	}
	if apierrors.IsNotFound(err) {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	if uid == "" {
		return "", errors.New("empty Kubernetes UID")
	}
	return string(uid), nil
}

func (k *kubeResources) podUID(ctx context.Context, name string) (types.UID, error) {
	p, err := k.client.CoreV1().Pods(namespace).Get(ctx, name, metav1.GetOptions{})
	if err != nil {
		return "", fmt.Errorf("read pod %s: %w", name, err)
	}
	if err := k.validPod(p); err != nil {
		return "", err
	}
	return p.UID, nil
}

func (k *kubeResources) serviceUID(ctx context.Context, name string) (types.UID, error) {
	s, err := k.client.CoreV1().Services(namespace).Get(ctx, name, metav1.GetOptions{})
	if err != nil {
		return "", fmt.Errorf("read service %s: %w", name, err)
	}
	if s.Name != "wp-hsvc-"+k.plan.RequestID || s.Spec.ClusterIP != "None" || !reflect.DeepEqual(s.Spec.Selector, map[string]string{"woodpecker-ci.org/task-uuid": k.plan.RequestID}) || len(s.Spec.Ports) != 0 {
		return "", errors.New("headless service identity changed")
	}
	return s.UID, nil
}

func (k *kubeResources) claimUID(ctx context.Context, r *Record) (types.UID, error) {
	p, err := k.client.CoreV1().PersistentVolumeClaims(namespace).Get(ctx, r.Name, metav1.GetOptions{})
	if err != nil {
		return "", fmt.Errorf("read persistent volume claim %s: %w", r.Name, err)
	}
	if r.State == "shared" {
		if !slices.Contains(k.plan.caches(), r.Name) {
			return "", errors.New("unknown shared cache")
		}
	} else if !k.isWorkspaceClaim(p) {
		return "", errors.New("workspace identity changed")
	}
	return p.UID, nil
}

func (k *kubeResources) isWorkspaceClaim(p *core.PersistentVolumeClaim) bool {
	quantity := p.Spec.Resources.Requests[core.ResourceStorage]
	return p.Name == "pms-"+k.plan.RequestID+"-default" && p.Spec.StorageClassName != nil && *p.Spec.StorageClassName == "ci-workspace" &&
		slices.Equal(p.Spec.AccessModes, []core.PersistentVolumeAccessMode{core.ReadWriteMany}) && quantity.Cmp(resource.MustParse("32G")) == 0
}

func (k *kubeResources) validPod(p *core.Pod) error {
	expected := k.plannedStep(p.Name)
	if expected == nil {
		return errors.New("pod outside request")
	}
	if err := k.checkPodAttribution(p, expected); err != nil {
		return err
	}
	if !k.hasReviewedPlacement(p) || !k.isIsolated(p) {
		return errors.New("pod isolation/policy changed")
	}
	if err := k.checkPodVolumes(p); err != nil {
		return err
	}
	if err := checkPodContainer(&p.Spec.Containers[0], expected); err != nil {
		return err
	}
	for i := range p.Spec.InitContainers {
		if p.Spec.InitContainers[i].Image != k.plan.PermissionImage {
			return errors.New("unreviewed permission image")
		}
	}
	return nil
}

// plannedStep returns the planned step whose pod is named name, or nil.
func (k *kubeResources) plannedStep(name string) *PlannedStep {
	var expected *PlannedStep
	for i := range k.plan.Steps {
		if name == "wp-"+k.plan.Steps[i].UUID {
			expected = &k.plan.Steps[i]
		}
	}
	return expected
}

func (k *kubeResources) checkPodAttribution(p *core.Pod, expected *PlannedStep) error {
	labels := map[string]string{"woodpecker-ci.org/task-uuid": k.plan.RequestID, "kueue.x-k8s.io/queue-name": "default", "kueue.x-k8s.io/priority-class": "ci-draft", "ci.sjer.red/step-key": "media-pms-wire", "ci.sjer.red/commit": k.plan.Source}
	if expected.Name == "media-pms-native" {
		labels["ci.sjer.red/step-key"] = expected.Name
	}
	for name, value := range labels {
		if p.Labels[name] != value {
			return fmt.Errorf("pod attribution differs: %s", name)
		}
	}
	return nil
}

func (k *kubeResources) hasReviewedPlacement(p *core.Pod) bool {
	return p.Annotations["ci.sjer.red/branch"] == k.plan.Branch && p.Annotations["ci.sjer.red/event"] == "manual" &&
		p.Spec.NodeSelector["kubernetes.io/hostname"] == "liskov" && p.Spec.NodeSelector[core.LabelArchStable] == "amd64" &&
		p.Spec.PriorityClassName == "batch-low" && p.Spec.ServiceAccountName == "woodpecker-job"
}

func (k *kubeResources) isIsolated(p *core.Pod) bool {
	return !boolIs(p.Spec.AutomountServiceAccountToken, true) && !p.Spec.HostNetwork && !p.Spec.HostPID && !p.Spec.HostIPC &&
		len(p.Spec.Containers) == 1 && len(p.Spec.EphemeralContainers) == 0 && matchesImagePullSecrets(p.Spec.ImagePullSecrets, k.plan.JobImagePullSecrets)
}

func (k *kubeResources) checkPodVolumes(p *core.Pod) error {
	allowed := append([]string{"pms-" + k.plan.RequestID + "-default"}, k.plan.caches()...)
	for i := range p.Spec.Volumes {
		claim := p.Spec.Volumes[i].PersistentVolumeClaim
		if claim == nil || !slices.Contains(allowed, claim.ClaimName) {
			return errors.New("unexpected pod volume")
		}
	}
	return nil
}

func checkPodContainer(container *core.Container, expected *PlannedStep) error {
	if container.Image != expected.Image || len(container.EnvFrom) != 0 {
		return errors.New("pod image or environment source changed")
	}
	for _, env := range container.Env {
		if env.ValueFrom != nil {
			return errors.New("credential reference in tokenless pod")
		}
	}
	security := container.SecurityContext
	if security != nil && boolIs(security.Privileged, true) {
		return errors.New("privileged pod")
	}
	if isGoldenCleanup(expected.Name) && !runsAsRootWithoutEscalation(security) {
		return errors.New("golden cleanup pod security context differs")
	}
	return checkPodResources(container, expected)
}

func runsAsRootWithoutEscalation(security *core.SecurityContext) bool {
	return security != nil && int64Is(security.RunAsUser, 0) && int64Is(security.RunAsGroup, 0) && boolIs(security.AllowPrivilegeEscalation, false)
}

func checkPodResources(container *core.Container, expected *PlannedStep) error {
	for name, expectedValues := range expected.Resources {
		actual := container.Resources.Requests
		if name == "limits" {
			actual = container.Resources.Limits
		}
		for key, value := range expectedValues {
			quantity := actual[core.ResourceName(key)]
			if quantity.Cmp(resource.MustParse(value)) != 0 {
				return errors.New("pod resources changed")
			}
		}
	}
	return nil
}

func (k *kubeResources) Completed(ctx context.Context, r *Record) error {
	if r.State != "owned" || r.UID == "" {
		return errors.New("terminal step has no owned UID")
	}
	p, err := k.client.CoreV1().Pods(namespace).Get(ctx, r.Name, metav1.GetOptions{})
	if err != nil {
		return fmt.Errorf("read terminal pod %s: %w", r.Name, err)
	}
	if string(p.UID) != r.UID {
		return errors.New("terminal pod UID changed")
	}
	if err := k.validPod(p); err != nil {
		return err
	}
	if p.Status.Phase != core.PodSucceeded || len(p.Status.ContainerStatuses) != 1 || p.Status.ContainerStatuses[0].State.Terminated == nil || p.Status.ContainerStatuses[0].State.Terminated.ExitCode != 0 {
		return errors.New("PMS step did not terminate successfully")
	}
	return nil
}

func (k *kubeResources) Delete(ctx context.Context, r *Record) error {
	if r.State != "owned" || r.UID == "" || slices.Contains(k.plan.caches(), r.Name) {
		return errors.New("delete requires request-owned UID")
	}
	if err := k.deleteWithUID(ctx, r); err != nil {
		return err
	}
	err := wait.PollUntilContextTimeout(ctx, 250*time.Millisecond, 30*time.Second, true, func(ctx context.Context) (bool, error) {
		current, err := k.UID(ctx, r)
		if err != nil {
			return false, err
		}
		if current == "" {
			return true, nil
		}
		if current != r.UID {
			return false, errors.New("UID replaced while waiting for deletion")
		}
		return false, nil
	})
	if err != nil {
		return fmt.Errorf("wait for deletion of %s: %w", r.key(), err)
	}
	return nil
}

// deleteWithUID deletes r by exact name with its recorded UID as a
// precondition; an object that is already gone is not an error.
func (k *kubeResources) deleteWithUID(ctx context.Context, r *Record) error {
	uid := types.UID(r.UID)
	grace := int64(20)
	opts := metav1.DeleteOptions{Preconditions: &metav1.Preconditions{UID: &uid}, GracePeriodSeconds: &grace}
	var err error
	switch r.Resource {
	case "pods":
		err = k.client.CoreV1().Pods(namespace).Delete(ctx, r.Name, opts)
	case "services":
		err = k.client.CoreV1().Services(namespace).Delete(ctx, r.Name, opts)
	case "persistentvolumeclaims":
		err = k.client.CoreV1().PersistentVolumeClaims(namespace).Delete(ctx, r.Name, opts)
	default:
		return errors.New("unknown delete kind")
	}
	if err != nil && !apierrors.IsNotFound(err) {
		return fmt.Errorf("delete %s: %w", r.key(), err)
	}
	return nil
}

func rejectBackendEnvironment() error {
	for _, env := range os.Environ() {
		if strings.HasPrefix(env, "WOODPECKER_") {
			return errors.New("operator runner refuses ambient Woodpecker overrides")
		}
	}
	return nil
}
