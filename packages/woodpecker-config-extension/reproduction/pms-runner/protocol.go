package main

import (
	"bufio"
	"bytes"
	"crypto/sha256"
	_ "embed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/xeipuuv/gojsonschema"
)

//go:embed protocol.schema.json
var protocolSchema []byte

type Plan struct {
	Kind                    string            `json:"kind"`
	SchemaVersion           int               `json:"schemaVersion"`
	Source                  string            `json:"source"`
	Branch                  string            `json:"branch"`
	RequestID               string            `json:"requestId"`
	YAMLSHA256              string            `json:"yamlSha256"`
	PermissionImage         string            `json:"permissionImage"`
	JobImagePullSecrets     []string          `json:"jobImagePullSecrets"`
	Steps                   []PlannedStep     `json:"steps"`
	ComponentAcceptanceOnly bool              `json:"componentAcceptanceOnly"`
	Policy                  map[string]string `json:"policy"`
}
type PlannedStep struct {
	Name      string                       `json:"name"`
	UUID      string                       `json:"uuid"`
	Image     string                       `json:"image"`
	Commands  []string                     `json:"commands"`
	Volumes   []string                     `json:"volumes"`
	Resources map[string]map[string]string `json:"resources"`
}
type Record struct {
	Kind          string `json:"kind"`
	SchemaVersion int    `json:"schemaVersion"`
	RequestID     string `json:"requestId"`
	PlanSHA256    string `json:"planSha256"`
	Resource      string `json:"resource"`
	Name          string `json:"name"`
	UID           string `json:"uid"`
	State         string `json:"state"`
}

func digest(b []byte) string { sum := sha256.Sum256(b); return hex.EncodeToString(sum[:]) }
func decode(b []byte, into any) error {
	result, err := gojsonschema.Validate(gojsonschema.NewBytesLoader(protocolSchema), gojsonschema.NewBytesLoader(b))
	if err != nil {
		return fmt.Errorf("validate PMS protocol: %w", err)
	}
	if !result.Valid() {
		return fmt.Errorf("invalid PMS protocol: %v", result.Errors())
	}
	d := json.NewDecoder(bytes.NewReader(b))
	d.DisallowUnknownFields()
	if err := d.Decode(into); err != nil {
		return err
	}
	if err := d.Decode(new(any)); !errors.Is(err, io.EOF) {
		return errors.New("trailing protocol data")
	}
	return nil
}

// openArtifacts opens the one operator artifact directory that holds the
// plan, YAML and ledger. Every later read and write goes through the returned
// root, so neither a name nor a symlink can reach outside that directory.
func openArtifacts(planPath, yamlPath, ledgerPath string) (*os.Root, error) {
	dir := filepath.Dir(planPath)
	if filepath.Dir(yamlPath) != dir || filepath.Dir(ledgerPath) != dir {
		return nil, errors.New("plan, YAML and ledger must share one artifact directory")
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		return nil, fmt.Errorf("open artifact directory: %w", err)
	}
	return root, nil
}

// loadedPlan is a validated plan with its exact YAML and the plan file digest.
type loadedPlan struct {
	plan Plan
	yaml []byte
	hash string
}

func loadPlan(root *os.Root, planName, yamlName string) (loadedPlan, error) {
	var p Plan
	b, err := root.ReadFile(planName)
	if err != nil {
		return loadedPlan{}, fmt.Errorf("read plan: %w", err)
	}
	if len(b) > 1<<20 {
		return loadedPlan{}, errors.New("oversized plan")
	}
	if decErr := decode(b, &p); decErr != nil {
		return loadedPlan{}, decErr
	}
	y, err := root.ReadFile(yamlName)
	if err != nil {
		return loadedPlan{}, fmt.Errorf("read YAML: %w", err)
	}
	if len(y) > 1<<20 || digest(y) != p.YAMLSHA256 {
		return loadedPlan{}, errors.New("YAML digest mismatch")
	}
	for i, name := range []string{"clear-golden", "clone", "finalize-clone", "media-pms-wire", "media-pms-native"} {
		if p.Steps[i].Name != name || p.Steps[i].UUID != fmt.Sprintf("%s-%d", p.RequestID, i) {
			return loadedPlan{}, errors.New("step identity/order mismatch")
		}
	}
	return loadedPlan{plan: p, yaml: y, hash: digest(b)}, nil
}

func (p *Plan) resources(hash string) []Record {
	makeRecord := func(resource, name string) Record {
		return Record{"pms-resource", 1, p.RequestID, hash, resource, name, "", "intent"}
	}
	result := make([]Record, 0, len(p.Steps)+2)
	for _, step := range p.Steps {
		result = append(result, makeRecord("pods", "wp-"+step.UUID))
	}
	result = append(result, makeRecord("services", "wp-hsvc-"+p.RequestID), makeRecord("persistentvolumeclaims", "pms-"+p.RequestID+"-default"))
	return result
}

