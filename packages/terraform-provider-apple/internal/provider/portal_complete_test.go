package provider_test

import (
	"maps"
	"slices"
	"strings"
	"testing"

	"github.com/hashicorp/terraform-plugin-go/tfprotov6"
	"github.com/hashicorp/terraform-plugin-go/tftypes"
)

func strMapVal(items map[string]string) tftypes.Value {
	elems := make(map[string]tftypes.Value, len(items))
	for k, v := range items {
		elems[k] = strVal(v)
	}
	return tftypes.NewValue(tftypes.Map{ElementType: tftypes.String}, elems)
}

func asStringMap(t *testing.T, vals map[string]tftypes.Value, key string) map[string]string {
	t.Helper()
	v, ok := vals[key]
	if !ok {
		t.Fatalf("attribute %q not found in state", key)
	}
	if v.IsNull() {
		return nil
	}
	var raw map[string]tftypes.Value
	if err := v.As(&raw); err != nil {
		t.Fatalf("attribute %q as map: %v", key, err)
	}
	out := make(map[string]string, len(raw))
	for k, elem := range raw {
		var s string
		if err := elem.As(&s); err != nil {
			t.Fatalf("attribute %q map element %q as string: %v", key, k, err)
		}
		out[k] = s
	}
	return out
}

func TestAppResourceLifecycle(t *testing.T) {
	t.Parallel()

	mock := newMockASC(t, mockASCState{WebAuthAuthenticated: true})
	h := newProtoHarness(t)
	configureWebSession(t, h, mock.BinaryPath(), "")

	// Create with default web-session settings resolved via Read-back and --auto-rename=false verified.
	state, vals := h.createResource(t, "apple_app", map[string]tftypes.Value{
		"name":           strVal("Facet Notes"),
		"bundle_id":      strVal("com.example.facet"),
		"sku":            strVal("FACET-001"),
		"platform":       strVal("IOS"),
		"primary_locale": strVal("en-US"),
		"version":        strVal("1.0"),
		"company_name":   strVal("Example Labs"),
	})
	appID := asString(t, vals, "id")
	if appID == "" {
		t.Fatal("expected non-empty app ID")
	}
	if !mock.LoadState(t).PortalApps[appID].AutoRenameFalse {
		t.Error("expected asc web apps create to pass --auto-rename=false")
	}
	if asBool(t, vals, "allow_delete") {
		t.Error("expected allow_delete default to be false")
	}
	if got := asString(t, vals, "distribution_method"); got != "public" {
		t.Errorf("initial distribution_method = %q, want public", got)
	}

	// Update compatibility, distribution, tax category, and medical device settings.
	state, vals = h.updateResource(t, "apple_app", state, map[string]tftypes.Value{
		"name":                    strVal("Facet Notes"),
		"bundle_id":               strVal("com.example.facet"),
		"sku":                     strVal("FACET-001"),
		"platform":                strVal("IOS"),
		"primary_locale":          strVal("en-US"),
		"version":                 strVal("1.0"),
		"company_name":            strVal("Example Labs"),
		"ios_app_on_mac":          boolVal(true),
		"ios_app_on_vision_pro":   boolVal(true),
		"distribution_method":     strVal("public"),
		"education_discount":      strVal("discounted"),
		"tax_category":            strVal("TAX_SOFTWARE"),
		"tax_conditions":          strSetVal("COND_A", "COND_B"),
		"medical_device_declared": boolVal(true),
		"allow_delete":            boolVal(false),
	})
	if !asBool(t, vals, "ios_app_on_mac") || !asBool(t, vals, "ios_app_on_vision_pro") {
		t.Error("expected compatibility flags to be true after update")
	}
	if got := asString(t, vals, "education_discount"); got != "discounted" {
		t.Errorf("education_discount = %q, want discounted", got)
	}
	if got := asString(t, vals, "tax_category"); got != "TAX_SOFTWARE" {
		t.Errorf("tax_category = %q, want TAX_SOFTWARE", got)
	}
	if !asBool(t, vals, "medical_device_declared") {
		t.Error("expected medical_device_declared=true after update")
	}

	// Read refreshes all settings.
	state, readVals, removed := h.readResource(t, "apple_app", state)
	if removed {
		t.Fatal("apple_app unexpectedly removed on Read")
	}
	if got := asStringSet(t, readVals, "tax_conditions"); !slices.Equal(got, []string{"COND_A", "COND_B"}) {
		t.Errorf("tax_conditions on Read = %v, want [COND_A COND_B]", got)
	}

	// Import by <app_id>.
	_, impVals := h.importResource(t, "apple_app", appID)
	if got := asString(t, impVals, "id"); got != appID {
		t.Errorf("imported id = %q, want %q", got, appID)
	}
	if !asBool(t, impVals, "ios_app_on_mac") || !asBool(t, impVals, "medical_device_declared") {
		t.Error("expected imported app to include compatibility and medical device settings")
	}
	if got := asString(t, impVals, "tax_category"); got != "TAX_SOFTWARE" {
		t.Errorf("imported tax_category = %q, want TAX_SOFTWARE", got)
	}
	if asBool(t, impVals, "allow_delete") {
		t.Error("expected imported allow_delete to default to false")
	}

	// Delete with allow_delete=false warns and keeps the app in App Store Connect.
	warnDiags := h.deleteResource(t, "apple_app", state)
	if !hasDiagContaining(warnDiags, tfprotov6.DiagnosticSeverityWarning, "App not deleted in App Store Connect") {
		t.Errorf("expected warning-only delete diagnostic, got %+v", warnDiags)
	}
	if mock.LoadState(t).PortalApps[appID] == nil {
		t.Fatal("app was unexpectedly deleted when allow_delete=false")
	}

	// Enable allow_delete=true, then delete removes the app remotely.
	state, _ = h.updateResource(t, "apple_app", state, map[string]tftypes.Value{
		"name":                    strVal("Facet Notes"),
		"bundle_id":               strVal("com.example.facet"),
		"sku":                     strVal("FACET-001"),
		"platform":                strVal("IOS"),
		"primary_locale":          strVal("en-US"),
		"version":                 strVal("1.0"),
		"company_name":            strVal("Example Labs"),
		"ios_app_on_mac":          boolVal(true),
		"ios_app_on_vision_pro":   boolVal(true),
		"distribution_method":     strVal("public"),
		"education_discount":      strVal("discounted"),
		"tax_category":            strVal("TAX_SOFTWARE"),
		"tax_conditions":          strSetVal("COND_A", "COND_B"),
		"medical_device_declared": boolVal(true),
		"allow_delete":            boolVal(true),
	})
	delDiags := h.deleteResource(t, "apple_app", state)
	if hasDiagContaining(delDiags, tfprotov6.DiagnosticSeverityWarning, "App not deleted") {
		t.Errorf("unexpected warning-only diagnostic when allow_delete=true: %+v", delDiags)
	}
	if mock.LoadState(t).PortalApps[appID] != nil {
		t.Errorf("app %q still present in mock portal after real delete", appID)
	}

	// Read after real deletion removes from state.
	_, _, removed = h.readResource(t, "apple_app", state)
	if !removed {
		t.Error("expected Read after real app delete to remove resource from state")
	}
}

