package provider_test

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"slices"
	"strings"
	"testing"

	"github.com/hashicorp/terraform-plugin-go/tfprotov6"
	"github.com/hashicorp/terraform-plugin-go/tftypes"
)

func TestDeviceResourceLifecycle(t *testing.T) {
	t.Parallel()

	mock := newMockASC(t, mockASCState{})
	h := newProtoHarness(t)
	h.configureAPIKey(t, mock.BinaryPath())

	// Create.
	state, vals := h.createResource(t, "apple_device", map[string]tftypes.Value{
		"name":     strVal("QA iPhone"),
		"udid":     strVal("00008130-0011223344556677"),
		"platform": strVal("IOS"),
	})
	devID := asString(t, vals, "id")
	if devID == "" {
		t.Fatal("expected non-empty device ID")
	}
	if got := asString(t, vals, "status"); got != "ENABLED" {
		t.Errorf("status = %q, want ENABLED", got)
	}
	if got := asString(t, vals, "device_class"); got != "IPHONE" {
		t.Errorf("device_class = %q, want IPHONE", got)
	}
	if got := asString(t, vals, "model"); got != "iPhone16,1" {
		t.Errorf("model = %q, want iPhone16,1", got)
	}

	// Update name and status.
	state, vals = h.updateResource(t, "apple_device", state, map[string]tftypes.Value{
		"name":     strVal("QA iPhone Renamed"),
		"udid":     strVal("00008130-0011223344556677"),
		"platform": strVal("IOS"),
		"status":   strVal("DISABLED"),
	})
	if got := asString(t, vals, "name"); got != "QA iPhone Renamed" {
		t.Errorf("updated name = %q, want QA iPhone Renamed", got)
	}
	if got := asString(t, vals, "status"); got != "DISABLED" {
		t.Errorf("updated status = %q, want DISABLED", got)
	}

	// Re-enable before delete so soft-disable transition is observable.
	state, vals = h.updateResource(t, "apple_device", state, map[string]tftypes.Value{
		"name":     strVal("QA iPhone Renamed"),
		"udid":     strVal("00008130-0011223344556677"),
		"platform": strVal("IOS"),
		"status":   strVal("ENABLED"),
	})
	if got := asString(t, vals, "status"); got != "ENABLED" {
		t.Errorf("re-enabled status = %q, want ENABLED", got)
	}

	// Import by device ID.
	_, impVals := h.importResource(t, "apple_device", devID)
	if got := asString(t, impVals, "udid"); got != "00008130-0011223344556677" {
		t.Errorf("imported udid = %q, want 00008130-0011223344556677", got)
	}
	if got := asString(t, impVals, "name"); got != "QA iPhone Renamed" {
		t.Errorf("imported name = %q, want QA iPhone Renamed", got)
	}

	// Delete soft-disables device and emits warning.
	deleteDiags := h.deleteResource(t, "apple_device", state)
	if !hasDiagContaining(deleteDiags, tfprotov6.DiagnosticSeverityWarning, "soft-disabled") {
		t.Errorf("expected soft-disable warning on delete, got %+v", deleteDiags)
	}
	dev, ok := findMockDevice(mock.LoadState(t).Devices, devID)
	if !ok {
		t.Fatalf("device %q was unexpectedly removed from mock state", devID)
	}
	if dev.Status != "DISABLED" {
		t.Errorf("mock device status after delete = %q, want DISABLED", dev.Status)
	}
}

func TestCertificateResourceLifecycle(t *testing.T) {
	t.Parallel()

	mock := newMockASC(t, mockASCState{})
	h := newProtoHarness(t)
	h.configureAPIKey(t, mock.BinaryPath())

	// Create with generated CSR and PKCS#12 export.
	state, vals := h.createResource(t, "apple_certificate", map[string]tftypes.Value{
		"certificate_type": strVal("IOS_DISTRIBUTION"),
		"common_name":      strVal("ci-signing"),
		"p12_password":     strVal("p12-s3cr3t"),
		"p12_encoding":     strVal("modern"),
	})
	certID := asString(t, vals, "id")
	if certID == "" {
		t.Fatal("expected non-empty certificate ID")
	}
	if !asBool(t, vals, "activated") {
		t.Error("activated = false, want true")
	}
	privKey := asString(t, vals, "private_key_pem")
	if !strings.Contains(privKey, "BEGIN PRIVATE KEY") || !strings.Contains(privKey, "ci-signing") {
		t.Errorf("unexpected private_key_pem: %q", privKey)
	}
	p12B64 := asString(t, vals, "p12_base64")
	p12Decoded, err := base64.StdEncoding.DecodeString(p12B64)
	if err != nil {
		t.Fatalf("decode p12_base64: %v", err)
	}
	if !strings.Contains(string(p12Decoded), "enc=modern") || !strings.Contains(string(p12Decoded), "pass=p12-s3cr3t") {
		t.Errorf("unexpected decoded p12 payload: %q", string(p12Decoded))
	}

	// Read must preserve sensitive private_key_pem and p12_base64 in state.
	state, readVals, removed := h.readResource(t, "apple_certificate", state)
	if removed {
		t.Fatal("certificate unexpectedly removed on Read")
	}
	if got := asString(t, readVals, "private_key_pem"); got != privKey {
		t.Errorf("private_key_pem after Read = %q, want %q", got, privKey)
	}
	if got := asString(t, readVals, "p12_base64"); got != p12B64 {
		t.Errorf("p12_base64 after Read = %q, want %q", got, p12B64)
	}

	// Update activated = false and verify sensitive artifacts remain preserved.
	state, vals = h.updateResource(t, "apple_certificate", state, map[string]tftypes.Value{
		"certificate_type": strVal("IOS_DISTRIBUTION"),
		"common_name":      strVal("ci-signing"),
		"p12_password":     strVal("p12-s3cr3t"),
		"p12_encoding":     strVal("modern"),
		"activated":        boolVal(false),
	})
	if asBool(t, vals, "activated") {
		t.Error("activated after update = true, want false")
	}
	if got := asString(t, vals, "private_key_pem"); got != privKey {
		t.Errorf("private_key_pem after Update = %q, want %q", got, privKey)
	}
	if got := asString(t, vals, "p12_base64"); got != p12B64 {
		t.Errorf("p12_base64 after Update = %q, want %q", got, p12B64)
	}

	// Import by certificate ID.
	_, impVals := h.importResource(t, "apple_certificate", certID)
	if got := asString(t, impVals, "certificate_type"); got != "IOS_DISTRIBUTION" {
		t.Errorf("imported certificate_type = %q, want IOS_DISTRIBUTION", got)
	}
	if asBool(t, impVals, "activated") {
		t.Error("imported activated = true, want false")
	}

	// Delete revokes certificate.
	h.deleteResource(t, "apple_certificate", state)
	if _, exists := findMockCertificate(mock.LoadState(t).Certificates, certID); exists {
		t.Errorf("certificate %q still present in mock state after revoke", certID)
	}

	// Read after revocation removes from state.
	_, _, removed = h.readResource(t, "apple_certificate", state)
	if !removed {
		t.Error("expected ReadResource on revoked certificate to remove resource from state")
	}
}

