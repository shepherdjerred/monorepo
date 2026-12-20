package provider_test

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"sort"
	"strings"
	"sync"
	"testing"

	"github.com/hashicorp/terraform-plugin-go/tfprotov6"
	"github.com/hashicorp/terraform-plugin-go/tftypes"

	"github.com/shepherdjerred/monorepo/packages/terraform-provider-apple/internal/xcwebhook"
)

func configureWebSession(t *testing.T, h *protoHarness, ascBinary, xcAPIBaseURL string) {
	t.Helper()
	attrs := map[string]tftypes.Value{
		"auth_mode":                 strVal("web_session"),
		"team_id":                   strVal("TEAM123456"),
		"apple_id":                  strVal("dev@example.com"),
		"asc_binary":                strVal(ascBinary),
		"cloudkit_management_token": strVal("ck-mgmt-token-test"),
	}
	if xcAPIBaseURL != "" {
		attrs["xcode_cloud_api_base_url"] = strVal(xcAPIBaseURL)
	}
	diags := h.configure(t, attrs)
	assertNoErrorDiags(t, "ConfigureProvider(web_session)", diags)
}

func strSetVal(items ...string) tftypes.Value {
	elems := make([]tftypes.Value, 0, len(items))
	for _, s := range items {
		elems = append(elems, strVal(s))
	}
	return tftypes.NewValue(tftypes.Set{ElementType: tftypes.String}, elems)
}

func asStringSet(t *testing.T, vals map[string]tftypes.Value, key string) []string {
	t.Helper()
	v, ok := vals[key]
	if !ok {
		t.Fatalf("attribute %q not found in state", key)
	}
	if v.IsNull() {
		return nil
	}
	var raw []tftypes.Value
	if err := v.As(&raw); err != nil {
		t.Fatalf("attribute %q as set: %v", key, err)
	}
	out := make([]string, 0, len(raw))
	for _, elem := range raw {
		var s string
		if err := elem.As(&s); err != nil {
			t.Fatalf("attribute %q set element as string: %v", key, err)
		}
		out = append(out, s)
	}
	sort.Strings(out)
	return out
}

func versionAliasObjType() tftypes.Object {
	return tftypes.Object{
		AttributeTypes: map[string]tftypes.Type{
			"id":    tftypes.String,
			"type":  tftypes.String,
			"name":  tftypes.String,
			"build": tftypes.String,
		},
	}
}

type versionAliasSpec struct {
	aliasType string
	name      string
	build     string
}

func versionAliasesConfigVal(items ...versionAliasSpec) tftypes.Value {
	objType := versionAliasObjType()
	elems := make([]tftypes.Value, 0, len(items))
	for _, it := range items {
		elems = append(elems, tftypes.NewValue(objType, map[string]tftypes.Value{
			"id":    tftypes.NewValue(tftypes.String, nil),
			"type":  strVal(it.aliasType),
			"name":  strVal(it.name),
			"build": strVal(it.build),
		}))
	}
	return tftypes.NewValue(tftypes.List{ElementType: objType}, elems)
}

func versionAliasesProposedVal(items ...versionAliasSpec) tftypes.Value {
	objType := versionAliasObjType()
	elems := make([]tftypes.Value, 0, len(items))
	for _, it := range items {
		elems = append(elems, tftypes.NewValue(objType, map[string]tftypes.Value{
			"id":    tftypes.NewValue(tftypes.String, tftypes.UnknownValue),
			"type":  strVal(it.aliasType),
			"name":  strVal(it.name),
			"build": strVal(it.build),
		}))
	}
	return tftypes.NewValue(tftypes.List{ElementType: objType}, elems)
}

func tryCreateResource(
	t *testing.T,
	h *protoHarness,
	typeName string,
	cfgAttrs map[string]tftypes.Value,
	proposedOverrides map[string]tftypes.Value,
) (*tfprotov6.DynamicValue, map[string]tftypes.Value, []*tfprotov6.Diagnostic) {
	t.Helper()
	meta := h.resourceSchemas[typeName]
	cfg := buildDynamicObject(t, meta.objType, cfgAttrs)
	prior := buildNullDynamicObject(t, meta.objType)

	propAttrs := make(map[string]tftypes.Value, len(cfgAttrs)+len(proposedOverrides))
	for k, v := range cfgAttrs {
		propAttrs[k] = v
	}
	for k, v := range proposedOverrides {
		propAttrs[k] = v
	}
	proposed := buildProposedObject(t, meta, propAttrs)

	planResp, err := h.server.PlanResourceChange(context.Background(), &tfprotov6.PlanResourceChangeRequest{
		TypeName:         typeName,
		PriorState:       prior,
		ProposedNewState: proposed,
		Config:           cfg,
	})
	if err != nil {
		t.Fatalf("PlanResourceChange(create %s): %v", typeName, err)
	}
	for _, d := range planResp.Diagnostics {
		if d.Severity == tfprotov6.DiagnosticSeverityError {
			return nil, nil, planResp.Diagnostics
		}
	}

	applyResp, err := h.server.ApplyResourceChange(context.Background(), &tfprotov6.ApplyResourceChangeRequest{
		TypeName:     typeName,
		PriorState:   prior,
		PlannedState: planResp.PlannedState,
		Config:       cfg,
	})
	if err != nil {
		t.Fatalf("ApplyResourceChange(create %s): %v", typeName, err)
	}
	for _, d := range applyResp.Diagnostics {
		if d.Severity == tfprotov6.DiagnosticSeverityError {
			return nil, nil, applyResp.Diagnostics
		}
	}
	vals, _ := decodeObjectValues(t, meta.objType, applyResp.NewState)
	return applyResp.NewState, vals, applyResp.Diagnostics
}

