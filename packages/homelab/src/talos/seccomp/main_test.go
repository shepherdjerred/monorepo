package main

import (
	"bytes"
	"encoding/json"
	"strings"
	"testing"
)

func TestEmbeddedPromotionPolicyIsValidAndDeduplicated(t *testing.T) {
	var all policies
	decoder := json.NewDecoder(bytes.NewReader(policyJSON))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&all); err != nil {
		t.Fatalf("decode embedded promotion-policy.json: %v", err)
	}
	if err := validatePolicies(&all); err != nil {
		t.Fatalf("validate embedded promotion-policy.json: %v", err)
	}
	if _, err := loadPolicy(all.Selected); err != nil {
		t.Fatalf("load selected profile %q: %v", all.Selected, err)
	}
}

func TestValidatePoliciesRejectsDuplicateBaselineAndDelta(t *testing.T) {
	var all policies
	if err := json.Unmarshal(policyJSON, &all); err != nil {
		t.Fatalf("unmarshal embedded policy: %v", err)
	}
	if len(all.Profiles) == 0 {
		t.Fatal("expected at least one profile")
	}
	duplicate := all.Profiles[0]
	duplicate.ProfileName = "promotion-codex-01720-containerd-999-v1.json"
	duplicate.Patch = "promotion-seccomp-codex-01720-containerd-999"
	duplicate.ContainerdVersion = "2.9.9"
	all.Profiles = append(all.Profiles, duplicate)

	err := validatePolicies(&all)
	if err == nil {
		t.Fatal("expected duplicate baselineSha256/delta to be rejected")
	}
	if !strings.Contains(err.Error(), "duplicates baselineSha256/delta") {
		t.Fatalf("unexpected error: %v", err)
	}
}