func TestProfileResourceLifecycle(t *testing.T) {
	t.Parallel()

	mock := newMockASC(t, mockASCState{})
	h := newProtoHarness(t)
	h.configureAPIKey(t, mock.BinaryPath())

	// Create with unsorted certs and devices; runner must sort them before calling asc.
	state, vals := h.createResource(t, "apple_profile", map[string]tftypes.Value{
		"name":            strVal("Facet Dev Profile"),
		"profile_type":    strVal("IOS_APP_DEVELOPMENT"),
		"bundle_id":       strVal("bid-100"),
		"certificate_ids": strSetVal("cert-z", "cert-a"),
		"device_ids":      strSetVal("dev-2", "dev-1"),
	})
	profID := asString(t, vals, "id")
	if profID == "" {
		t.Fatal("expected non-empty profile ID")
	}
	if got := asString(t, vals, "profile_state"); got != "ACTIVE" {
		t.Errorf("profile_state = %q, want ACTIVE", got)
	}
	if got := asString(t, vals, "profile_content"); got == "" {
		t.Error("expected non-empty profile_content")
	}

	mockProf, ok := findMockProfile(mock.LoadState(t).Profiles, profID)
	if !ok {
		t.Fatalf("profile %q not found in mock state", profID)
	}
	if !slices.Equal(mockProf.CertificateIDs, []string{"cert-a", "cert-z"}) {
		t.Errorf("mock CertificateIDs = %v, want sorted [cert-a cert-z]", mockProf.CertificateIDs)
	}
	if !slices.Equal(mockProf.DeviceIDs, []string{"dev-1", "dev-2"}) {
		t.Errorf("mock DeviceIDs = %v, want sorted [dev-1 dev-2]", mockProf.DeviceIDs)
	}

	// Read.
	state, readVals, removed := h.readResource(t, "apple_profile", state)
	if removed {
		t.Fatal("profile unexpectedly removed on Read")
	}
	if got := asStringSet(t, readVals, "certificate_ids"); !slices.Equal(got, []string{"cert-a", "cert-z"}) {
		t.Errorf("read certificate_ids = %v, want [cert-a cert-z]", got)
	}

	// Import by profile ID.
	_, impVals := h.importResource(t, "apple_profile", profID)
	if got := asString(t, impVals, "bundle_id"); got != "bid-100" {
		t.Errorf("imported bundle_id = %q, want bid-100", got)
	}
	if got := asStringSet(t, impVals, "device_ids"); !slices.Equal(got, []string{"dev-1", "dev-2"}) {
		t.Errorf("imported device_ids = %v, want [dev-1 dev-2]", got)
	}

	// Delete.
	h.deleteResource(t, "apple_profile", state)
	if _, exists := findMockProfile(mock.LoadState(t).Profiles, profID); exists {
		t.Errorf("profile %q still present in mock state after delete", profID)
	}
	_, _, removed = h.readResource(t, "apple_profile", state)
	if !removed {
		t.Error("expected ReadResource on deleted profile to remove resource from state")
	}
}

func TestMerchantIDResourceLifecycle(t *testing.T) {
	t.Parallel()

	mock := newMockASC(t, mockASCState{})
	h := newProtoHarness(t)
	h.configureAPIKey(t, mock.BinaryPath())

	// Create.
	state, vals := h.createResource(t, "apple_merchant_id", map[string]tftypes.Value{
		"identifier": strVal("merchant.com.example.shop"),
		"name":       strVal("Example Shop"),
	})
	id := asString(t, vals, "id")
	if id == "" {
		t.Fatal("expected non-empty merchant ID")
	}

	// Update.
	state, vals = h.updateResource(t, "apple_merchant_id", state, map[string]tftypes.Value{
		"identifier": strVal("merchant.com.example.shop"),
		"name":       strVal("Example Shop v2"),
	})
	if got := asString(t, vals, "name"); got != "Example Shop v2" {
		t.Errorf("updated name = %q, want Example Shop v2", got)
	}

	// Import.
	_, impVals := h.importResource(t, "apple_merchant_id", id)
	if got := asString(t, impVals, "identifier"); got != "merchant.com.example.shop" {
		t.Errorf("imported identifier = %q, want merchant.com.example.shop", got)
	}

	// Delete.
	h.deleteResource(t, "apple_merchant_id", state)
	if _, exists := mock.LoadState(t).MerchantIDs[id]; exists {
		t.Errorf("merchant ID %q still present after delete", id)
	}
	_, _, removed := h.readResource(t, "apple_merchant_id", state)
	if !removed {
		t.Error("expected ReadResource on deleted merchant ID to remove from state")
	}
}

func TestPassTypeIDResourceLifecycle(t *testing.T) {
	t.Parallel()

	mock := newMockASC(t, mockASCState{})
	h := newProtoHarness(t)
	h.configureAPIKey(t, mock.BinaryPath())

	// Create.
	state, vals := h.createResource(t, "apple_pass_type_id", map[string]tftypes.Value{
		"identifier": strVal("pass.com.example.wallet"),
		"name":       strVal("Example Wallet Pass"),
	})
	id := asString(t, vals, "id")
	if id == "" {
		t.Fatal("expected non-empty pass type ID")
	}

	// Update.
	state, vals = h.updateResource(t, "apple_pass_type_id", state, map[string]tftypes.Value{
		"identifier": strVal("pass.com.example.wallet"),
		"name":       strVal("Example Wallet Pass v2"),
	})
	if got := asString(t, vals, "name"); got != "Example Wallet Pass v2" {
		t.Errorf("updated name = %q, want Example Wallet Pass v2", got)
	}

	// Import.
	_, impVals := h.importResource(t, "apple_pass_type_id", id)
	if got := asString(t, impVals, "identifier"); got != "pass.com.example.wallet" {
		t.Errorf("imported identifier = %q, want pass.com.example.wallet", got)
	}

	// Delete.
	h.deleteResource(t, "apple_pass_type_id", state)
	if _, exists := mock.LoadState(t).PassTypeIDs[id]; exists {
		t.Errorf("pass type ID %q still present after delete", id)
	}
	_, _, removed := h.readResource(t, "apple_pass_type_id", state)
	if !removed {
		t.Error("expected ReadResource on deleted pass type ID to remove from state")
	}
}

func TestBetaTesterResourceLifecycle(t *testing.T) {
	t.Parallel()

	mock := newMockASC(t, mockBetaGroupsForApp("app-1", "bg-1", "bg-2", "bg-3", "bg-9"))
	h := newProtoHarness(t)
	h.configureAPIKey(t, mock.BinaryPath())

	// Create with initial groups and safe default global_delete = false.
	state, vals := h.createResource(t, "apple_beta_tester", map[string]tftypes.Value{
		"app_id":     strVal("app-1"),
		"email":      strVal("tester@example.com"),
		"first_name": strVal("Jane"),
		"last_name":  strVal("Doe"),
		"group_ids":  strSetVal("bg-1", "bg-2"),
	})
	testerID := asString(t, vals, "id")
	if testerID == "" {
		t.Fatal("expected non-empty beta tester ID")
	}
	if asBool(t, vals, "global_delete") {
		t.Error("global_delete = true, want default false")
	}
	if got := asStringSet(t, vals, "group_ids"); !slices.Equal(got, []string{"bg-1", "bg-2"}) {
		t.Errorf("group_ids = %v, want [bg-1 bg-2]", got)
	}

	// Update group memberships: remove bg-1, keep bg-2, add bg-3.
	state, vals = h.updateResource(t, "apple_beta_tester", state, map[string]tftypes.Value{
		"app_id":     strVal("app-1"),
		"email":      strVal("tester@example.com"),
		"first_name": strVal("Jane"),
		"last_name":  strVal("Doe"),
		"group_ids":  strSetVal("bg-2", "bg-3"),
	})
	if got := asStringSet(t, vals, "group_ids"); !slices.Equal(got, []string{"bg-2", "bg-3"}) {
		t.Errorf("updated group_ids = %v, want [bg-2 bg-3]", got)
	}
	if mockGroups := mock.LoadState(t).BetaTesters[testerID].GroupIDs; !slices.Equal(mockGroups, []string{"bg-2", "bg-3"}) {
		t.Errorf("mock beta tester groups = %v, want [bg-2 bg-3]", mockGroups)
	}

	// Import by <app_id>/<id>.
	_, impVals := h.importResource(t, "apple_beta_tester", "app-1/"+testerID)
	if got := asString(t, impVals, "email"); got != "tester@example.com" {
		t.Errorf("imported email = %q, want tester@example.com", got)
	}
	if got := asStringSet(t, impVals, "group_ids"); !slices.Equal(got, []string{"bg-2", "bg-3"}) {
		t.Errorf("imported group_ids = %v, want [bg-2 bg-3]", got)
	}

	// Safe delete (global_delete = false): detaches groups, leaves tester record in team.
	h.deleteResource(t, "apple_beta_tester", state)
	st := mock.LoadState(t)
	remaining, exists := st.BetaTesters[testerID]
	if !exists {
		t.Fatalf("beta tester %q was unexpectedly globally deleted when global_delete=false", testerID)
	}
	if len(remaining.GroupIDs) != 0 {
		t.Errorf("beta tester groups after safe delete = %v, want empty", remaining.GroupIDs)
	}

	// Global delete (global_delete = true): removes tester from team completely.
	globalState, globalVals := h.createResource(t, "apple_beta_tester", map[string]tftypes.Value{
		"app_id":        strVal("app-1"),
		"email":         strVal("global-remove@example.com"),
		"group_ids":     strSetVal("bg-9"),
		"global_delete": boolVal(true),
	})
	globalID := asString(t, globalVals, "id")
	h.deleteResource(t, "apple_beta_tester", globalState)
	if _, stillExists := mock.LoadState(t).BetaTesters[globalID]; stillExists {
		t.Errorf("beta tester %q still present after global_delete=true destroy", globalID)
	}
	_, _, removed := h.readResource(t, "apple_beta_tester", globalState)
	if !removed {
		t.Error("expected ReadResource on globally deleted beta tester to remove from state")
	}
}