func TestAppPrivacyResourceLifecycle(t *testing.T) {
	t.Parallel()

	mock := newMockASC(t, mockASCState{WebAuthAuthenticated: true})
	h := newProtoHarness(t)
	configureWebSession(t, h, mock.BinaryPath(), "")

	declV1 := `{ "schemaVersion": 1, "dataUsages": [] }`
	declV2Pretty := "{\n  \"schemaVersion\": 1,\n  \"dataUsages\": [\n    {\"category\": \"DIAGNOSTICS\", \"purposes\": [\"APP_FUNCTIONALITY\"]}\n  ]\n}"
	declV2Canonical := `{"dataUsages":[{"category":"DIAGNOSTICS","purposes":["APP_FUNCTIONALITY"]}],"schemaVersion":1}`

	// Create and publish.
	state, vals := h.createResource(t, "apple_app_privacy", map[string]tftypes.Value{
		"app_id":           strVal("app-100"),
		"declaration_json": strVal(declV1),
		"allow_deletes":    boolVal(true),
		"publish":          boolVal(true),
	})
	if got := asString(t, vals, "id"); got != "app-100" {
		t.Errorf("id = %q, want app-100", got)
	}
	if !asBool(t, vals, "published") {
		t.Error("expected published=true after create with publish=true")
	}
	stAfterCreate := mock.LoadState(t).AppPrivacy["app-100"]
	if stAfterCreate == nil || !stAfterCreate.Published || stAfterCreate.PublishCount != 1 || !stAfterCreate.LastAllowDeletes {
		t.Fatalf("unexpected mock app privacy state after create: %+v", stAfterCreate)
	}

	// Update declaration_json.
	state, vals = h.updateResource(t, "apple_app_privacy", state, map[string]tftypes.Value{
		"app_id":           strVal("app-100"),
		"declaration_json": strVal(declV2Pretty),
		"allow_deletes":    boolVal(true),
		"publish":          boolVal(true),
	})
	if !asBool(t, vals, "published") {
		t.Error("expected published=true after update")
	}

	// Read preserves semantically identical user-formatted JSON.
	state, readVals, removed := h.readResource(t, "apple_app_privacy", state)
	if removed {
		t.Fatal("apple_app_privacy unexpectedly removed on Read")
	}
	if got := asString(t, readVals, "declaration_json"); got != declV2Pretty {
		t.Errorf("declaration_json on Read = %q, want preserved %q", got, declV2Pretty)
	}

	// Import returns canonicalized JSON pulled from mock file.
	st := mock.LoadState(t)
	st.AppPrivacy["app-100"].DeclarationJSON = declV2Pretty
	mock.SaveState(t, st)

	_, impVals := h.importResource(t, "apple_app_privacy", "app-100")
	if got := asString(t, impVals, "declaration_json"); got != declV2Canonical {
		t.Errorf("imported declaration_json = %q, want canonical %q", got, declV2Canonical)
	}
	if !asBool(t, impVals, "published") {
		t.Error("expected imported published=true")
	}

	// Delete warns and leaves remote privacy declaration intact.
	deleteDiags := h.deleteResource(t, "apple_app_privacy", state)
	if !hasDiagContaining(deleteDiags, tfprotov6.DiagnosticSeverityWarning, "App privacy declaration not deleted") {
		t.Errorf("expected forget-on-delete warning, got %+v", deleteDiags)
	}
	if mock.LoadState(t).AppPrivacy["app-100"] == nil {
		t.Error("app privacy unexpectedly deleted from mock state")
	}
}