func updateResourceWithProposed(
	t *testing.T,
	h *protoHarness,
	typeName string,
	priorState *tfprotov6.DynamicValue,
	cfgAttrs map[string]tftypes.Value,
	proposedOverrides map[string]tftypes.Value,
) (*tfprotov6.DynamicValue, map[string]tftypes.Value, []*tfprotov6.Diagnostic) {
	t.Helper()
	meta := h.resourceSchemas[typeName]
	cfg := buildDynamicObject(t, meta.objType, cfgAttrs)

	propAttrs := make(map[string]tftypes.Value, len(cfgAttrs)+len(proposedOverrides))
	for k, v := range cfgAttrs {
		propAttrs[k] = v
	}
	for k, v := range proposedOverrides {
		propAttrs[k] = v
	}
	proposed := buildProposedObject(t, meta, propAttrs)

	planResp, err := h.server.PlanResourceChange(context.Background(), &tfprotov6.PlanResourceChangeRequest{
		TypeName:         typeName,
		PriorState:       priorState,
		ProposedNewState: proposed,
		Config:           cfg,
	})
	if err != nil {
		t.Fatalf("PlanResourceChange(update %s): %v", typeName, err)
	}
	assertNoErrorDiags(t, "PlanResourceChange(update "+typeName+")", planResp.Diagnostics)

	applyResp, err := h.server.ApplyResourceChange(context.Background(), &tfprotov6.ApplyResourceChangeRequest{
		TypeName:     typeName,
		PriorState:   priorState,
		PlannedState: planResp.PlannedState,
		Config:       cfg,
	})
	if err != nil {
		t.Fatalf("ApplyResourceChange(update %s): %v", typeName, err)
	}
	assertNoErrorDiags(t, "ApplyResourceChange(update "+typeName+")", applyResp.Diagnostics)
	vals, isNull := decodeObjectValues(t, meta.objType, applyResp.NewState)
	if isNull {
		t.Fatalf("ApplyResourceChange(update %s) returned null state", typeName)
	}
	return applyResp.NewState, vals, applyResp.Diagnostics
}

func TestAppGroupResourceLifecycle(t *testing.T) {
	t.Parallel()

	mock := newMockASC(t, mockASCState{WebAuthAuthenticated: true})
	h := newProtoHarness(t)
	configureWebSession(t, h, mock.BinaryPath(), "")

	state, vals := h.createResource(t, "apple_app_group", map[string]tftypes.Value{
		"identifier": strVal("group.com.example.shared"),
		"name":       strVal("Shared Group"),
	})
	groupID := asString(t, vals, "id")
	if groupID == "" {
		t.Fatal("expected non-empty app group ID")
	}

	// Read.
	state, readVals, removed := h.readResource(t, "apple_app_group", state)
	if removed {
		t.Fatal("app group unexpectedly removed on Read")
	}
	if got := asString(t, readVals, "name"); got != "Shared Group" {
		t.Errorf("name = %q, want Shared Group", got)
	}

	// Import by group identifier.
	_, impVals := h.importResource(t, "apple_app_group", "group.com.example.shared")
	if got := asString(t, impVals, "id"); got != groupID {
		t.Errorf("imported id = %q, want %q", got, groupID)
	}

	// Delete.
	h.deleteResource(t, "apple_app_group", state)
	if _, exists := mock.LoadState(t).AppGroups[groupID]; exists {
		t.Errorf("app group %q still present after delete", groupID)
	}

	// Read after deletion removes from state.
	_, _, removed = h.readResource(t, "apple_app_group", state)
	if !removed {
		t.Error("expected Read on deleted app group to remove resource from state")
	}
}