func TestBetaAppReviewDetailResourceLifecycle(t *testing.T) {
	t.Parallel()

	mock := newMockASC(t, mockASCState{
		BetaAppReviewDetails: map[string]*mockBetaAppReviewDetail{
			"app-1": {
				ID:    "bard-1",
				AppID: "app-1",
			},
		},
	})
	h := newProtoHarness(t)
	h.configureAPIKey(t, mock.BinaryPath())

	// Create updates singleton and preserves write-only demo_account_password.
	state, vals := h.createResource(t, "apple_beta_app_review_detail", map[string]tftypes.Value{
		"app_id":                strVal("app-1"),
		"contact_first_name":    strVal("Jerred"),
		"contact_last_name":     strVal("Shepherd"),
		"contact_phone":         strVal("+15555550100"),
		"contact_email":         strVal("review@example.com"),
		"demo_account_name":     strVal("demo-user"),
		"demo_account_password": strVal("demo-pass-1"),
		"demo_account_required": boolVal(true),
		"notes":                 strVal("Sign in with demo account"),
	})
	if got := asString(t, vals, "id"); got != "bard-1" {
		t.Errorf("id = %q, want bard-1", got)
	}
	if got := asString(t, vals, "demo_account_password"); got != "demo-pass-1" {
		t.Errorf("demo_account_password after create = %q, want demo-pass-1", got)
	}

	// Read preserves sensitive password even though API omits it.
	state, readVals, removed := h.readResource(t, "apple_beta_app_review_detail", state)
	if removed {
		t.Fatal("beta app review detail unexpectedly removed on Read")
	}
	if got := asString(t, readVals, "demo_account_password"); got != "demo-pass-1" {
		t.Errorf("demo_account_password after Read = %q, want demo-pass-1", got)
	}

	// Update.
	state, vals = h.updateResource(t, "apple_beta_app_review_detail", state, map[string]tftypes.Value{
		"app_id":                strVal("app-1"),
		"contact_first_name":    strVal("Jerred"),
		"contact_last_name":     strVal("Shepherd"),
		"contact_phone":         strVal("+15555550101"),
		"contact_email":         strVal("review-v2@example.com"),
		"demo_account_name":     strVal("demo-user"),
		"demo_account_password": strVal("demo-pass-2"),
		"demo_account_required": boolVal(false),
		"notes":                 strVal("No login required"),
	})
	if got := asString(t, vals, "contact_email"); got != "review-v2@example.com" {
		t.Errorf("updated contact_email = %q, want review-v2@example.com", got)
	}
	if asBool(t, vals, "demo_account_required") {
		t.Error("updated demo_account_required = true, want false")
	}
	if got := asString(t, vals, "demo_account_password"); got != "demo-pass-2" {
		t.Errorf("updated demo_account_password = %q, want demo-pass-2", got)
	}

	// Import by <app_id>.
	_, impVals := h.importResource(t, "apple_beta_app_review_detail", "app-1")
	if got := asString(t, impVals, "id"); got != "bard-1" {
		t.Errorf("imported id = %q, want bard-1", got)
	}
	if got := asString(t, impVals, "notes"); got != "No login required" {
		t.Errorf("imported notes = %q, want No login required", got)
	}

	// Warning-only delete.
	deleteDiags := h.deleteResource(t, "apple_beta_app_review_detail", state)
	if !hasDiagContaining(deleteDiags, tfprotov6.DiagnosticSeverityWarning, "not deleted") {
		t.Errorf("expected warning-only delete diagnostic, got %+v", deleteDiags)
	}
	if mock.LoadState(t).BetaAppReviewDetails["app-1"] == nil {
		t.Error("singleton beta app review detail was unexpectedly deleted")
	}
}

func TestBetaLicenseAgreementResourceLifecycle(t *testing.T) {
	t.Parallel()

	mock := newMockASC(t, mockASCState{
		BetaLicenseAgreements: map[string]*mockBetaLicenseAgreement{
			"app-1": {
				ID:            "bla-1",
				AppID:         "app-1",
				AgreementText: "Default beta terms",
			},
		},
	})
	h := newProtoHarness(t)
	h.configureAPIKey(t, mock.BinaryPath())

	// Create.
	state, vals := h.createResource(t, "apple_beta_license_agreement", map[string]tftypes.Value{
		"app_id":         strVal("app-1"),
		"agreement_text": strVal("Custom beta agreement v1"),
	})
	if got := asString(t, vals, "id"); got != "bla-1" {
		t.Errorf("id = %q, want bla-1", got)
	}
	if got := asString(t, vals, "agreement_text"); got != "Custom beta agreement v1" {
		t.Errorf("agreement_text = %q, want Custom beta agreement v1", got)
	}

	// Update.
	state, vals = h.updateResource(t, "apple_beta_license_agreement", state, map[string]tftypes.Value{
		"app_id":         strVal("app-1"),
		"agreement_text": strVal("Custom beta agreement v2"),
	})
	if got := asString(t, vals, "agreement_text"); got != "Custom beta agreement v2" {
		t.Errorf("updated agreement_text = %q, want Custom beta agreement v2", got)
	}

	// Read.
	state, readVals, removed := h.readResource(t, "apple_beta_license_agreement", state)
	if removed {
		t.Fatal("beta license agreement unexpectedly removed on Read")
	}
	if got := asString(t, readVals, "agreement_text"); got != "Custom beta agreement v2" {
		t.Errorf("read agreement_text = %q, want Custom beta agreement v2", got)
	}

	// Import by <app_id>.
	_, impVals := h.importResource(t, "apple_beta_license_agreement", "app-1")
	if got := asString(t, impVals, "id"); got != "bla-1" {
		t.Errorf("imported id = %q, want bla-1", got)
	}

	// Warning-only delete.
	deleteDiags := h.deleteResource(t, "apple_beta_license_agreement", state)
	if !hasDiagContaining(deleteDiags, tfprotov6.DiagnosticSeverityWarning, "not deleted") {
		t.Errorf("expected warning-only delete diagnostic, got %+v", deleteDiags)
	}
	if mock.LoadState(t).BetaLicenseAgreements["app-1"] == nil {
		t.Error("singleton beta license agreement was unexpectedly deleted")
	}
}