func TestAppSandboxEntitlementsResourceLifecycle(t *testing.T) {
	t.Parallel()

	mock := newMockASC(t, mockASCState{WebAuthAuthenticated: true})
	h := newProtoHarness(t)
	configureWebSession(t, h, mock.BinaryPath(), "")

	initial := map[string]string{
		"com.apple.security.files.user-selected.read-write": "Allows user to open and save vault files.",
		"com.apple.security.network.client":                 "Syncs notes with iCloud and user servers.",
	}
	state, vals := h.createResource(t, "apple_app_sandbox_entitlements", map[string]tftypes.Value{
		"version_id":   strVal("ver-macos-1"),
		"entitlements": strMapVal(initial),
	})
	if got := asString(t, vals, "id"); got != "ver-macos-1" {
		t.Errorf("id = %q, want ver-macos-1", got)
	}
	if got := asStringMap(t, vals, "entitlements"); !maps.Equal(got, initial) {
		t.Errorf("entitlements after create = %v, want %v", got, initial)
	}

	// Update: keep one key with updated justification, add one key, remove network.client.
	updated := map[string]string{
		"com.apple.security.files.user-selected.read-write": "Allows user to select folders for Markdown vaults.",
		"com.apple.security.print":                          "Allows printing rendered notes.",
	}
	state, vals = h.updateResource(t, "apple_app_sandbox_entitlements", state, map[string]tftypes.Value{
		"version_id":   strVal("ver-macos-1"),
		"entitlements": strMapVal(updated),
	})
	if got := asStringMap(t, vals, "entitlements"); !maps.Equal(got, updated) {
		t.Errorf("entitlements after update = %v, want %v", got, updated)
	}
	stAfterUpdate := mock.LoadState(t)
	if !maps.Equal(stAfterUpdate.SandboxEntitlements["ver-macos-1"], updated) {
		t.Errorf("mock sandbox entitlements = %v, want %v", stAfterUpdate.SandboxEntitlements["ver-macos-1"], updated)
	}
	if !slices.Contains(stAfterUpdate.DeletedSandboxEntitlements, "ver-macos-1/com.apple.security.network.client") {
		t.Errorf("expected stale entitlement delete call, got %v", stAfterUpdate.DeletedSandboxEntitlements)
	}

	// Read.
	state, readVals, removed := h.readResource(t, "apple_app_sandbox_entitlements", state)
	if removed {
		t.Fatal("sandbox entitlements unexpectedly removed on Read")
	}
	if got := asStringMap(t, readVals, "entitlements"); !maps.Equal(got, updated) {
		t.Errorf("entitlements on Read = %v, want %v", got, updated)
	}

	// Import by <version_id>.
	_, impVals := h.importResource(t, "apple_app_sandbox_entitlements", "ver-macos-1")
	if got := asStringMap(t, impVals, "entitlements"); !maps.Equal(got, updated) {
		t.Errorf("imported entitlements = %v, want %v", got, updated)
	}

	// Delete removes all remaining entitlements.
	h.deleteResource(t, "apple_app_sandbox_entitlements", state)
	if remaining := mock.LoadState(t).SandboxEntitlements["ver-macos-1"]; len(remaining) != 0 {
		t.Errorf("expected all sandbox entitlements deleted, remaining: %v", remaining)
	}
}

func TestPushKeyResourceLifecycle(t *testing.T) {
	t.Parallel()

	mock := newMockASC(t, mockASCState{WebAuthAuthenticated: true})
	h := newProtoHarness(t)
	configureWebSession(t, h, mock.BinaryPath(), "")

	state, vals := h.createResource(t, "apple_push_key", map[string]tftypes.Value{
		"name": strVal("Facet APNs Key"),
	})
	keyID := asString(t, vals, "id")
	pem := asString(t, vals, "private_key_pem")
	if keyID == "" || !strings.Contains(pem, "BEGIN PRIVATE KEY") {
		t.Fatalf("expected key ID and PEM private key on create, got id=%q pem=%q", keyID, pem)
	}

	// Read must preserve one-time private_key_pem.
	state, readVals, removed := h.readResource(t, "apple_push_key", state)
	if removed {
		t.Fatal("push key unexpectedly removed on Read")
	}
	if got := asString(t, readVals, "private_key_pem"); got != pem {
		t.Errorf("private_key_pem after Read = %q, want %q", got, pem)
	}

	// Import by <key_id>.
	_, impVals := h.importResource(t, "apple_push_key", keyID)
	if got := asString(t, impVals, "name"); got != "Facet APNs Key" {
		t.Errorf("imported name = %q, want Facet APNs Key", got)
	}
	if !impVals["private_key_pem"].IsNull() {
		t.Errorf("expected imported private_key_pem to be null, got %v", impVals["private_key_pem"])
	}

	// Delete revokes key.
	h.deleteResource(t, "apple_push_key", state)
	if mock.LoadState(t).PortalAuthKeys[keyID] != nil {
		t.Errorf("push key %q still present after revoke", keyID)
	}

	// Read after revoke removes from state.
	_, _, removed = h.readResource(t, "apple_push_key", state)
	if !removed {
		t.Error("expected Read after push key revoke to remove resource from state")
	}
}

func TestSignInKeyResourceLifecycle(t *testing.T) {
	t.Parallel()

	mock := newMockASC(t, mockASCState{WebAuthAuthenticated: true})
	h := newProtoHarness(t)
	configureWebSession(t, h, mock.BinaryPath(), "")

	state, vals := h.createResource(t, "apple_sign_in_key", map[string]tftypes.Value{
		"name":      strVal("Facet SIWA Key"),
		"bundle_id": strVal("PBID123456"),
	})
	keyID := asString(t, vals, "id")
	pem := asString(t, vals, "private_key_pem")
	if keyID == "" || !strings.Contains(pem, "BEGIN PRIVATE KEY") {
		t.Fatalf("expected key ID and PEM private key on create, got id=%q pem=%q", keyID, pem)
	}
	if got := asString(t, vals, "bundle_id"); got != "PBID123456" {
		t.Errorf("bundle_id = %q, want PBID123456", got)
	}

	// Read preserves one-time private_key_pem.
	state, readVals, removed := h.readResource(t, "apple_sign_in_key", state)
	if removed {
		t.Fatal("sign-in key unexpectedly removed on Read")
	}
	if got := asString(t, readVals, "private_key_pem"); got != pem {
		t.Errorf("private_key_pem after Read = %q, want %q", got, pem)
	}

	// Import by <key_id>.
	_, impVals := h.importResource(t, "apple_sign_in_key", keyID)
	if got := asString(t, impVals, "name"); got != "Facet SIWA Key" {
		t.Errorf("imported name = %q, want Facet SIWA Key", got)
	}
	if got := asString(t, impVals, "bundle_id"); got != "PBID123456" {
		t.Errorf("imported bundle_id = %q, want PBID123456", got)
	}

	// Delete revokes key.
	h.deleteResource(t, "apple_sign_in_key", state)
	if mock.LoadState(t).PortalAuthKeys[keyID] != nil {
		t.Errorf("sign-in key %q still present after revoke", keyID)
	}

	// Read after revoke removes from state.
	_, _, removed = h.readResource(t, "apple_sign_in_key", state)
	if !removed {
		t.Error("expected Read after sign-in key revoke to remove resource from state")
	}
}