func TestBundleIDAppGroupsResourceLifecycle(t *testing.T) {
	t.Parallel()

	mock := newMockASC(t, mockASCState{
		WebAuthAuthenticated: true,
		PortalBundleIDs: map[string]*mockPortalBundleID{
			"pbid-1": {
				ID:         "pbid-1",
				Identifier: "com.example.facet",
				Name:       "Facet",
			},
		},
		AppGroups: map[string]*mockAppGroup{
			"ag-1": {ID: "ag-1", Identifier: "group.com.example.a", Name: "Group A"},
			"ag-2": {ID: "ag-2", Identifier: "group.com.example.b", Name: "Group B"},
		},
	})
	h := newProtoHarness(t)
	configureWebSession(t, h, mock.BinaryPath(), "")

	state, vals, createDiags := tryCreateResource(t, h, "apple_bundle_id_app_groups", map[string]tftypes.Value{
		"bundle_identifier":     strVal("com.example.facet"),
		"app_group_identifiers": strSetVal("group.com.example.a"),
	}, nil)
	assertNoErrorDiags(t, "create apple_bundle_id_app_groups", createDiags)
	if !hasDiagContaining(createDiags, tfprotov6.DiagnosticSeverityWarning, "Provisioning profiles invalidated") {
		t.Errorf("expected provisioning profile invalidation warning, got %+v", createDiags)
	}
	if got := asString(t, vals, "bundle_resource_id"); got != "pbid-1" {
		t.Errorf("bundle_resource_id = %q, want pbid-1", got)
	}
	if got := asStringSet(t, vals, "app_group_identifiers"); !slices.Equal(got, []string{"group.com.example.a"}) {
		t.Errorf("app_group_identifiers = %v, want [group.com.example.a]", got)
	}

	// Update to bind both groups.
	state, vals = h.updateResource(t, "apple_bundle_id_app_groups", state, map[string]tftypes.Value{
		"bundle_identifier":     strVal("com.example.facet"),
		"app_group_identifiers": strSetVal("group.com.example.a", "group.com.example.b"),
	})
	if got := asStringSet(t, vals, "app_group_identifiers"); !slices.Equal(got, []string{"group.com.example.a", "group.com.example.b"}) {
		t.Errorf("updated app_group_identifiers = %v, want both groups", got)
	}

	// Import by bundle identifier.
	_, impVals := h.importResource(t, "apple_bundle_id_app_groups", "com.example.facet")
	if got := asStringSet(t, impVals, "app_group_identifiers"); !slices.Equal(got, []string{"group.com.example.a", "group.com.example.b"}) {
		t.Errorf("imported app_group_identifiers = %v, want both groups", got)
	}

	// Delete clears bindings.
	h.deleteResource(t, "apple_bundle_id_app_groups", state)
	if got := mock.LoadState(t).PortalBundleIDs["pbid-1"].AppGroupIDs; len(got) != 0 {
		t.Errorf("expected cleared app groups on delete, got %v", got)
	}
}

func TestICloudContainerResourceLifecycle(t *testing.T) {
	t.Parallel()

	mock := newMockASC(t, mockASCState{WebAuthAuthenticated: true})
	h := newProtoHarness(t)
	configureWebSession(t, h, mock.BinaryPath(), "")

	state, vals := h.createResource(t, "apple_icloud_container", map[string]tftypes.Value{
		"identifier": strVal("iCloud.com.example.facet"),
		"name":       strVal("Facet CloudKit"),
	})
	containerID := asString(t, vals, "id")
	if containerID == "" {
		t.Fatal("expected non-empty iCloud container ID")
	}

	// Import by container identifier.
	_, impVals := h.importResource(t, "apple_icloud_container", "iCloud.com.example.facet")
	if got := asString(t, impVals, "id"); got != containerID {
		t.Errorf("imported id = %q, want %q", got, containerID)
	}

	// Forget-on-delete: emits warning and preserves container in Apple portal.
	deleteDiags := h.deleteResource(t, "apple_icloud_container", state)
	if !hasDiagContaining(deleteDiags, tfprotov6.DiagnosticSeverityWarning, "forbids deleting iCloud containers") {
		t.Errorf("expected forget-on-delete warning for iCloud container, got %+v", deleteDiags)
	}
	if _, exists := mock.LoadState(t).ICloudContainers[containerID]; !exists {
		t.Error("iCloud container was unexpectedly deleted from mock portal")
	}
}

func TestBundleIDICloudContainersResourceLifecycle(t *testing.T) {
	t.Parallel()

	mock := newMockASC(t, mockASCState{
		WebAuthAuthenticated: true,
		PortalBundleIDs: map[string]*mockPortalBundleID{
			"pbid-2": {
				ID:         "pbid-2",
				Identifier: "com.example.notes",
				Name:       "Notes",
			},
		},
		ICloudContainers: map[string]*mockICloudContainer{
			"ic-1": {ID: "ic-1", Identifier: "iCloud.com.example.notes", Name: "Notes Primary"},
			"ic-2": {ID: "ic-2", Identifier: "iCloud.com.example.shared", Name: "Notes Shared"},
		},
	})
	h := newProtoHarness(t)
	configureWebSession(t, h, mock.BinaryPath(), "")

	state, vals, createDiags := tryCreateResource(t, h, "apple_bundle_id_icloud_containers", map[string]tftypes.Value{
		"bundle_identifier":     strVal("com.example.notes"),
		"container_identifiers": strSetVal("iCloud.com.example.notes"),
	}, nil)
	assertNoErrorDiags(t, "create apple_bundle_id_icloud_containers", createDiags)
	if !hasDiagContaining(createDiags, tfprotov6.DiagnosticSeverityWarning, "Provisioning profiles invalidated") {
		t.Errorf("expected provisioning profile invalidation warning, got %+v", createDiags)
	}
	if got := asString(t, vals, "bundle_resource_id"); got != "pbid-2" {
		t.Errorf("bundle_resource_id = %q, want pbid-2", got)
	}

	// Update to bind both containers.
	state, vals = h.updateResource(t, "apple_bundle_id_icloud_containers", state, map[string]tftypes.Value{
		"bundle_identifier":     strVal("com.example.notes"),
		"container_identifiers": strSetVal("iCloud.com.example.notes", "iCloud.com.example.shared"),
	})
	want := []string{"iCloud.com.example.notes", "iCloud.com.example.shared"}
	if got := asStringSet(t, vals, "container_identifiers"); !slices.Equal(got, want) {
		t.Errorf("updated container_identifiers = %v, want %v", got, want)
	}

	// Import by bundle identifier.
	_, impVals := h.importResource(t, "apple_bundle_id_icloud_containers", "com.example.notes")
	if got := asStringSet(t, impVals, "container_identifiers"); !slices.Equal(got, want) {
		t.Errorf("imported container_identifiers = %v, want %v", got, want)
	}

	// Delete clears container associations.
	h.deleteResource(t, "apple_bundle_id_icloud_containers", state)
	if got := mock.LoadState(t).PortalBundleIDs["pbid-2"].CloudContainers; len(got) != 0 {
		t.Errorf("expected cleared cloud containers on delete, got %v", got)
	}
}

