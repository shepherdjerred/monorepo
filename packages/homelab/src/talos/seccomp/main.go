// Generate the reviewed Talos patch from containerd's unmodified Linux baseline.
// Build GOOS=linux GOARCH=amd64 CGO_ENABLED=0, then execute on Linux amd64.
// Required version arguments are observed runtime versions, never defaults.
package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	_ "embed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"log"
	"os"
	"os/exec"
	"runtime"
	"runtime/debug"
	"strings"

	seccomp "github.com/containerd/containerd/v2/contrib/seccomp"
	specs "github.com/opencontainers/runtime-spec/specs-go"
)

//go:embed promotion-policy.json
var policyJSON []byte

// bunPath is the Bun runtime the inspected worker image runs Codex with.
const bunPath = "/usr/local/bin/bun"

// policies is the reviewed provenance for every profile the node carries.
// Selected names the one the promotion chart references; the generator emits
// exactly the profile named by --profile-name.
type policies struct {
	Selected string   `json:"selected"`
	Profiles []policy `json:"profiles"`
}

type policy struct {
	ProfileName       string               `json:"profileName"`
	Patch             string               `json:"patch"`
	Architecture      string               `json:"architecture"`
	TalosVersion      string               `json:"talosVersion"`
	ContainerdVersion string               `json:"containerdVersion"`
	CodexVersion      string               `json:"codexVersion"`
	BubblewrapVersion string               `json:"bubblewrapVersion"`
	BaselineSHA256    string               `json:"baselineSha256"`
	Capabilities      []string             `json:"capabilities"`
	Delta             []specs.LinuxSyscall `json:"delta"`
}

// options are the parsed command-line arguments: the requested profile, the
// observed runtime versions keyed like policy versions, and the Codex entrypoint.
type options struct {
	profileName string
	observed    map[string]string
	codexCLI    string
}

func parseOptions(args []string) (options, error) {
	flags := flag.NewFlagSet("promotion-seccomp", flag.ContinueOnError)
	profileName := flags.String("profile-name", "", "required reviewed profile name to generate")
	observed := map[string]*string{}
	for _, name := range []string{"talos", "containerd", "codex", "bubblewrap"} {
		observed[name] = flags.String(name+"-version", "", "required observed runtime version (without v prefix)")
	}
	codexCLI := flags.String("codex-cli", "", "required installed Codex JavaScript entrypoint in the inspected worker image")
	if err := flags.Parse(args); err != nil {
		return options{}, fmt.Errorf("parse arguments: %w", err)
	}
	if flags.NArg() != 0 {
		return options{}, errors.New("unexpected positional arguments")
	}
	if *codexCLI == "" {
		return options{}, errors.New("requires --codex-cli for inspecting the actual worker image")
	}
	parsed := options{profileName: *profileName, observed: map[string]string{}, codexCLI: *codexCLI}
	for name, value := range observed {
		parsed.observed[name] = *value
	}
	return parsed, nil
}

func loadPolicy(name string) (*policy, error) {
	var all policies
	decoder := json.NewDecoder(bytes.NewReader(policyJSON))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&all); err != nil {
		return nil, fmt.Errorf("decode promotion-policy.json: %w", err)
	}
	var selected *policy
	matches := 0
	for i := range all.Profiles {
		if all.Profiles[i].ProfileName == name {
			selected = &all.Profiles[i]
			matches++
		}
	}
	if matches != 1 {
		return nil, fmt.Errorf("--profile-name %q must name exactly one reviewed profile", name)
	}
	return selected, nil
}

// checkRuntime requires the observed versions, platform and installed tools to
// be exactly the reviewed ones.
func checkRuntime(ctx context.Context, p *policy, opts options) error {
	expected := map[string]string{"talos": p.TalosVersion, "containerd": p.ContainerdVersion, "codex": p.CodexVersion, "bubblewrap": p.BubblewrapVersion}
	for name, version := range expected {
		if opts.observed[name] != version {
			return fmt.Errorf("%s runtime version %q differs from reviewed %q; review and regenerate policy", name, opts.observed[name], version)
		}
	}
	if runtime.GOOS != "linux" || runtime.GOARCH != p.Architecture {
		return fmt.Errorf("requires Linux/%s; got %s/%s", p.Architecture, runtime.GOOS, runtime.GOARCH)
	}
	if err := probeVersion(exec.CommandContext(ctx, "bwrap", "--version"), "bubblewrap "+p.BubblewrapVersion); err != nil {
		return err
	}
	return probeVersion(exec.CommandContext(ctx, bunPath, opts.codexCLI, "--version"), "codex-cli "+p.CodexVersion)
}