func TestServiceIDResourceLifecycle(t *testing.T) {
	t.Parallel()

	mock := newMockASC(t, mockASCState{WebAuthAuthenticated: true})
	h := newProtoHarness(t)
	configureWebSession(t, h, mock.BinaryPath(), "")

	state, vals := h.createResource(t, "apple_service_id", map[string]tftypes.Value{
		"identifier":  strVal("com.example.facet.web"),
		"name":        strVal("Facet Web Sign In"),
		"domains":     strSetVal("auth.example.com"),
		"return_urls": strSetVal("https://auth.example.com/callback"),
	})
	svcID := asString(t, vals, "id")
	if svcID == "" {
		t.Fatal("expected non-empty Services ID")
	}
	if got := asStringSet(t, vals, "domains"); !slices.Equal(got, []string{"auth.example.com"}) {
		t.Errorf("domains = %v, want [auth.example.com]", got)
	}

	// Update: rename + update domains and return_urls.
	state, vals = h.updateResource(t, "apple_service_id", state, map[string]tftypes.Value{
		"identifier":  strVal("com.example.facet.web"),
		"name":        strVal("Facet Web Sign In v2"),
		"domains":     strSetVal("auth.example.com", "login.example.com"),
		"return_urls": strSetVal("https://auth.example.com/callback", "https://login.example.com/cb"),
	})
	if got := asString(t, vals, "name"); got != "Facet Web Sign In v2" {
		t.Errorf("renamed name = %q, want Facet Web Sign In v2", got)
	}

	// Read.
	state, readVals, removed := h.readResource(t, "apple_service_id", state)
	if removed {
		t.Fatal("service id unexpectedly removed on Read")
	}
	wantDomains := []string{"auth.example.com", "login.example.com"}
	wantURLs := []string{"https://auth.example.com/callback", "https://login.example.com/cb"}
	if got := asStringSet(t, readVals, "domains"); !slices.Equal(got, wantDomains) {
		t.Errorf("domains on Read = %v, want %v", got, wantDomains)
	}
	if got := asStringSet(t, readVals, "return_urls"); !slices.Equal(got, wantURLs) {
		t.Errorf("return_urls on Read = %v, want %v", got, wantURLs)
	}

	// Import by <service_id>.
	_, impVals := h.importResource(t, "apple_service_id", svcID)
	if got := asString(t, impVals, "identifier"); got != "com.example.facet.web" {
		t.Errorf("imported identifier = %q, want com.example.facet.web", got)
	}
	if got := asStringSet(t, impVals, "domains"); !slices.Equal(got, wantDomains) {
		t.Errorf("imported domains = %v, want %v", got, wantDomains)
	}

	// Delete.
	h.deleteResource(t, "apple_service_id", state)
	if mock.LoadState(t).ServiceIDs[svcID] != nil {
		t.Errorf("service id %q still present after delete", svcID)
	}
	_, _, removed = h.readResource(t, "apple_service_id", state)
	if !removed {
		t.Error("expected Read after service id delete to remove resource from state")
	}
}

func TestWebsitePushIDResourceLifecycle(t *testing.T) {
	t.Parallel()

	mock := newMockASC(t, mockASCState{WebAuthAuthenticated: true})
	h := newProtoHarness(t)
	configureWebSession(t, h, mock.BinaryPath(), "")

	state, vals := h.createResource(t, "apple_website_push_id", map[string]tftypes.Value{
		"identifier": strVal("web.com.example.facet"),
		"name":       strVal("Facet Safari Push"),
	})
	wpID := asString(t, vals, "id")
	if wpID == "" {
		t.Fatal("expected non-empty Website Push ID")
	}

	// Read.
	state, readVals, removed := h.readResource(t, "apple_website_push_id", state)
	if removed {
		t.Fatal("website push id unexpectedly removed on Read")
	}
	if got := asString(t, readVals, "name"); got != "Facet Safari Push" {
		t.Errorf("name on Read = %q, want Facet Safari Push", got)
	}

	// Import by <website_push_id>.
	_, impVals := h.importResource(t, "apple_website_push_id", wpID)
	if got := asString(t, impVals, "identifier"); got != "web.com.example.facet" {
		t.Errorf("imported identifier = %q, want web.com.example.facet", got)
	}

	// Delete.
	h.deleteResource(t, "apple_website_push_id", state)
	if mock.LoadState(t).WebsitePushIDs[wpID] != nil {
		t.Errorf("website push id %q still present after delete", wpID)
	}
	_, _, removed = h.readResource(t, "apple_website_push_id", state)
	if !removed {
		t.Error("expected Read after website push id delete to remove resource from state")
	}
}

func TestAPIKeyResourceLifecycle(t *testing.T) {
	t.Parallel()

	mock := newMockASC(t, mockASCState{WebAuthAuthenticated: true})
	h := newProtoHarness(t)
	configureWebSession(t, h, mock.BinaryPath(), "")

	state, vals := h.createResource(t, "apple_api_key", map[string]tftypes.Value{
		"name": strVal("CI Deploy Key"),
		"role": strVal("APP_MANAGER"),
	})
	keyID := asString(t, vals, "id")
	pem := asString(t, vals, "private_key_pem")
	if keyID == "" || !strings.Contains(pem, "BEGIN PRIVATE KEY") {
		t.Fatalf("expected API key ID and PEM on create, got id=%q pem=%q", keyID, pem)
	}
	if got := asString(t, vals, "role"); got != "APP_MANAGER" {
		t.Errorf("role = %q, want APP_MANAGER", got)
	}

	// Read preserves one-time private_key_pem.
	state, readVals, removed := h.readResource(t, "apple_api_key", state)
	if removed {
		t.Fatal("api key unexpectedly removed on Read")
	}
	if got := asString(t, readVals, "private_key_pem"); got != pem {
		t.Errorf("private_key_pem after Read = %q, want %q", got, pem)
	}

	// Import by <key_id>.
	_, impVals := h.importResource(t, "apple_api_key", keyID)
	if got := asString(t, impVals, "name"); got != "CI Deploy Key" {
		t.Errorf("imported name = %q, want CI Deploy Key", got)
	}
	if got := asString(t, impVals, "role"); got != "APP_MANAGER" {
		t.Errorf("imported role = %q, want APP_MANAGER", got)
	}

	// Delete revokes key.
	h.deleteResource(t, "apple_api_key", state)
	if mock.LoadState(t).WebAPIKeys[keyID] != nil {
		t.Errorf("api key %q still present after revoke", keyID)
	}
	_, _, removed = h.readResource(t, "apple_api_key", state)
	if !removed {
		t.Error("expected Read after api key revoke to remove resource from state")
	}
}