func TestUserResourceLifecycle(t *testing.T) {
	t.Parallel()

	mock := newMockASC(t, mockASCState{
		Users: map[string]*mockUser{
			"user-1": {
				ID:                  "user-1",
				Username:            "alice@example.com",
				FirstName:           "Alice",
				LastName:            "Smith",
				Roles:               []string{"MARKETING"},
				AllAppsVisible:      true,
				ProvisioningAllowed: false,
			},
		},
	})
	h := newProtoHarness(t)
	h.configureAPIKey(t, mock.BinaryPath())

	// Missing username produces clear actionable error mentioning apple_user_invitation.
	_, _, notFoundDiags := tryCreateResource(t, h, "apple_user", map[string]tftypes.Value{
		"username": strVal("missing@example.com"),
		"roles":    strSetVal("DEVELOPER"),
	}, nil)
	if !hasDiagContaining(notFoundDiags, tfprotov6.DiagnosticSeverityError, "apple_user_invitation") {
		t.Errorf("expected clear error referencing apple_user_invitation, got %+v", notFoundDiags)
	}

	// Adopt existing user by username.
	state, vals := h.createResource(t, "apple_user", map[string]tftypes.Value{
		"username":             strVal("alice@example.com"),
		"roles":                strSetVal("DEVELOPER"),
		"provisioning_allowed": boolVal(false),
		"visible_app_ids":      strSetVal("app-1"),
	})
	if got := asString(t, vals, "id"); got != "user-1" {
		t.Errorf("id = %q, want user-1", got)
	}
	if got := asString(t, vals, "first_name"); got != "Alice" {
		t.Errorf("first_name = %q, want Alice", got)
	}
	if got := asStringSet(t, vals, "visible_app_ids"); !slices.Equal(got, []string{"app-1"}) {
		t.Errorf("visible_app_ids = %v, want [app-1]", got)
	}

	// Update roles, visible_app_ids, and provisioning_allowed.
	state, vals = h.updateResource(t, "apple_user", state, map[string]tftypes.Value{
		"username":             strVal("alice@example.com"),
		"roles":                strSetVal("ADMIN", "DEVELOPER"),
		"provisioning_allowed": boolVal(true),
		"visible_app_ids":      strSetVal("app-1", "app-2"),
	})
	if got := asStringSet(t, vals, "roles"); !slices.Equal(got, []string{"ADMIN", "DEVELOPER"}) {
		t.Errorf("updated roles = %v, want [ADMIN DEVELOPER]", got)
	}
	if got := asStringSet(t, vals, "visible_app_ids"); !slices.Equal(got, []string{"app-1", "app-2"}) {
		t.Errorf("updated visible_app_ids = %v, want [app-1 app-2]", got)
	}
	if !asBool(t, vals, "provisioning_allowed") {
		t.Error("updated provisioning_allowed = false, want true")
	}

	// Import by user ID.
	_, impVals := h.importResource(t, "apple_user", "user-1")
	if got := asString(t, impVals, "username"); got != "alice@example.com" {
		t.Errorf("imported username = %q, want alice@example.com", got)
	}
	if got := asStringSet(t, impVals, "visible_app_ids"); !slices.Equal(got, []string{"app-1", "app-2"}) {
		t.Errorf("imported visible_app_ids = %v, want [app-1 app-2]", got)
	}

	// Delete removes user.
	h.deleteResource(t, "apple_user", state)
	if _, exists := mock.LoadState(t).Users["user-1"]; exists {
		t.Error("user-1 still present in mock state after delete")
	}
	_, _, removed := h.readResource(t, "apple_user", state)
	if !removed {
		t.Error("expected ReadResource on deleted user to remove from state")
	}
}

func TestUserInvitationResourceLifecycle(t *testing.T) {
	t.Parallel()

	mock := newMockASC(t, mockASCState{})
	h := newProtoHarness(t)
	h.configureAPIKey(t, mock.BinaryPath())

	// Conflicting all_apps_visible = true with visible_app_ids returns clear error.
	_, _, conflictDiags := tryCreateResource(t, h, "apple_user_invitation", map[string]tftypes.Value{
		"email":            strVal("conflict@example.com"),
		"first_name":       strVal("Bob"),
		"last_name":        strVal("Jones"),
		"roles":            strSetVal("DEVELOPER"),
		"all_apps_visible": boolVal(true),
		"visible_app_ids":  strSetVal("app-1"),
	}, nil)
	if !hasDiagContaining(conflictDiags, tfprotov6.DiagnosticSeverityError, "Conflicting app visibility") {
		t.Errorf("expected conflicting visibility diagnostic, got %+v", conflictDiags)
	}

	// Create invitation.
	state, vals := h.createResource(t, "apple_user_invitation", map[string]tftypes.Value{
		"email":                strVal("bob@example.com"),
		"first_name":           strVal("Bob"),
		"last_name":            strVal("Jones"),
		"roles":                strSetVal("DEVELOPER", "APP_MANAGER"),
		"provisioning_allowed": boolVal(true),
		"visible_app_ids":      strSetVal("app-1"),
	})
	invID := asString(t, vals, "id")
	if invID == "" {
		t.Fatal("expected non-empty user invitation ID")
	}
	if got := asString(t, vals, "expiration_date"); got == "" {
		t.Error("expected non-empty expiration_date")
	}

	// Read.
	state, readVals, removed := h.readResource(t, "apple_user_invitation", state)
	if removed {
		t.Fatal("user invitation unexpectedly removed on Read")
	}
	if got := asStringSet(t, readVals, "roles"); !slices.Equal(got, []string{"APP_MANAGER", "DEVELOPER"}) {
		t.Errorf("read roles = %v, want [APP_MANAGER DEVELOPER]", got)
	}

	// Import.
	_, impVals := h.importResource(t, "apple_user_invitation", invID)
	if got := asString(t, impVals, "email"); got != "bob@example.com" {
		t.Errorf("imported email = %q, want bob@example.com", got)
	}

	// Delete revokes invitation.
	h.deleteResource(t, "apple_user_invitation", state)
	if _, exists := mock.LoadState(t).UserInvitations[invID]; exists {
		t.Errorf("invitation %q still present after revoke", invID)
	}
	_, _, removed = h.readResource(t, "apple_user_invitation", state)
	if !removed {
		t.Error("expected ReadResource on revoked invitation to remove from state")
	}
}

func TestAgeRatingDeclarationResourceLifecycle(t *testing.T) {
	t.Parallel()

	mock := newMockASC(t, mockASCState{
		AgeRatings: map[string]*mockAgeRating{
			"app-1": {
				ID:    "ard-1",
				AppID: "app-1",
				Attributes: map[string]any{
					"gambling": false,
				},
			},
		},
	})
	h := newProtoHarness(t)
	h.configureAPIKey(t, mock.BinaryPath())

	// Create with all_none and flags_json override.
	state, vals := h.createResource(t, "apple_age_rating_declaration", map[string]tftypes.Value{
		"app_id":     strVal("app-1"),
		"all_none":   boolVal(true),
		"flags_json": strVal(`{"gambling":true,"violence-realistic":"INFREQUENT_OR_MILD"}`),
	})
	if got := asString(t, vals, "id"); got != "ard-1" {
		t.Errorf("id = %q, want ard-1", got)
	}
	var attrs map[string]any
	if err := json.Unmarshal([]byte(asString(t, vals, "raw_attributes_json")), &attrs); err != nil {
		t.Fatalf("decode raw_attributes_json: %v", err)
	}
	if attrs["gambling"] != true {
		t.Errorf("raw_attributes_json gambling = %v, want true", attrs["gambling"])
	}
	if attrs["violence-realistic"] != "INFREQUENT_OR_MILD" {
		t.Errorf("raw_attributes_json violence-realistic = %v, want INFREQUENT_OR_MILD", attrs["violence-realistic"])
	}

	// Update flags_json.
	state, vals = h.updateResource(t, "apple_age_rating_declaration", state, map[string]tftypes.Value{
		"app_id":     strVal("app-1"),
		"all_none":   boolVal(true),
		"flags_json": strVal(`{"gambling":false}`),
	})
	attrs = nil
	if err := json.Unmarshal([]byte(asString(t, vals, "raw_attributes_json")), &attrs); err != nil {
		t.Fatalf("decode updated raw_attributes_json: %v", err)
	}
	if attrs["gambling"] != false {
		t.Errorf("updated raw_attributes_json gambling = %v, want false", attrs["gambling"])
	}

	// Import by <app_id>.
	_, impVals := h.importResource(t, "apple_age_rating_declaration", "app-1")
	if got := asString(t, impVals, "id"); got != "ard-1" {
		t.Errorf("imported id = %q, want ard-1", got)
	}

	// Warning-only delete.
	deleteDiags := h.deleteResource(t, "apple_age_rating_declaration", state)
	if !hasDiagContaining(deleteDiags, tfprotov6.DiagnosticSeverityWarning, "not deleted") {
		t.Errorf("expected warning-only delete diagnostic, got %+v", deleteDiags)
	}
	if mock.LoadState(t).AgeRatings["app-1"] == nil {
		t.Error("age rating singleton was unexpectedly deleted")
	}
}