func TestPortalBundleIDCapabilityResourceLifecycle(t *testing.T) {
	t.Parallel()

	mock := newMockASC(t, mockASCState{
		WebAuthAuthenticated: true,
		PortalBundleIDs: map[string]*mockPortalBundleID{
			"pbid-3": {
				ID:         "pbid-3",
				Identifier: "com.example.wallet",
				Name:       "Wallet",
			},
		},
	})
	h := newProtoHarness(t)
	configureWebSession(t, h, mock.BinaryPath(), "")

	initialAssoc := `{"merchantIds":["merchant.com.example.a"]}`
	updatedAssoc := `{"merchantIds":["merchant.com.example.a","merchant.com.example.b"]}`

	state, vals := h.createResource(t, "apple_portal_bundle_id_capability", map[string]tftypes.Value{
		"bundle_identifier": strVal("com.example.wallet"),
		"capability_id":     strVal("APPLE_PAY"),
		"associations_json": strVal(initialAssoc),
	})
	if got := asString(t, vals, "id"); got != "com.example.wallet/APPLE_PAY" {
		t.Errorf("id = %q, want com.example.wallet/APPLE_PAY", got)
	}

	// Update associations_json.
	state, vals = h.updateResource(t, "apple_portal_bundle_id_capability", state, map[string]tftypes.Value{
		"bundle_identifier": strVal("com.example.wallet"),
		"capability_id":     strVal("APPLE_PAY"),
		"associations_json": strVal(updatedAssoc),
	})
	if got := asString(t, vals, "associations_json"); got != updatedAssoc {
		t.Errorf("updated associations_json = %q, want %q", got, updatedAssoc)
	}

	// Import by <bundle_identifier>/<capability_id>.
	_, impVals := h.importResource(t, "apple_portal_bundle_id_capability", "com.example.wallet/APPLE_PAY")
	if got := asString(t, impVals, "associations_json"); got != updatedAssoc {
		t.Errorf("imported associations_json = %q, want %q", got, updatedAssoc)
	}

	// Delete disables capability.
	h.deleteResource(t, "apple_portal_bundle_id_capability", state)
	if mock.LoadState(t).PortalCapabilities["pbid-3"]["APPLE_PAY"] != nil {
		t.Error("portal capability APPLE_PAY still enabled after delete")
	}
}