func TestSandboxTesterResourceLifecycle(t *testing.T) {
	t.Parallel()

	mock := newMockASC(t, mockASCState{WebAuthAuthenticated: true})
	h := newProtoHarness(t)
	configureWebSession(t, h, mock.BinaryPath(), "")

	state, vals := h.createResource(t, "apple_sandbox_tester", map[string]tftypes.Value{
		"first_name": strVal("Alex"),
		"last_name":  strVal("Tester"),
		"email":      strVal("sandbox+1@example.com"),
		"password":   strVal("Sup3rS3cret!"),
		"territory":  strVal("USA"),
	})
	testerID := asString(t, vals, "id")
	if testerID == "" {
		t.Fatal("expected non-empty sandbox tester ID")
	}

	// Read preserves state because asc web sandbox has no list/view endpoint.
	state, readVals, removed := h.readResource(t, "apple_sandbox_tester", state)
	if removed {
		t.Fatal("sandbox tester unexpectedly removed on Read")
	}
	if got := asString(t, readVals, "email"); got != "sandbox+1@example.com" {
		t.Errorf("email on Read = %q, want sandbox+1@example.com", got)
	}
	if got := asString(t, readVals, "password"); got != "Sup3rS3cret!" {
		t.Errorf("password on Read = %q, want preserved password", got)
	}

	// Delete removes tester remotely.
	h.deleteResource(t, "apple_sandbox_tester", state)
	if mock.LoadState(t).SandboxTesters[testerID] != nil {
		t.Errorf("sandbox tester %q still present after delete", testerID)
	}
}

func TestCloudKitKeyResourceLifecycle(t *testing.T) {
	t.Parallel()

	mock := newMockASC(t, mockASCState{WebAuthAuthenticated: true})
	h := newProtoHarness(t)
	configureWebSession(t, h, mock.BinaryPath(), "")

	// 1. Auto-generated key pair captures one-time private_key_pem.
	state, vals := h.createResource(t, "apple_cloudkit_key", map[string]tftypes.Value{
		"container_identifier": strVal("iCloud.com.example.facet"),
		"environment":          strVal("development"),
		"name":                 strVal("Backend S2S Key"),
	})
	keyID := asString(t, vals, "id")
	privPEM := asString(t, vals, "private_key_pem")
	if keyID == "" || !strings.Contains(privPEM, "BEGIN EC PRIVATE KEY") {
		t.Fatalf("expected CloudKit key ID and generated private key PEM, got id=%q pem=%q", keyID, privPEM)
	}
	if !mock.LoadState(t).CloudKitKeys["iCloud.com.example.facet/development"][keyID].GeneratedPrivate {
		t.Error("expected mock CloudKit key to record generated private key via --out")
	}

	// Read preserves one-time private_key_pem.
	state, readVals, removed := h.readResource(t, "apple_cloudkit_key", state)
	if removed {
		t.Fatal("cloudkit key unexpectedly removed on Read")
	}
	if got := asString(t, readVals, "private_key_pem"); got != privPEM {
		t.Errorf("private_key_pem after Read = %q, want %q", got, privPEM)
	}

	// Import by <container>/<env>/<id>.
	_, impVals := h.importResource(t, "apple_cloudkit_key", "iCloud.com.example.facet/development/"+keyID)
	if got := asString(t, impVals, "name"); got != "Backend S2S Key" {
		t.Errorf("imported name = %q, want Backend S2S Key", got)
	}
	if got := asString(t, impVals, "environment"); got != "development" {
		t.Errorf("imported environment = %q, want development", got)
	}

	// Delete revokes key.
	h.deleteResource(t, "apple_cloudkit_key", state)
	if mock.LoadState(t).CloudKitKeys["iCloud.com.example.facet/development"][keyID] != nil {
		t.Errorf("cloudkit key %q still present after revoke", keyID)
	}
	_, _, removed = h.readResource(t, "apple_cloudkit_key", state)
	if !removed {
		t.Error("expected Read after CloudKit key revoke to remove resource from state")
	}

	// 2. Caller-supplied public_key_pem in production (verifies --public-key and --confirm, no private_key_pem).
	suppliedPub := "-----BEGIN PUBLIC KEY-----\nMFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEtest\n-----END PUBLIC KEY-----\n"
	prodState, prodVals := h.createResource(t, "apple_cloudkit_key", map[string]tftypes.Value{
		"container_identifier": strVal("iCloud.com.example.facet"),
		"environment":          strVal("production"),
		"name":                 strVal("Prod Supplied PubKey"),
		"public_key_pem":       strVal(suppliedPub),
	})
	prodKeyID := asString(t, prodVals, "id")
	if prodKeyID == "" {
		t.Fatal("expected non-empty production CloudKit key ID")
	}
	if !prodVals["private_key_pem"].IsNull() {
		t.Errorf("expected private_key_pem to be null when public_key_pem is supplied, got %v", prodVals["private_key_pem"])
	}
	mockProd := mock.LoadState(t).CloudKitKeys["iCloud.com.example.facet/production"][prodKeyID]
	if mockProd == nil || mockProd.GeneratedPrivate || mockProd.PublicKeyPEM != suppliedPub {
		t.Fatalf("unexpected mock production CloudKit key state: %+v", mockProd)
	}
	h.deleteResource(t, "apple_cloudkit_key", prodState)
	if mock.LoadState(t).CloudKitKeys["iCloud.com.example.facet/production"][prodKeyID] != nil {
		t.Errorf("production cloudkit key %q still present after revoke", prodKeyID)
	}
}