func TestAppCategoriesResourceLifecycle(t *testing.T) {
	t.Parallel()

	mock := newMockASC(t, mockASCState{
		AppCategories: map[string]*mockAppCategories{
			"app-1": {
				AppInfoID:       "appinfo-1",
				AppID:           "app-1",
				PrimaryCategory: "UTILITIES",
			},
		},
	})
	h := newProtoHarness(t)
	h.configureAPIKey(t, mock.BinaryPath())

	// Create.
	state, vals := h.createResource(t, "apple_app_categories", map[string]tftypes.Value{
		"app_id":             strVal("app-1"),
		"primary_category":   strVal("PRODUCTIVITY"),
		"secondary_category": strVal("UTILITIES"),
	})
	if got := asString(t, vals, "id"); got != "appinfo-1" {
		t.Errorf("id = %q, want appinfo-1", got)
	}
	if got := asString(t, vals, "primary_category"); got != "PRODUCTIVITY" {
		t.Errorf("primary_category = %q, want PRODUCTIVITY", got)
	}

	// Update with subcategories.
	state, vals = h.updateResource(t, "apple_app_categories", state, map[string]tftypes.Value{
		"app_id":                  strVal("app-1"),
		"primary_category":        strVal("GAMES"),
		"primary_subcategory_one": strVal("GAMES_PUZZLE"),
		"secondary_category":      strVal("EDUCATION"),
	})
	if got := asString(t, vals, "primary_category"); got != "GAMES" {
		t.Errorf("updated primary_category = %q, want GAMES", got)
	}
	if got := asString(t, vals, "primary_subcategory_one"); got != "GAMES_PUZZLE" {
		t.Errorf("updated primary_subcategory_one = %q, want GAMES_PUZZLE", got)
	}

	// Read.
	state, readVals, removed := h.readResource(t, "apple_app_categories", state)
	if removed {
		t.Fatal("app categories unexpectedly removed on Read")
	}
	if got := asString(t, readVals, "secondary_category"); got != "EDUCATION" {
		t.Errorf("read secondary_category = %q, want EDUCATION", got)
	}

	// Import by <app_id>.
	_, impVals := h.importResource(t, "apple_app_categories", "app-1")
	if got := asString(t, impVals, "id"); got != "appinfo-1" {
		t.Errorf("imported id = %q, want appinfo-1", got)
	}
	if got := asString(t, impVals, "primary_category"); got != "GAMES" {
		t.Errorf("imported primary_category = %q, want GAMES", got)
	}

	// Warning-only delete.
	deleteDiags := h.deleteResource(t, "apple_app_categories", state)
	if !hasDiagContaining(deleteDiags, tfprotov6.DiagnosticSeverityWarning, "not deleted") {
		t.Errorf("expected warning-only delete diagnostic, got %+v", deleteDiags)
	}
	if mock.LoadState(t).AppCategories["app-1"] == nil {
		t.Error("app categories singleton was unexpectedly deleted")
	}
}

func TestEULAResourceLifecycle(t *testing.T) {
	t.Parallel()

	mock := newMockASC(t, mockASCState{})
	h := newProtoHarness(t)
	h.configureAPIKey(t, mock.BinaryPath())

	// Create.
	state, vals := h.createResource(t, "apple_eula", map[string]tftypes.Value{
		"app_id":         strVal("app-1"),
		"agreement_text": strVal("Custom EULA v1"),
		"territories":    strSetVal("USA", "CAN"),
	})
	eulaID := asString(t, vals, "id")
	if eulaID == "" {
		t.Fatal("expected non-empty EULA ID")
	}
	if got := asStringSet(t, vals, "territories"); !slices.Equal(got, []string{"CAN", "USA"}) {
		t.Errorf("territories = %v, want [CAN USA]", got)
	}

	// Update.
	state, vals = h.updateResource(t, "apple_eula", state, map[string]tftypes.Value{
		"app_id":         strVal("app-1"),
		"agreement_text": strVal("Custom EULA v2"),
		"territories":    strSetVal("USA", "GBR"),
	})
	if got := asString(t, vals, "agreement_text"); got != "Custom EULA v2" {
		t.Errorf("updated agreement_text = %q, want Custom EULA v2", got)
	}
	if got := asStringSet(t, vals, "territories"); !slices.Equal(got, []string{"GBR", "USA"}) {
		t.Errorf("updated territories = %v, want [GBR USA]", got)
	}

	// Import.
	_, impVals := h.importResource(t, "apple_eula", eulaID)
	if got := asString(t, impVals, "app_id"); got != "app-1" {
		t.Errorf("imported app_id = %q, want app-1", got)
	}
	if got := asString(t, impVals, "agreement_text"); got != "Custom EULA v2" {
		t.Errorf("imported agreement_text = %q, want Custom EULA v2", got)
	}

	// Delete.
	h.deleteResource(t, "apple_eula", state)
	if _, exists := mock.LoadState(t).EULAs[eulaID]; exists {
		t.Errorf("EULA %q still present after delete", eulaID)
	}
	_, _, removed := h.readResource(t, "apple_eula", state)
	if !removed {
		t.Error("expected ReadResource on deleted EULA to remove from state")
	}
}

func TestAccessibilityDeclarationResourceLifecycle(t *testing.T) {
	t.Parallel()

	mock := newMockASC(t, mockASCState{})
	h := newProtoHarness(t)
	h.configureAPIKey(t, mock.BinaryPath())

	// Create with publish = true (runs create then update --publish=true).
	state, vals := h.createResource(t, "apple_accessibility_declaration", map[string]tftypes.Value{
		"app_id":                  strVal("app-1"),
		"device_family":           strVal("IPHONE"),
		"publish":                 boolVal(true),
		"supports_dark_interface": boolVal(true),
		"supports_voiceover":      boolVal(true),
		"supports_captions":       boolVal(false),
	})
	declID := asString(t, vals, "id")
	if declID == "" {
		t.Fatal("expected non-empty accessibility declaration ID")
	}
	if got := asString(t, vals, "state"); got != "PUBLISHED" {
		t.Errorf("state = %q, want PUBLISHED", got)
	}
	if !asBool(t, vals, "publish") {
		t.Error("publish = false, want true")
	}
	if !asBool(t, vals, "supports_dark_interface") {
		t.Error("supports_dark_interface = false, want true")
	}

	// Update flags.
	state, vals = h.updateResource(t, "apple_accessibility_declaration", state, map[string]tftypes.Value{
		"app_id":                  strVal("app-1"),
		"device_family":           strVal("IPHONE"),
		"publish":                 boolVal(true),
		"supports_dark_interface": boolVal(true),
		"supports_voiceover":      boolVal(true),
		"supports_captions":       boolVal(true),
		"supports_larger_text":    boolVal(true),
	})
	if !asBool(t, vals, "supports_captions") {
		t.Error("updated supports_captions = false, want true")
	}
	if !asBool(t, vals, "supports_larger_text") {
		t.Error("updated supports_larger_text = false, want true")
	}

	// Import.
	_, impVals := h.importResource(t, "apple_accessibility_declaration", declID)
	if got := asString(t, impVals, "device_family"); got != "IPHONE" {
		t.Errorf("imported device_family = %q, want IPHONE", got)
	}
	if got := asString(t, impVals, "state"); got != "PUBLISHED" {
		t.Errorf("imported state = %q, want PUBLISHED", got)
	}

	// Delete.
	h.deleteResource(t, "apple_accessibility_declaration", state)
	if _, exists := mock.LoadState(t).AccessibilityDeclarations[declID]; exists {
		t.Errorf("accessibility declaration %q still present after delete", declID)
	}
	_, _, removed := h.readResource(t, "apple_accessibility_declaration", state)
	if !removed {
		t.Error("expected ReadResource on deleted accessibility declaration to remove from state")
	}
}