func TestCloudKitSchemaResourceLifecycle(t *testing.T) {
	t.Parallel()

	mock := newMockASC(t, mockASCState{
		WebAuthAuthenticated: true,
		CloudKitSchemas: map[string]*mockCloudKitSchema{
			"iCloud.com.example.facet": {
				Development: "DEFINE SCHEMA\nRECORD TYPE Task (title STRING);",
			},
		},
	})
	h := newProtoHarness(t)
	configureWebSession(t, h, mock.BinaryPath(), "")

	schemaV1 := "DEFINE SCHEMA\nRECORD TYPE Task (title STRING, done INT64);"
	schemaV2 := "DEFINE SCHEMA\nRECORD TYPE Task (title STRING, done INT64, notes STRING);"

	// Create without deploying to production.
	state, vals := h.createResource(t, "apple_cloudkit_schema", map[string]tftypes.Value{
		"container_identifier": strVal("iCloud.com.example.facet"),
		"schema_ckdb":          strVal(schemaV1),
		"allow_deletions":      boolVal(false),
		"deploy_to_production": boolVal(false),
		"fail_on_breaking":     boolVal(true),
	})
	if got := asString(t, vals, "id"); got != "iCloud.com.example.facet" {
		t.Errorf("id = %q, want iCloud.com.example.facet", got)
	}
	if got := asString(t, vals, "schema_sha256"); got == "" {
		t.Error("expected non-empty schema_sha256")
	}
	if mock.LoadState(t).CloudKitSchemas["iCloud.com.example.facet"].DeployCount != 0 {
		t.Error("expected deploy_to_production=false to skip deploy")
	}

	// Update with allow_deletions=true and deploy_to_production=true.
	state, vals = h.updateResource(t, "apple_cloudkit_schema", state, map[string]tftypes.Value{
		"container_identifier": strVal("iCloud.com.example.facet"),
		"schema_ckdb":          strVal(schemaV2),
		"allow_deletions":      boolVal(true),
		"deploy_to_production": boolVal(true),
		"fail_on_breaking":     boolVal(true),
	})
	if got := asString(t, vals, "development_schema_uuid"); got == "" {
		t.Error("expected non-empty development_schema_uuid after production deploy")
	}
	if got := asString(t, vals, "production_schema_uuid"); got == "" {
		t.Error("expected non-empty production_schema_uuid after production deploy")
	}
	scAfter := mock.LoadState(t).CloudKitSchemas["iCloud.com.example.facet"]
	if scAfter.DeployCount != 1 || !scAfter.LastImportAllowDeletions || !scAfter.LastDeployFailOnBreaking {
		t.Errorf("unexpected mock CloudKit state after deploy: %+v", scAfter)
	}

	// Import by container identifier.
	_, impVals := h.importResource(t, "apple_cloudkit_schema", "iCloud.com.example.facet")
	if got := asString(t, impVals, "schema_ckdb"); got != schemaV2 {
		t.Errorf("imported schema_ckdb = %q, want %q", got, schemaV2)
	}

	// Forget-on-delete warns and leaves schema intact.
	deleteDiags := h.deleteResource(t, "apple_cloudkit_schema", state)
	if !hasDiagContaining(deleteDiags, tfprotov6.DiagnosticSeverityWarning, "never wiped on Terraform destroy") {
		t.Errorf("expected forget-on-delete warning for CloudKit schema, got %+v", deleteDiags)
	}
	if mock.LoadState(t).CloudKitSchemas["iCloud.com.example.facet"].Production != schemaV2 {
		t.Error("CloudKit production schema was unexpectedly modified on destroy")
	}
}

func TestXcodeCloudEnvVarResourceLifecycle(t *testing.T) {
	t.Parallel()

	mock := newMockASC(t, mockASCState{WebAuthAuthenticated: true})
	h := newProtoHarness(t)
	configureWebSession(t, h, mock.BinaryPath(), "")

	// Create secret env var scoped to two workflows.
	state, vals := h.createResource(t, "apple_xcode_cloud_env_var", map[string]tftypes.Value{
		"product_id":   strVal("prod-1"),
		"name":         strVal("SENTRY_AUTH_TOKEN"),
		"value":        strVal("super-secret-value-1"),
		"is_secret":    boolVal(true),
		"is_locked":    boolVal(true),
		"workflow_ids": strSetVal("wf-1", "wf-2"),
	})
	if got := asString(t, vals, "id"); got != "prod-1/SENTRY_AUTH_TOKEN" {
		t.Errorf("id = %q, want prod-1/SENTRY_AUTH_TOKEN", got)
	}
	if got := asString(t, vals, "value"); got != "super-secret-value-1" {
		t.Errorf("value after create = %q, want super-secret-value-1", got)
	}

	// Read must preserve secret value from state even though Apple returns empty string.
	state, readVals, removed := h.readResource(t, "apple_xcode_cloud_env_var", state)
	if removed {
		t.Fatal("env var unexpectedly removed on Read")
	}
	if got := asString(t, readVals, "value"); got != "super-secret-value-1" {
		t.Errorf("secret value after Read = %q, want super-secret-value-1", got)
	}
	if !asBool(t, readVals, "is_secret") || !asBool(t, readVals, "is_locked") {
		t.Error("expected is_secret=true and is_locked=true after Read")
	}
	if got := asStringSet(t, readVals, "workflow_ids"); !slices.Equal(got, []string{"wf-1", "wf-2"}) {
		t.Errorf("workflow_ids = %v, want [wf-1 wf-2]", got)
	}

	// Update to non-secret value and single workflow.
	state, vals = h.updateResource(t, "apple_xcode_cloud_env_var", state, map[string]tftypes.Value{
		"product_id":   strVal("prod-1"),
		"name":         strVal("SENTRY_AUTH_TOKEN"),
		"value":        strVal("plain-value-2"),
		"is_secret":    boolVal(false),
		"is_locked":    boolVal(false),
		"workflow_ids": strSetVal("wf-1"),
	})
	if got := asString(t, vals, "value"); got != "plain-value-2" {
		t.Errorf("updated value = %q, want plain-value-2", got)
	}

	// Import by <product_id>/<name>.
	_, impVals := h.importResource(t, "apple_xcode_cloud_env_var", "prod-1/SENTRY_AUTH_TOKEN")
	if got := asString(t, impVals, "value"); got != "plain-value-2" {
		t.Errorf("imported value = %q, want plain-value-2", got)
	}

	// Delete.
	h.deleteResource(t, "apple_xcode_cloud_env_var", state)
	if mock.LoadState(t).SharedCIEnvVars["prod-1"]["SENTRY_AUTH_TOKEN"] != nil {
		t.Error("shared env var still present in mock state after delete")
	}

	// Read after deletion removes from state.
	_, _, removed = h.readResource(t, "apple_xcode_cloud_env_var", state)
	if !removed {
		t.Error("expected Read after deletion to remove env var from state")
	}
}