func TestCloudKitTokenResourceLifecycle(t *testing.T) {
	t.Parallel()

	mock := newMockASC(t, mockASCState{WebAuthAuthenticated: true})
	h := newProtoHarness(t)
	configureWebSession(t, h, mock.BinaryPath(), "")

	state, vals := h.createResource(t, "apple_cloudkit_token", map[string]tftypes.Value{
		"container_identifier": strVal("iCloud.com.example.facet"),
		"environment":          strVal("production"),
		"name":                 strVal("Facet Web Client"),
		"allowed_origins":      strSetVal("https://app.example.com", "https://staging.example.com"),
		"callback_url":         strVal("https://app.example.com/auth/cloudkit"),
	})
	tokenID := asString(t, vals, "id")
	secretToken := asString(t, vals, "token")
	if tokenID == "" || !strings.HasPrefix(secretToken, "ck-js-secret-") {
		t.Fatalf("expected token ID and secret token on create, got id=%q token=%q", tokenID, secretToken)
	}

	// Read preserves one-time token even though list never returns it.
	state, readVals, removed := h.readResource(t, "apple_cloudkit_token", state)
	if removed {
		t.Fatal("cloudkit token unexpectedly removed on Read")
	}
	if got := asString(t, readVals, "token"); got != secretToken {
		t.Errorf("token after Read = %q, want %q", got, secretToken)
	}
	wantOrigins := []string{"https://app.example.com", "https://staging.example.com"}
	if got := asStringSet(t, readVals, "allowed_origins"); !slices.Equal(got, wantOrigins) {
		t.Errorf("allowed_origins on Read = %v, want %v", got, wantOrigins)
	}

	// Import by <container>/<env>/<id>.
	_, impVals := h.importResource(t, "apple_cloudkit_token", "iCloud.com.example.facet/production/"+tokenID)
	if got := asString(t, impVals, "name"); got != "Facet Web Client" {
		t.Errorf("imported name = %q, want Facet Web Client", got)
	}
	if got := asString(t, impVals, "callback_url"); got != "https://app.example.com/auth/cloudkit" {
		t.Errorf("imported callback_url = %q, want https://app.example.com/auth/cloudkit", got)
	}
	if !impVals["token"].IsNull() {
		t.Errorf("expected imported token to be null, got %v", impVals["token"])
	}

	// Delete revokes token.
	h.deleteResource(t, "apple_cloudkit_token", state)
	if mock.LoadState(t).CloudKitTokens["iCloud.com.example.facet/production"][tokenID] != nil {
		t.Errorf("cloudkit token %q still present after revoke", tokenID)
	}
	_, _, removed = h.readResource(t, "apple_cloudkit_token", state)
	if !removed {
		t.Error("expected Read after CloudKit token revoke to remove resource from state")
	}
}

func TestCloudKitSubscriptionResourceLifecycle(t *testing.T) {
	t.Parallel()

	mock := newMockASC(t, mockASCState{WebAuthAuthenticated: true})
	h := newProtoHarness(t)
	configureWebSession(t, h, mock.BinaryPath(), "")

	s2sPEM := "-----BEGIN EC PRIVATE KEY-----\nMOCK-S2S-PRIVATE\n-----END EC PRIVATE KEY-----\n"
	state, vals := h.createResource(t, "apple_cloudkit_subscription", map[string]tftypes.Value{
		"container_identifier": strVal("iCloud.com.example.facet"),
		"environment":          strVal("production"),
		"record_type":          strVal("Task"),
		"fires_on":             strSetVal("create", "update"),
		"filters":              strListVal("status EQUALS open"),
		"alert_body":           strVal("Task updated"),
		"sound":                strVal("default"),
		"badge":                boolVal(true),
		"content_available":    boolVal(true),
		"fires_once":           boolVal(false),
		"key_id":               strVal("ckkey-s2s-1"),
		"private_key_pem":      strVal(s2sPEM),
	})
	subID := asString(t, vals, "id")
	if subID == "" {
		t.Fatal("expected non-empty CloudKit subscription ID")
	}

	// Read via S2S key.
	state, readVals, removed := h.readResource(t, "apple_cloudkit_subscription", state)
	if removed {
		t.Fatal("cloudkit subscription unexpectedly removed on Read")
	}
	if got := asString(t, readVals, "record_type"); got != "Task" {
		t.Errorf("record_type = %q, want Task", got)
	}
	if got := asStringSet(t, readVals, "fires_on"); !slices.Equal(got, []string{"create", "update"}) {
		t.Errorf("fires_on = %v, want [create update]", got)
	}
	if got := asString(t, readVals, "alert_body"); got != "Task updated" {
		t.Errorf("alert_body = %q, want Task updated", got)
	}
	if !asBool(t, readVals, "badge") || !asBool(t, readVals, "content_available") || asBool(t, readVals, "fires_once") {
		t.Error("unexpected notification flags on Read")
	}

	// Delete removes subscription; subsequent Read sees exit code 4 -> ErrNotFound and removes from state.
	h.deleteResource(t, "apple_cloudkit_subscription", state)
	if mock.LoadState(t).CloudKitSubscriptions["iCloud.com.example.facet/production"][subID] != nil {
		t.Errorf("cloudkit subscription %q still present after delete", subID)
	}
	_, _, removed = h.readResource(t, "apple_cloudkit_subscription", state)
	if !removed {
		t.Error("expected Read after CloudKit subscription delete to remove resource from state")
	}
}