func TestAppAvailabilityResourceLifecycle(t *testing.T) {
	t.Parallel()

	mock := newMockASC(t, mockASCState{})
	h := newProtoHarness(t)
	h.configureAPIKey(t, mock.BinaryPath())

	// Create.
	state, vals := h.createResource(t, "apple_app_availability", map[string]tftypes.Value{
		"app_id":                       strVal("app-1"),
		"available_in_new_territories": boolVal(true),
		"territories":                  strSetVal("USA", "CAN"),
		"available":                    boolVal(true),
	})
	availID := asString(t, vals, "id")
	if availID == "" {
		t.Fatal("expected non-empty app availability ID")
	}
	if !asBool(t, vals, "available_in_new_territories") {
		t.Error("available_in_new_territories = false, want true")
	}

	// Update territories and availability.
	state, vals = h.updateResource(t, "apple_app_availability", state, map[string]tftypes.Value{
		"app_id":                       strVal("app-1"),
		"available_in_new_territories": boolVal(true),
		"territories":                  strSetVal("USA", "GBR"),
		"available":                    boolVal(false),
	})
	if asBool(t, vals, "available") {
		t.Error("updated available = true, want false")
	}
	mockAvail := mock.LoadState(t).AppAvailabilities["app-1"]
	if mockAvail == nil || mockAvail.Available || !slices.Equal(mockAvail.Territories, []string{"GBR", "USA"}) {
		t.Errorf("unexpected mock availability after update: %+v", mockAvail)
	}

	// Import by <app_id>.
	_, impVals := h.importResource(t, "apple_app_availability", "app-1")
	if got := asString(t, impVals, "id"); got != availID {
		t.Errorf("imported id = %q, want %q", got, availID)
	}
	if !asBool(t, impVals, "available_in_new_territories") {
		t.Error("imported available_in_new_territories = false, want true")
	}

	// Warning-only delete.
	deleteDiags := h.deleteResource(t, "apple_app_availability", state)
	if !hasDiagContaining(deleteDiags, tfprotov6.DiagnosticSeverityWarning, "not deleted") {
		t.Errorf("expected warning-only delete diagnostic, got %+v", deleteDiags)
	}
	if mock.LoadState(t).AppAvailabilities["app-1"] == nil {
		t.Error("app availability record was unexpectedly deleted")
	}
}

func TestAppPriceScheduleResourceLifecycle(t *testing.T) {
	t.Parallel()

	mock := newMockASC(t, mockASCState{})
	h := newProtoHarness(t)
	h.configureAPIKey(t, mock.BinaryPath())

	// ValidateConfig rejects conflicting price selectors.
	meta := h.resourceSchemas["apple_app_price_schedule"]
	valResp, err := h.server.ValidateResourceConfig(context.Background(), &tfprotov6.ValidateResourceConfigRequest{
		TypeName: "apple_app_price_schedule",
		Config: buildDynamicObject(t, meta.objType, map[string]tftypes.Value{
			"app_id": strVal("app-1"),
			"free":   boolVal(true),
			"price":  strVal("4.99"),
		}),
	})
	if err != nil {
		t.Fatalf("ValidateResourceConfig: %v", err)
	}
	if !hasDiagContaining(valResp.Diagnostics, tfprotov6.DiagnosticSeverityError, "Invalid price schedule selector") {
		t.Errorf("expected selector validation error, got %+v", valResp.Diagnostics)
	}

	// Create with free = true and explicit start_date.
	state, vals := h.createResource(t, "apple_app_price_schedule", map[string]tftypes.Value{
		"app_id":     strVal("app-1"),
		"free":       boolVal(true),
		"start_date": strVal("2026-12-20"),
	})
	schedID := asString(t, vals, "id")
	if schedID == "" {
		t.Fatal("expected non-empty price schedule ID")
	}
	if got := asString(t, vals, "base_territory"); got != "USA" {
		t.Errorf("base_territory = %q, want USA", got)
	}
	if got := asString(t, vals, "start_date"); got != "2026-12-20" {
		t.Errorf("start_date = %q, want 2026-12-20", got)
	}
	if !mock.LoadState(t).AppPriceSchedules["app-1"].Free {
		t.Error("mock price schedule Free = false, want true")
	}

	// Read must preserve start_date even though Apple returns null / omits it.
	state, readVals, removed := h.readResource(t, "apple_app_price_schedule", state)
	if removed {
		t.Fatal("app price schedule unexpectedly removed on Read")
	}
	if got := asString(t, readVals, "start_date"); got != "2026-12-20" {
		t.Errorf("start_date after Read = %q, want 2026-12-20", got)
	}

	// Update to paid price with base_territory = GBR and new start_date.
	state, vals = h.updateResource(t, "apple_app_price_schedule", state, map[string]tftypes.Value{
		"app_id":         strVal("app-1"),
		"base_territory": strVal("GBR"),
		"price":          strVal("4.99"),
		"start_date":     strVal("2027-01-01"),
	})
	if got := asString(t, vals, "base_territory"); got != "GBR" {
		t.Errorf("updated base_territory = %q, want GBR", got)
	}
	if got := asString(t, vals, "price"); got != "4.99" {
		t.Errorf("updated price = %q, want 4.99", got)
	}
	if got := asString(t, vals, "start_date"); got != "2027-01-01" {
		t.Errorf("updated start_date = %q, want 2027-01-01", got)
	}
	mockSched := mock.LoadState(t).AppPriceSchedules["app-1"]
	if mockSched.Free || mockSched.Price != "4.99" || mockSched.BaseTerritory != "GBR" {
		t.Errorf("unexpected mock price schedule after update: %+v", mockSched)
	}

	// Import by <app_id>.
	_, impVals := h.importResource(t, "apple_app_price_schedule", "app-1")
	if got := asString(t, impVals, "id"); got != schedID {
		t.Errorf("imported id = %q, want %q", got, schedID)
	}
	if got := asString(t, impVals, "base_territory"); got != "GBR" {
		t.Errorf("imported base_territory = %q, want GBR", got)
	}

	// Warning-only delete.
	deleteDiags := h.deleteResource(t, "apple_app_price_schedule", state)
	if !hasDiagContaining(deleteDiags, tfprotov6.DiagnosticSeverityWarning, "not deleted") {
		t.Errorf("expected warning-only delete diagnostic, got %+v", deleteDiags)
	}
	if mock.LoadState(t).AppPriceSchedules["app-1"] == nil {
		t.Error("app price schedule was unexpectedly deleted")
	}
}