func TestXcodeCloudWorkflowExtraResourceLifecycle(t *testing.T) {
	t.Parallel()

	mock := newMockASC(t, mockASCState{
		WebAuthAuthenticated: true,
		PortalCIWorkflows: map[string]json.RawMessage{
			"prod-1/wf-1": json.RawMessage(`{"id":"wf-1","name":"Release","postActions":[]}`),
		},
	})
	h := newProtoHarness(t)
	configureWebSession(t, h, mock.BinaryPath(), "")

	patchV1 := `{"postActions":[{"type":"testflight_internal"}]}`
	patchV2 := `{"postActions":[{"type":"testflight_external","group":"Beta"}]}`

	state, vals := h.createResource(t, "apple_xcode_cloud_workflow_extra", map[string]tftypes.Value{
		"product_id":  strVal("prod-1"),
		"workflow_id": strVal("wf-1"),
		"patch_json":  strVal(patchV1),
	})
	if got := asString(t, vals, "id"); got != "prod-1/wf-1" {
		t.Errorf("id = %q, want prod-1/wf-1", got)
	}
	if !strings.Contains(asString(t, vals, "workflow_json"), "testflight_internal") {
		t.Errorf("workflow_json missing patched postAction: %s", asString(t, vals, "workflow_json"))
	}

	// Update patch.
	state, vals = h.updateResource(t, "apple_xcode_cloud_workflow_extra", state, map[string]tftypes.Value{
		"product_id":  strVal("prod-1"),
		"workflow_id": strVal("wf-1"),
		"patch_json":  strVal(patchV2),
	})
	if !strings.Contains(asString(t, vals, "workflow_json"), "testflight_external") {
		t.Errorf("updated workflow_json missing patched postAction: %s", asString(t, vals, "workflow_json"))
	}

	// Read refreshes workflow_json while preserving patch_json.
	state, readVals, removed := h.readResource(t, "apple_xcode_cloud_workflow_extra", state)
	if removed {
		t.Fatal("workflow extra unexpectedly removed on Read")
	}
	if got := asString(t, readVals, "patch_json"); got != patchV2 {
		t.Errorf("patch_json after Read = %q, want %q", got, patchV2)
	}

	// Import by <product_id>/<workflow_id>.
	_, impVals := h.importResource(t, "apple_xcode_cloud_workflow_extra", "prod-1/wf-1")
	if !strings.Contains(asString(t, impVals, "workflow_json"), "testflight_external") {
		t.Errorf("imported workflow_json = %q, want testflight_external", asString(t, impVals, "workflow_json"))
	}

	// Delete emits warning and leaves workflow intact.
	deleteDiags := h.deleteResource(t, "apple_xcode_cloud_workflow_extra", state)
	if !hasDiagContaining(deleteDiags, tfprotov6.DiagnosticSeverityWarning, "not auto-reverted") {
		t.Errorf("expected forget-on-delete warning for workflow extra, got %+v", deleteDiags)
	}

	// Missing workflow on Read removes from state.
	st := mock.LoadState(t)
	delete(st.PortalCIWorkflows, "prod-1/wf-1")
	mock.SaveState(t, st)
	_, _, removed = h.readResource(t, "apple_xcode_cloud_workflow_extra", state)
	if !removed {
		t.Error("expected Read on missing portal workflow to remove resource from state")
	}
}