func (p *Plan) caches() []string {
	var result []string
	for _, step := range p.Steps {
		for _, volume := range step.Volumes {
			result = append(result, strings.Split(volume, ":")[0])
		}
	}
	slices.Sort(result)
	return slices.Compact(result)
}

type Ledger struct {
	file    *os.File
	records map[string]Record
}

func (r *Record) key() string { return r.Resource + "/" + r.Name }

// openLedger opens the ledger named in root: a new exclusive file, or with
// resume the existing one, replayed through the ownership transitions.
func openLedger(root *os.Root, name string, resume bool) (*Ledger, error) {
	flags := os.O_RDWR | os.O_APPEND
	if !resume {
		flags |= os.O_CREATE | os.O_EXCL
	}
	f, err := root.OpenFile(name, flags, 0o600)
	if err != nil {
		return nil, fmt.Errorf("open ledger: %w", err)
	}
	l := &Ledger{f, map[string]Record{}}
	if resume {
		err = l.replay()
	}
	if err == nil {
		err = syncDirectory(root)
	}
	if err != nil {
		return nil, fmt.Errorf("open ledger: %w", errors.Join(err, f.Close()))
	}
	return l, nil
}

func (l *Ledger) replay() error {
	s := bufio.NewScanner(l.file)
	s.Buffer(make([]byte, 4096), 1<<20)
	var err error
	for s.Scan() {
		var r Record
		if err = decode(s.Bytes(), &r); err != nil {
			break
		}
		if err = l.transition(&r); err != nil {
			break
		}
	}
	if joinErr := errors.Join(err, s.Err()); joinErr != nil {
		return fmt.Errorf("replay ledger: %w", joinErr)
	}
	return nil
}

// syncDirectory makes a newly created ledger's directory entry durable.
func syncDirectory(root *os.Root) error {
	dir, err := root.Open(".")
	if err != nil {
		return fmt.Errorf("open artifact directory: %w", err)
	}
	if err := errors.Join(dir.Sync(), dir.Close()); err != nil {
		return fmt.Errorf("sync artifact directory: %w", err)
	}
	return nil
}

func (l *Ledger) transition(r *Record) error {
	old, exists := l.records[r.key()]
	if exists {
		if err := resolveTransition(&old, r); err != nil {
			return err
		}
	} else if r.State != "intent" && r.State != "shared" {
		return errors.New("missing durable resource intent")
	}
	if (r.State == "owned" || r.State == "shared") && r.UID == "" {
		return errors.New("missing resource UID")
	}
	l.records[r.key()] = *r
	return nil
}

// resolveTransition checks that r may follow the recorded state old: the same
// request and plan, the same UID once one is known, and only intent to owned
// or absent, or owned to absent.
func resolveTransition(old, r *Record) error {
	if !sameOwnership(old, r) || !leavesState(old, r) {
		return errors.New("invalid ownership transition")
	}
	if old.State == "intent" && r.State != "owned" && r.State != "absent" {
		return errors.New("intent can only be resolved once")
	}
	return nil
}

// sameOwnership reports whether r keeps old's request, plan and known UID.
func sameOwnership(old, r *Record) bool {
	return r.RequestID == old.RequestID && r.PlanSHA256 == old.PlanSHA256 && (old.UID == "" || r.UID == old.UID)
}

// leavesState reports whether old's state may change at all: shared and
// absent are final, and owned may only become absent.
func leavesState(old, r *Record) bool {
	return old.State != "shared" && old.State != "absent" && (old.State != "owned" || r.State == "absent")
}

func (l *Ledger) append(r *Record) error {
	b, err := json.Marshal(r)
	if err != nil {
		return err
	}
	if err := decode(b, new(Record)); err != nil {
		return err
	}
	before, existed := l.records[r.key()]
	if err := l.transition(r); err != nil {
		return err
	}
	if err := l.persist(b); err != nil {
		if existed {
			l.records[r.key()] = before
		} else {
			delete(l.records, r.key())
		}
		return err
	}
	return nil
}

// persist appends one encoded record and fsyncs it before ownership proceeds.
func (l *Ledger) persist(b []byte) error {
	if _, err := l.file.Write(append(b, '\n')); err != nil {
		return fmt.Errorf("write ledger: %w", err)
	}
	if err := l.file.Sync(); err != nil {
		return fmt.Errorf("sync ledger: %w", err)
	}
	return nil
}