func TestSubscriptionGroupResourceLifecycle(t *testing.T) {
	t.Parallel()

	mock := newMockASC(t, mockASCState{})
	h := newProtoHarness(t)
	h.configureAPIKey(t, mock.BinaryPath())

	// Create.
	state, vals := h.createResource(t, "apple_subscription_group", map[string]tftypes.Value{
		"app_id":         strVal("app-1"),
		"reference_name": strVal("Pro Tier"),
	})
	groupID := asString(t, vals, "id")
	if groupID == "" {
		t.Fatal("expected non-empty subscription group ID")
	}

	// Update.
	state, vals = h.updateResource(t, "apple_subscription_group", state, map[string]tftypes.Value{
		"app_id":         strVal("app-1"),
		"reference_name": strVal("Pro Tier Renamed"),
	})
	if got := asString(t, vals, "reference_name"); got != "Pro Tier Renamed" {
		t.Errorf("updated reference_name = %q, want Pro Tier Renamed", got)
	}

	// Import by <app_id>/<id>.
	_, impVals := h.importResource(t, "apple_subscription_group", "app-1/"+groupID)
	if got := asString(t, impVals, "app_id"); got != "app-1" {
		t.Errorf("imported app_id = %q, want app-1", got)
	}
	if got := asString(t, impVals, "reference_name"); got != "Pro Tier Renamed" {
		t.Errorf("imported reference_name = %q, want Pro Tier Renamed", got)
	}

	// Delete.
	h.deleteResource(t, "apple_subscription_group", state)
	if _, exists := mock.LoadState(t).SubscriptionGroups[groupID]; exists {
		t.Errorf("subscription group %q still present after delete", groupID)
	}
	_, _, removed := h.readResource(t, "apple_subscription_group", state)
	if !removed {
		t.Error("expected ReadResource on deleted subscription group to remove from state")
	}
}

func TestSubscriptionResourceLifecycle(t *testing.T) {
	t.Parallel()

	mock := newMockASC(t, mockASCState{})
	h := newProtoHarness(t)
	h.configureAPIKey(t, mock.BinaryPath())

	// Create.
	state, vals := h.createResource(t, "apple_subscription", map[string]tftypes.Value{
		"group_id":            strVal("sg-1"),
		"product_id":          strVal("com.example.pro.monthly"),
		"reference_name":      strVal("Pro Monthly"),
		"subscription_period": strVal("ONE_MONTH"),
		"group_level":         intVal(1),
		"family_sharable":     boolVal(false),
		"review_note":         strVal("Initial review note"),
	})
	subID := asString(t, vals, "id")
	if subID == "" {
		t.Fatal("expected non-empty subscription ID")
	}
	if got := asString(t, vals, "state"); got != "MISSING_METADATA" {
		t.Errorf("state = %q, want MISSING_METADATA", got)
	}

	// Update.
	state, vals = h.updateResource(t, "apple_subscription", state, map[string]tftypes.Value{
		"group_id":            strVal("sg-1"),
		"product_id":          strVal("com.example.pro.monthly"),
		"reference_name":      strVal("Pro Yearly"),
		"subscription_period": strVal("ONE_YEAR"),
		"group_level":         intVal(2),
		"family_sharable":     boolVal(true),
		"review_note":         strVal("Updated review note"),
	})
	if got := asString(t, vals, "reference_name"); got != "Pro Yearly" {
		t.Errorf("updated reference_name = %q, want Pro Yearly", got)
	}
	if got := asString(t, vals, "subscription_period"); got != "ONE_YEAR" {
		t.Errorf("updated subscription_period = %q, want ONE_YEAR", got)
	}
	if got := asInt64(t, vals, "group_level"); got != 2 {
		t.Errorf("updated group_level = %d, want 2", got)
	}
	if !asBool(t, vals, "family_sharable") {
		t.Error("updated family_sharable = false, want true")
	}

	// Import by <group_id>/<id>.
	_, impVals := h.importResource(t, "apple_subscription", "sg-1/"+subID)
	if got := asString(t, impVals, "group_id"); got != "sg-1" {
		t.Errorf("imported group_id = %q, want sg-1", got)
	}
	if got := asString(t, impVals, "product_id"); got != "com.example.pro.monthly" {
		t.Errorf("imported product_id = %q, want com.example.pro.monthly", got)
	}

	// Delete.
	h.deleteResource(t, "apple_subscription", state)
	if _, exists := mock.LoadState(t).Subscriptions[subID]; exists {
		t.Errorf("subscription %q still present after delete", subID)
	}
	_, _, removed := h.readResource(t, "apple_subscription", state)
	if !removed {
		t.Error("expected ReadResource on deleted subscription to remove from state")
	}
}

func TestSubscriptionGracePeriodResourceLifecycle(t *testing.T) {
	t.Parallel()

	mock := newMockASC(t, mockASCState{
		SubscriptionGracePeriods: map[string]*mockSubscriptionGracePeriod{
			"app-1": {
				ID:          "sgp-1",
				AppID:       "app-1",
				OptIn:       false,
				Duration:    "THREE_DAYS",
				RenewalType: "ALL_RENEWALS",
			},
		},
	})
	h := newProtoHarness(t)
	h.configureAPIKey(t, mock.BinaryPath())

	// Create updates singleton.
	state, vals := h.createResource(t, "apple_subscription_grace_period", map[string]tftypes.Value{
		"app_id":         strVal("app-1"),
		"opt_in":         boolVal(true),
		"sandbox_opt_in": boolVal(true),
		"duration":       strVal("SIXTEEN_DAYS"),
		"renewal_type":   strVal("ALL_RENEWALS"),
	})
	if got := asString(t, vals, "id"); got != "sgp-1" {
		t.Errorf("id = %q, want sgp-1", got)
	}
	if !asBool(t, vals, "opt_in") || !asBool(t, vals, "sandbox_opt_in") {
		t.Error("expected opt_in and sandbox_opt_in to be true")
	}

	// Update.
	state, vals = h.updateResource(t, "apple_subscription_grace_period", state, map[string]tftypes.Value{
		"app_id":         strVal("app-1"),
		"opt_in":         boolVal(true),
		"sandbox_opt_in": boolVal(false),
		"duration":       strVal("TWENTY_EIGHT_DAYS"),
		"renewal_type":   strVal("PAID_TO_PAID_ONLY"),
	})
	if asBool(t, vals, "sandbox_opt_in") {
		t.Error("updated sandbox_opt_in = true, want false")
	}
	if got := asString(t, vals, "duration"); got != "TWENTY_EIGHT_DAYS" {
		t.Errorf("updated duration = %q, want TWENTY_EIGHT_DAYS", got)
	}

	// Read.
	state, readVals, removed := h.readResource(t, "apple_subscription_grace_period", state)
	if removed {
		t.Fatal("subscription grace period unexpectedly removed on Read")
	}
	if got := asString(t, readVals, "renewal_type"); got != "PAID_TO_PAID_ONLY" {
		t.Errorf("read renewal_type = %q, want PAID_TO_PAID_ONLY", got)
	}

	// Import by <app_id>.
	_, impVals := h.importResource(t, "apple_subscription_grace_period", "app-1")
	if got := asString(t, impVals, "id"); got != "sgp-1" {
		t.Errorf("imported id = %q, want sgp-1", got)
	}

	// Warning-only delete.
	deleteDiags := h.deleteResource(t, "apple_subscription_grace_period", state)
	if !hasDiagContaining(deleteDiags, tfprotov6.DiagnosticSeverityWarning, "not deleted") {
		t.Errorf("expected warning-only delete diagnostic, got %+v", deleteDiags)
	}
	if mock.LoadState(t).SubscriptionGracePeriods["app-1"] == nil {
		t.Error("subscription grace period singleton was unexpectedly deleted")
	}
}