func TestXcodeCloudSettingsResourceLifecycle(t *testing.T) {
	t.Parallel()

	mock := newMockASC(t, mockASCState{
		WebAuthAuthenticated: true,
		CINextBuildNumbers: map[string]int64{
			"prod-1": 10,
		},
	})
	h := newProtoHarness(t)
	configureWebSession(t, h, mock.BinaryPath(), "")

	initialAliases := []versionAliasSpec{
		{aliasType: "xcode_version", name: "Xcode Stable", build: "16C5032a"},
		{aliasType: "macos_version", name: "macOS CI", build: "15.2"},
	}

	// Create raises build number from 10 to 42 and creates both aliases.
	state, vals, createDiags := tryCreateResource(t, h, "apple_xcode_cloud_settings", map[string]tftypes.Value{
		"product_id":            strVal("prod-1"),
		"min_next_build_number": intVal(42),
		"version_aliases":       versionAliasesConfigVal(initialAliases...),
	}, map[string]tftypes.Value{
		"version_aliases": versionAliasesProposedVal(initialAliases...),
	})
	assertNoErrorDiags(t, "create apple_xcode_cloud_settings", createDiags)
	if got := asInt64(t, vals, "current_next_build_number"); got != 42 {
		t.Errorf("current_next_build_number = %d, want 42", got)
	}
	aliases := asObjectList(t, vals, "version_aliases")
	if len(aliases) != 2 || asString(t, aliases[0], "id") == "" || asString(t, aliases[1], "id") == "" {
		t.Fatalf("expected 2 created version aliases with IDs, got %+v", aliases)
	}

	// Simulate Apple advancing the build number to 50 out-of-band.
	st := mock.LoadState(t)
	st.CINextBuildNumbers["prod-1"] = 50
	mock.SaveState(t, st)

	// Update with lower min_next_build_number (42 < 50) must NOT lower it; update alias build & remove one alias.
	updatedAliases := []versionAliasSpec{
		{aliasType: "xcode_version", name: "Xcode Stable", build: "16D5000b"},
	}
	state, vals, _ = updateResourceWithProposed(t, h, "apple_xcode_cloud_settings", state, map[string]tftypes.Value{
		"product_id":            strVal("prod-1"),
		"min_next_build_number": intVal(42),
		"version_aliases":       versionAliasesConfigVal(updatedAliases...),
	}, map[string]tftypes.Value{
		"version_aliases": versionAliasesProposedVal(updatedAliases...),
	})
	if got := asInt64(t, vals, "current_next_build_number"); got != 50 {
		t.Errorf("current_next_build_number = %d, want 50 (monotonic floor must never lower)", got)
	}
	if mock.LoadState(t).CINextBuildNumbers["prod-1"] != 50 {
		t.Errorf("mock next build number was lowered to %d", mock.LoadState(t).CINextBuildNumbers["prod-1"])
	}
	aliases = asObjectList(t, vals, "version_aliases")
	if len(aliases) != 1 || asString(t, aliases[0], "build") != "16D5000b" {
		t.Fatalf("expected 1 updated version alias with build 16D5000b, got %+v", aliases)
	}

	// Import by <product_id>.
	_, impVals := h.importResource(t, "apple_xcode_cloud_settings", "prod-1")
	if got := asInt64(t, impVals, "current_next_build_number"); got != 50 {
		t.Errorf("imported current_next_build_number = %d, want 50", got)
	}

	// Delete removes managed aliases and leaves next_build_number untouched at 50.
	h.deleteResource(t, "apple_xcode_cloud_settings", state)
	afterDel := mock.LoadState(t)
	if len(afterDel.CIVersionAliases["prod-1"]) != 0 {
		t.Errorf("expected all managed version aliases deleted, got %+v", afterDel.CIVersionAliases["prod-1"])
	}
	if afterDel.CINextBuildNumbers["prod-1"] != 50 {
		t.Errorf("expected next build number to remain 50 on destroy, got %d", afterDel.CINextBuildNumbers["prod-1"])
	}
}

func TestXcodeCloudWebhookResourceLifecycle(t *testing.T) {
	t.Parallel()

	var (
		mu       sync.Mutex
		webhooks = make(map[string]xcwebhook.Webhook)
	)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()

		c, err := r.Cookie("myacinfo")
		if err != nil || c.Value != "test-cookie" {
			http.Error(w, "missing session cookie", http.StatusUnauthorized)
			return
		}
		if r.Header.Get("X-Requested-With") != "XMLHttpRequest" {
			http.Error(w, "missing X-Requested-With header", http.StatusBadRequest)
			return
		}

		const basePrefix = "/teams/public-provider-1/products/prod-1/webhooks"
		switch {
		case r.URL.Path == basePrefix && r.Method == http.MethodGet:
			items := make([]xcwebhook.Webhook, 0, len(webhooks))
			for _, wh := range webhooks {
				items = append(items, wh)
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"webhooks": items})
		case r.URL.Path == basePrefix && r.Method == http.MethodPost:
			var in xcwebhook.Webhook
			_ = json.NewDecoder(r.Body).Decode(&in)
			in.ID = "xcwh-99"
			webhooks[in.ID] = in
			_ = json.NewEncoder(w).Encode(in)
		case strings.HasPrefix(r.URL.Path, basePrefix+"/") && r.Method == http.MethodPut:
			id := strings.TrimPrefix(r.URL.Path, basePrefix+"/")
			if _, ok := webhooks[id]; !ok {
				http.NotFound(w, r)
				return
			}
			var in xcwebhook.Webhook
			_ = json.NewDecoder(r.Body).Decode(&in)
			in.ID = id
			webhooks[id] = in
			_ = json.NewEncoder(w).Encode(in)
		case strings.HasPrefix(r.URL.Path, basePrefix+"/") && r.Method == http.MethodDelete:
			id := strings.TrimPrefix(r.URL.Path, basePrefix+"/")
			if _, ok := webhooks[id]; !ok {
				http.NotFound(w, r)
				return
			}
			delete(webhooks, id)
			w.WriteHeader(http.StatusNoContent)
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	mock := newMockASC(t, mockASCState{WebAuthAuthenticated: true})
	h := newProtoHarness(t)
	configureWebSession(t, h, mock.BinaryPath(), srv.URL)

	// Create.
	state, vals := h.createResource(t, "apple_xcode_cloud_webhook", map[string]tftypes.Value{
		"product_id": strVal("prod-1"),
		"name":       strVal("Discord Build Bot"),
		"url":        strVal("https://hooks.example.com/ci/token-abc"),
		"enabled":    boolVal(true),
	})
	whID := asString(t, vals, "id")
	if whID != "xcwh-99" {
		t.Fatalf("id = %q, want xcwh-99", whID)
	}

	// Update.
	state, vals = h.updateResource(t, "apple_xcode_cloud_webhook", state, map[string]tftypes.Value{
		"product_id": strVal("prod-1"),
		"name":       strVal("Discord Build Bot v2"),
		"url":        strVal("https://hooks.example.com/ci/token-def"),
		"enabled":    boolVal(false),
	})
	if got := asString(t, vals, "name"); got != "Discord Build Bot v2" {
		t.Errorf("updated name = %q, want Discord Build Bot v2", got)
	}
	if asBool(t, vals, "enabled") {
		t.Error("updated enabled = true, want false")
	}

	// Import by <product_id>/<webhook_id>.
	_, impVals := h.importResource(t, "apple_xcode_cloud_webhook", "prod-1/xcwh-99")
	if got := asString(t, impVals, "name"); got != "Discord Build Bot v2" {
		t.Errorf("imported name = %q, want Discord Build Bot v2", got)
	}

	// Delete.
	h.deleteResource(t, "apple_xcode_cloud_webhook", state)

	// Read after deletion removes from state (404 -> ErrNotFound).
	_, _, removed := h.readResource(t, "apple_xcode_cloud_webhook", state)
	if !removed {
		t.Error("expected Read after webhook deletion to remove resource from state")
	}
}