func TestPortalBundleIDCapabilityUpgradeLifecycle(t *testing.T) {
	t.Parallel()

	mock := newMockASC(t, mockASCState{
		WebAuthAuthenticated: true,
		PortalBundleIDs: map[string]*mockPortalBundleID{
			"pbid-parent": {
				ID:         "pbid-parent",
				Identifier: "com.example.facet",
				Name:       "Facet",
			},
			"pbid-clip": {
				ID:         "pbid-clip",
				Identifier: "com.example.facet.clip",
				Name:       "Facet Clip",
			},
		},
	})
	h := newProtoHarness(t)
	configureWebSession(t, h, mock.BinaryPath(), "")

	// 1. settings_json create, read, update, import, delete.
	settingsV1 := `[{"key":"APPLE_ID_AUTH_APP_CONSENT","options":[{"enabled":true,"key":"PRIMARY_APP_CONSENT"}]}]`
	settingsV2 := `[{"key":"APPLE_ID_AUTH_APP_CONSENT","options":[{"enabled":true,"key":"GROUPED_APP_CONSENT"}]}]`

	state, vals := h.createResource(t, "apple_portal_bundle_id_capability", map[string]tftypes.Value{
		"bundle_identifier": strVal("com.example.facet"),
		"capability_id":     strVal("APPLE_ID_AUTH"),
		"settings_json":     strVal(settingsV1),
	})
	if got := asString(t, vals, "settings_json"); got != settingsV1 {
		t.Errorf("settings_json after create = %q, want %q", got, settingsV1)
	}

	state, vals = h.updateResource(t, "apple_portal_bundle_id_capability", state, map[string]tftypes.Value{
		"bundle_identifier": strVal("com.example.facet"),
		"capability_id":     strVal("APPLE_ID_AUTH"),
		"settings_json":     strVal(settingsV2),
	})
	if got := asString(t, vals, "settings_json"); got != settingsV2 {
		t.Errorf("settings_json after update = %q, want %q", got, settingsV2)
	}

	_, impVals := h.importResource(t, "apple_portal_bundle_id_capability", "com.example.facet/APPLE_ID_AUTH")
	if got := asString(t, impVals, "settings_json"); got != settingsV2 {
		t.Errorf("imported settings_json = %q, want %q", got, settingsV2)
	}
	h.deleteResource(t, "apple_portal_bundle_id_capability", state)

	// 2. App Clip sync-app-clip with parent_bundle_id + settings_json.
	clipSettings := `[{"key":"ON_DEMAND_INSTALL_CAPABLE","options":[]}]`
	clipState, clipVals := h.createResource(t, "apple_portal_bundle_id_capability", map[string]tftypes.Value{
		"bundle_identifier": strVal("com.example.facet.clip"),
		"capability_id":     strVal("ON_DEMAND_INSTALL_CAPABLE"),
		"parent_bundle_id":  strVal("pbid-parent"),
		"settings_json":     strVal(clipSettings),
	})
	if got := asString(t, clipVals, "parent_bundle_id"); got != "pbid-parent" {
		t.Errorf("parent_bundle_id = %q, want pbid-parent", got)
	}
	mockClipCap := mock.LoadState(t).PortalCapabilities["pbid-clip"]["ON_DEMAND_INSTALL_CAPABLE"]
	if mockClipCap == nil || !mockClipCap.SyncedViaAppClip || mockClipCap.ParentBundleID != "pbid-parent" {
		t.Fatalf("expected App Clip capability to sync via sync-app-clip with parent_bundle_id, got %+v", mockClipCap)
	}

	clipState, clipReadVals, removed := h.readResource(t, "apple_portal_bundle_id_capability", clipState)
	if removed {
		t.Fatal("App Clip capability unexpectedly removed on Read")
	}
	if got := asString(t, clipReadVals, "parent_bundle_id"); got != "pbid-parent" {
		t.Errorf("parent_bundle_id after Read = %q, want pbid-parent", got)
	}
	if got := asString(t, clipReadVals, "settings_json"); got != clipSettings {
		t.Errorf("settings_json after Read = %q, want %q", got, clipSettings)
	}
	h.deleteResource(t, "apple_portal_bundle_id_capability", clipState)
	if mock.LoadState(t).PortalCapabilities["pbid-clip"]["ON_DEMAND_INSTALL_CAPABLE"] != nil {
		t.Error("App Clip capability still enabled after delete")
	}

	// 3. Conflicting parent_bundle_id + associations_json returns error diagnostic.
	_, _, conflictDiags := tryCreateResource(t, h, "apple_portal_bundle_id_capability", map[string]tftypes.Value{
		"bundle_identifier": strVal("com.example.facet.clip"),
		"capability_id":     strVal("APPLE_PAY"),
		"parent_bundle_id":  strVal("pbid-parent"),
		"associations_json": strVal(`{"merchantIds":["merchant.com.example.a"]}`),
	}, nil)
	if !hasDiagContaining(conflictDiags, tfprotov6.DiagnosticSeverityError, "Conflicting capability attributes") {
		t.Errorf("expected conflict diagnostic for parent_bundle_id + associations_json, got %+v", conflictDiags)
	}
}