func TestInAppPurchaseResourceLifecycle(t *testing.T) {
	t.Parallel()

	mock := newMockASC(t, mockASCState{})
	h := newProtoHarness(t)
	h.configureAPIKey(t, mock.BinaryPath())

	// Create.
	state, vals := h.createResource(t, "apple_in_app_purchase", map[string]tftypes.Value{
		"app_id":          strVal("app-1"),
		"product_id":      strVal("com.example.pro.lifetime"),
		"type":            strVal("NON_CONSUMABLE"),
		"reference_name":  strVal("Lifetime Unlock"),
		"family_sharable": boolVal(false),
		"review_note":     strVal("Tap Restore Purchases"),
	})
	iapID := asString(t, vals, "id")
	if iapID == "" {
		t.Fatal("expected non-empty IAP ID")
	}
	if got := asString(t, vals, "state"); got != "MISSING_METADATA" {
		t.Errorf("state = %q, want MISSING_METADATA", got)
	}

	// Update.
	state, vals = h.updateResource(t, "apple_in_app_purchase", state, map[string]tftypes.Value{
		"app_id":          strVal("app-1"),
		"product_id":      strVal("com.example.pro.lifetime"),
		"type":            strVal("NON_CONSUMABLE"),
		"reference_name":  strVal("Lifetime Unlock v2"),
		"family_sharable": boolVal(true),
		"review_note":     strVal("Tap Unlock Pro"),
	})
	if got := asString(t, vals, "reference_name"); got != "Lifetime Unlock v2" {
		t.Errorf("updated reference_name = %q, want Lifetime Unlock v2", got)
	}
	if !asBool(t, vals, "family_sharable") {
		t.Error("updated family_sharable = false, want true")
	}

	// Import by <app_id>/<id>.
	_, impVals := h.importResource(t, "apple_in_app_purchase", "app-1/"+iapID)
	if got := asString(t, impVals, "app_id"); got != "app-1" {
		t.Errorf("imported app_id = %q, want app-1", got)
	}
	if got := asString(t, impVals, "product_id"); got != "com.example.pro.lifetime" {
		t.Errorf("imported product_id = %q, want com.example.pro.lifetime", got)
	}

	// Delete.
	h.deleteResource(t, "apple_in_app_purchase", state)
	if _, exists := mock.LoadState(t).InAppPurchases[iapID]; exists {
		t.Errorf("in-app purchase %q still present after delete", iapID)
	}
	_, _, removed := h.readResource(t, "apple_in_app_purchase", state)
	if !removed {
		t.Error("expected ReadResource on deleted in-app purchase to remove from state")
	}
}

func TestOfficialResourcesRejectWebSessionAuthMode(t *testing.T) {
	t.Parallel()

	mock := newMockASC(t, mockASCState{
		WebAuthAuthenticated: true,
	})
	h := newProtoHarness(t)
	configureWebSession(t, h, mock.BinaryPath(), "")

	cases := []struct {
		typeName string
		attrs    map[string]tftypes.Value
	}{
		{
			typeName: "apple_device",
			attrs: map[string]tftypes.Value{
				"name":     strVal("Reject Device"),
				"udid":     strVal("00008130-000000000000"),
				"platform": strVal("IOS"),
			},
		},
		{
			typeName: "apple_certificate",
			attrs: map[string]tftypes.Value{
				"certificate_type": strVal("IOS_DISTRIBUTION"),
			},
		},
		{
			typeName: "apple_profile",
			attrs: map[string]tftypes.Value{
				"name":            strVal("Reject Profile"),
				"profile_type":    strVal("IOS_APP_STORE"),
				"bundle_id":       strVal("bid-1"),
				"certificate_ids": strSetVal("cert-1"),
			},
		},
		{
			typeName: "apple_merchant_id",
			attrs: map[string]tftypes.Value{
				"identifier": strVal("merchant.com.example.reject"),
				"name":       strVal("Reject Merchant"),
			},
		},
		{
			typeName: "apple_pass_type_id",
			attrs: map[string]tftypes.Value{
				"identifier": strVal("pass.com.example.reject"),
				"name":       strVal("Reject Pass"),
			},
		},
		{
			typeName: "apple_beta_tester",
			attrs: map[string]tftypes.Value{
				"app_id":    strVal("app-1"),
				"email":     strVal("reject@example.com"),
				"group_ids": strSetVal("bg-1"),
			},
		},
		{
			typeName: "apple_beta_app_review_detail",
			attrs: map[string]tftypes.Value{
				"app_id":        strVal("app-1"),
				"contact_email": strVal("reject@example.com"),
			},
		},
		{
			typeName: "apple_beta_license_agreement",
			attrs: map[string]tftypes.Value{
				"app_id":         strVal("app-1"),
				"agreement_text": strVal("Reject"),
			},
		},
		{
			typeName: "apple_user",
			attrs: map[string]tftypes.Value{
				"username": strVal("reject@example.com"),
				"roles":    strSetVal("DEVELOPER"),
			},
		},
		{
			typeName: "apple_user_invitation",
			attrs: map[string]tftypes.Value{
				"email":      strVal("reject@example.com"),
				"first_name": strVal("Re"),
				"last_name":  strVal("Ject"),
				"roles":      strSetVal("DEVELOPER"),
			},
		},
		{
			typeName: "apple_age_rating_declaration",
			attrs: map[string]tftypes.Value{
				"app_id":   strVal("app-1"),
				"all_none": boolVal(true),
			},
		},
		{
			typeName: "apple_app_categories",
			attrs: map[string]tftypes.Value{
				"app_id":           strVal("app-1"),
				"primary_category": strVal("PRODUCTIVITY"),
			},
		},
		{
			typeName: "apple_eula",
			attrs: map[string]tftypes.Value{
				"app_id":         strVal("app-1"),
				"agreement_text": strVal("Reject EULA"),
				"territories":    strSetVal("USA"),
			},
		},
		{
			typeName: "apple_accessibility_declaration",
			attrs: map[string]tftypes.Value{
				"app_id":        strVal("app-1"),
				"device_family": strVal("IPHONE"),
			},
		},
		{
			typeName: "apple_app_availability",
			attrs: map[string]tftypes.Value{
				"app_id":                       strVal("app-1"),
				"available_in_new_territories": boolVal(true),
			},
		},
		{
			typeName: "apple_app_price_schedule",
			attrs: map[string]tftypes.Value{
				"app_id": strVal("app-1"),
				"free":   boolVal(true),
			},
		},
		{
			typeName: "apple_subscription_group",
			attrs: map[string]tftypes.Value{
				"app_id":         strVal("app-1"),
				"reference_name": strVal("Reject Group"),
			},
		},
		{
			typeName: "apple_subscription",
			attrs: map[string]tftypes.Value{
				"group_id":            strVal("sg-1"),
				"product_id":          strVal("com.example.reject.monthly"),
				"reference_name":      strVal("Reject Sub"),
				"subscription_period": strVal("ONE_MONTH"),
			},
		},
		{
			typeName: "apple_subscription_grace_period",
			attrs: map[string]tftypes.Value{
				"app_id": strVal("app-1"),
				"opt_in": boolVal(true),
			},
		},
		{
			typeName: "apple_in_app_purchase",
			attrs: map[string]tftypes.Value{
				"app_id":         strVal("app-1"),
				"product_id":     strVal("com.example.reject.iap"),
				"type":           strVal("NON_CONSUMABLE"),
				"reference_name": strVal("Reject IAP"),
			},
		},
	}

	for _, tc := range cases {
		t.Run(tc.typeName, func(t *testing.T) {
			t.Parallel()
			_, _, diags := tryCreateResource(t, h, tc.typeName, tc.attrs, nil)
			if !hasDiagContaining(diags, tfprotov6.DiagnosticSeverityError, "api_key") {
				t.Errorf("%s under auth_mode=web_session: expected error mentioning api_key, got %+v", tc.typeName, diags)
			}
		})
	}
}