func TestPortalResourcesRejectAPIKeyAuthMode(t *testing.T) {
	t.Parallel()

	mock := newMockASC(t, mockASCState{})
	h := newProtoHarness(t)
	h.configureAPIKey(t, mock.BinaryPath())

	cases := []struct {
		typeName string
		attrs    map[string]tftypes.Value
		proposed map[string]tftypes.Value
	}{
		{
			typeName: "apple_app_group",
			attrs: map[string]tftypes.Value{
				"identifier": strVal("group.com.example.reject"),
				"name":       strVal("Reject"),
			},
		},
		{
			typeName: "apple_bundle_id_app_groups",
			attrs: map[string]tftypes.Value{
				"bundle_identifier":     strVal("com.example.reject"),
				"app_group_identifiers": strSetVal("group.com.example.reject"),
			},
		},
		{
			typeName: "apple_icloud_container",
			attrs: map[string]tftypes.Value{
				"identifier": strVal("iCloud.com.example.reject"),
				"name":       strVal("Reject"),
			},
		},
		{
			typeName: "apple_bundle_id_icloud_containers",
			attrs: map[string]tftypes.Value{
				"bundle_identifier":     strVal("com.example.reject"),
				"container_identifiers": strSetVal("iCloud.com.example.reject"),
			},
		},
		{
			typeName: "apple_portal_bundle_id_capability",
			attrs: map[string]tftypes.Value{
				"bundle_identifier": strVal("com.example.reject"),
				"capability_id":     strVal("APPLE_PAY"),
			},
		},
		{
			typeName: "apple_cloudkit_schema",
			attrs: map[string]tftypes.Value{
				"container_identifier": strVal("iCloud.com.example.reject"),
				"schema_ckdb":          strVal("DEFINE SCHEMA"),
			},
		},
		{
			typeName: "apple_xcode_cloud_env_var",
			attrs: map[string]tftypes.Value{
				"product_id": strVal("prod-1"),
				"name":       strVal("FOO"),
				"value":      strVal("bar"),
			},
		},
		{
			typeName: "apple_xcode_cloud_workflow_extra",
			attrs: map[string]tftypes.Value{
				"product_id":  strVal("prod-1"),
				"workflow_id": strVal("wf-1"),
				"patch_json":  strVal(`{"enabled":true}`),
			},
		},
		{
			typeName: "apple_xcode_cloud_settings",
			attrs: map[string]tftypes.Value{
				"product_id":            strVal("prod-1"),
				"min_next_build_number": intVal(5),
			},
		},
		{
			typeName: "apple_xcode_cloud_webhook",
			attrs: map[string]tftypes.Value{
				"product_id": strVal("prod-1"),
				"name":       strVal("Hook"),
				"url":        strVal("https://hooks.example.com/reject"),
			},
		},
	}

	for _, tc := range cases {
		t.Run(tc.typeName, func(t *testing.T) {
			t.Parallel()
			_, _, diags := tryCreateResource(t, h, tc.typeName, tc.attrs, tc.proposed)
			if !hasDiagContaining(diags, tfprotov6.DiagnosticSeverityError, "web_session") {
				t.Errorf("%s under auth_mode=api_key: expected error mentioning web_session, got %+v", tc.typeName, diags)
			}
		})
	}
}