func TestXcodeCloudWorkflowEnvVarLifecycle(t *testing.T) {
	t.Parallel()

	mock := newMockASC(t, mockASCState{WebAuthAuthenticated: true})
	h := newProtoHarness(t)
	configureWebSession(t, h, mock.BinaryPath(), "")

	// Create secret workflow-scoped env var passed over --value-stdin.
	state, vals := h.createResource(t, "apple_xcode_cloud_env_var", map[string]tftypes.Value{
		"product_id":  strVal("prod-1"),
		"workflow_id": strVal("wf-9"),
		"name":        strVal("API_SECRET"),
		"value":       strVal("wf-secret-via-stdin"),
		"is_secret":   boolVal(true),
	})
	if got := asString(t, vals, "id"); got != "prod-1/wf-9/API_SECRET" {
		t.Errorf("id = %q, want prod-1/wf-9/API_SECRET", got)
	}
	if got := asString(t, vals, "value"); got != "wf-secret-via-stdin" {
		t.Errorf("value after create = %q, want wf-secret-via-stdin", got)
	}
	mockEntry := mock.LoadState(t).WorkflowCIEnvVars["prod-1/wf-9"]["API_SECRET"]
	if mockEntry == nil || mockEntry.Value != "wf-secret-via-stdin" || !mockEntry.IsSecret {
		t.Fatalf("unexpected mock workflow env var state: %+v", mockEntry)
	}

	// Read preserves secret value even though Apple returns (redacted).
	state, readVals, removed := h.readResource(t, "apple_xcode_cloud_env_var", state)
	if removed {
		t.Fatal("workflow env var unexpectedly removed on Read")
	}
	if got := asString(t, readVals, "value"); got != "wf-secret-via-stdin" {
		t.Errorf("secret value after Read = %q, want wf-secret-via-stdin", got)
	}

	// Update to non-secret value over stdin.
	state, vals = h.updateResource(t, "apple_xcode_cloud_env_var", state, map[string]tftypes.Value{
		"product_id":  strVal("prod-1"),
		"workflow_id": strVal("wf-9"),
		"name":        strVal("API_SECRET"),
		"value":       strVal("wf-plain-via-stdin"),
		"is_secret":   boolVal(false),
	})
	if got := asString(t, vals, "value"); got != "wf-plain-via-stdin" {
		t.Errorf("updated value = %q, want wf-plain-via-stdin", got)
	}

	// Import by <product_id>/<workflow_id>/<name>.
	_, impVals := h.importResource(t, "apple_xcode_cloud_env_var", "prod-1/wf-9/API_SECRET")
	if got := asString(t, impVals, "workflow_id"); got != "wf-9" {
		t.Errorf("imported workflow_id = %q, want wf-9", got)
	}
	if got := asString(t, impVals, "value"); got != "wf-plain-via-stdin" {
		t.Errorf("imported value = %q, want wf-plain-via-stdin", got)
	}

	// Delete removes workflow env var.
	h.deleteResource(t, "apple_xcode_cloud_env_var", state)
	if mock.LoadState(t).WorkflowCIEnvVars["prod-1/wf-9"]["API_SECRET"] != nil {
		t.Error("workflow env var still present after delete")
	}
	_, _, removed = h.readResource(t, "apple_xcode_cloud_env_var", state)
	if !removed {
		t.Error("expected Read after workflow env var delete to remove resource from state")
	}

	// Conflicting workflow_id + workflow_ids is rejected.
	_, _, conflictDiags := tryCreateResource(t, h, "apple_xcode_cloud_env_var", map[string]tftypes.Value{
		"product_id":   strVal("prod-1"),
		"workflow_id":  strVal("wf-9"),
		"workflow_ids": strSetVal("wf-1"),
		"name":         strVal("CONFLICT_VAR"),
		"value":        strVal("x"),
	}, nil)
	if !hasDiagContaining(conflictDiags, tfprotov6.DiagnosticSeverityError, "Conflicting") {
		t.Errorf("expected mutually-exclusive diagnostic for workflow_id + workflow_ids, got %+v", conflictDiags)
	}
}

func TestPortalCompleteResourcesRejectAPIKeyAuthMode(t *testing.T) {
	t.Parallel()

	mock := newMockASC(t, mockASCState{})
	h := newProtoHarness(t)
	h.configureAPIKey(t, mock.BinaryPath())

	cases := []struct {
		typeName string
		attrs    map[string]tftypes.Value
	}{
		{
			typeName: "apple_app",
			attrs: map[string]tftypes.Value{
				"name":      strVal("Reject App"),
				"bundle_id": strVal("com.example.reject"),
				"sku":       strVal("REJECT-1"),
			},
		},
		{
			typeName: "apple_app_privacy",
			attrs: map[string]tftypes.Value{
				"app_id":           strVal("app-1"),
				"declaration_json": strVal(`{"schemaVersion":1,"dataUsages":[]}`),
			},
		},
		{
			typeName: "apple_app_sandbox_entitlements",
			attrs: map[string]tftypes.Value{
				"version_id":   strVal("ver-1"),
				"entitlements": strMapVal(map[string]string{"com.apple.security.print": "Print"}),
			},
		},
		{
			typeName: "apple_push_key",
			attrs: map[string]tftypes.Value{
				"name": strVal("Reject Push Key"),
			},
		},
		{
			typeName: "apple_sign_in_key",
			attrs: map[string]tftypes.Value{
				"name":      strVal("Reject SIWA Key"),
				"bundle_id": strVal("PBID1"),
			},
		},
		{
			typeName: "apple_service_id",
			attrs: map[string]tftypes.Value{
				"identifier": strVal("com.example.reject.svc"),
				"name":       strVal("Reject Service"),
			},
		},
		{
			typeName: "apple_website_push_id",
			attrs: map[string]tftypes.Value{
				"identifier": strVal("web.com.example.reject"),
				"name":       strVal("Reject Web Push"),
			},
		},
		{
			typeName: "apple_api_key",
			attrs: map[string]tftypes.Value{
				"name": strVal("Reject API Key"),
			},
		},
		{
			typeName: "apple_sandbox_tester",
			attrs: map[string]tftypes.Value{
				"first_name": strVal("Test"),
				"last_name":  strVal("User"),
				"email":      strVal("reject@example.com"),
				"password":   strVal("Sup3rS3cret!"),
				"territory":  strVal("USA"),
			},
		},
		{
			typeName: "apple_cloudkit_key",
			attrs: map[string]tftypes.Value{
				"container_identifier": strVal("iCloud.com.example.reject"),
				"environment":          strVal("development"),
				"name":                 strVal("Reject CK Key"),
			},
		},
		{
			typeName: "apple_cloudkit_token",
			attrs: map[string]tftypes.Value{
				"container_identifier": strVal("iCloud.com.example.reject"),
				"environment":          strVal("development"),
				"name":                 strVal("Reject CK Token"),
			},
		},
	}

	for _, tc := range cases {
		t.Run(tc.typeName, func(t *testing.T) {
			t.Parallel()
			_, _, diags := tryCreateResource(t, h, tc.typeName, tc.attrs, nil)
			if !hasDiagContaining(diags, tfprotov6.DiagnosticSeverityError, "web_session") {
				t.Errorf("%s under auth_mode=api_key: expected error mentioning web_session, got %+v", tc.typeName, diags)
			}
		})
	}
}