func probeVersion(command *exec.Cmd, want string) error {
	output, err := command.Output()
	if err != nil {
		return fmt.Errorf("runtime version probe %s failed: %w", command.Path, err)
	}
	if got := strings.TrimSpace(string(output)); got != want {
		return fmt.Errorf("runtime version probe returned %q; expected %q", got, want)
	}
	return nil
}

// checkProvenance requires this binary to embed the reviewed, unreplaced
// containerd module.
func checkProvenance(p *policy) error {
	build, ok := debug.ReadBuildInfo()
	if !ok {
		return errors.New("missing Go dependency provenance")
	}
	found := false
	for _, dep := range build.Deps {
		if dep.Path == "github.com/containerd/containerd/v2" {
			found = dep.Replace == nil && dep.Version == "v"+p.ContainerdVersion
		}
	}
	if !found {
		return errors.New("containerd generator dependency differs from reviewed version")
	}
	return nil
}

// profileJSON returns containerd's baseline profile for the reviewed
// capabilities plus the reviewed delta, after checking the baseline hash.
func profileJSON(p *policy) ([]byte, error) {
	profile := seccomp.DefaultProfile(&specs.Spec{Process: &specs.Process{Capabilities: &specs.LinuxCapabilities{Bounding: p.Capabilities}}})
	baseline, err := json.Marshal(profile)
	if err != nil {
		return nil, fmt.Errorf("encode containerd baseline: %w", err)
	}
	sum := sha256.Sum256(baseline)
	if hex.EncodeToString(sum[:]) != p.BaselineSHA256 {
		return nil, errors.New("containerd baseline differs from reviewed hash; inspect architecture, kernel and capabilities")
	}
	profile.Syscalls = append(profile.Syscalls, p.Delta...)
	encoded, err := json.MarshalIndent(profile, "", "  ")
	if err != nil {
		return nil, fmt.Errorf("encode generated profile: %w", err)
	}
	return encoded, nil
}

// renderPatch renders the Talos machine-config patch carrying encoded as the
// named seccomp profile.
func renderPatch(p *policy, encoded []byte) string {
	var out strings.Builder
	out.WriteString("# Generated from seccomp/promotion-policy.json and the pinned upstream Go module.\n")
	out.WriteString("# Install/read back this node prerequisite BEFORE promotion workload opt-in.\n")
	fmt.Fprintf(&out, "# Reviewed Talos %s, containerd %s, Codex %s, installed system Bubblewrap %s; Linux/%s.\n", p.TalosVersion, p.ContainerdVersion, p.CodexVersion, p.BubblewrapVersion, p.Architecture)
	out.WriteString("machine:\n  seccompProfiles:\n    - name: " + p.ProfileName + "\n      value:\n")
	for line := range strings.SplitSeq(string(encoded), "\n") {
		out.WriteString("        " + line + "\n")
	}
	return out.String()
}

func generate(ctx context.Context, args []string) (string, error) {
	opts, err := parseOptions(args)
	if err != nil {
		return "", err
	}
	p, err := loadPolicy(opts.profileName)
	if err != nil {
		return "", err
	}
	if err := checkRuntime(ctx, p, opts); err != nil {
		return "", err
	}
	if err := checkProvenance(p); err != nil {
		return "", err
	}
	encoded, err := profileJSON(p)
	if err != nil {
		return "", err
	}
	return renderPatch(p, encoded), nil
}

func main() {
	log.SetFlags(0)
	patch, err := generate(context.Background(), os.Args[1:])
	if errors.Is(err, flag.ErrHelp) {
		return
	}
	if err != nil {
		log.Print(err)
		os.Exit(1)
	}
	if _, err := os.Stdout.WriteString(patch); err != nil {
		log.Print(fmt.Errorf("write patch: %w", err))
		os.Exit(1)
	}
}
