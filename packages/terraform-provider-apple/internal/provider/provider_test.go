package provider_test

import (
	"context"
	"fmt"
	"math/big"
	"strings"
	"testing"

	"github.com/hashicorp/terraform-plugin-framework/providerserver"
	"github.com/hashicorp/terraform-plugin-go/tfprotov6"
	"github.com/hashicorp/terraform-plugin-go/tftypes"

	"github.com/shepherdjerred/monorepo/packages/terraform-provider-apple/internal/provider"
)

// TestAccProtoV6ProviderFactories returns provider factories for acceptance tests.
var TestAccProtoV6ProviderFactories = map[string]func() (tfprotov6.ProviderServer, error){
	"apple": providerserver.NewProtocol6WithError(provider.New("test")()),
}

type resourceSchemaMeta struct {
	objType  tftypes.Object
	computed map[string]bool
}

type protoHarness struct {
	server          tfprotov6.ProviderServer
	providerType    tftypes.Object
	resourceSchemas map[string]resourceSchemaMeta
	dataSourceTypes map[string]tftypes.Object
}

func newProtoHarness(t *testing.T) *protoHarness {
	t.Helper()
	srv, err := TestAccProtoV6ProviderFactories["apple"]()
	if err != nil {
		t.Fatalf("create provider server: %v", err)
	}
	schemaResp, err := srv.GetProviderSchema(context.Background(), &tfprotov6.GetProviderSchemaRequest{})
	if err != nil {
		t.Fatalf("GetProviderSchema: %v", err)
	}
	assertNoErrorDiags(t, "GetProviderSchema", schemaResp.Diagnostics)

	h := &protoHarness{
		server:          srv,
		providerType:    schemaBlockToObjectType(schemaResp.Provider.Block),
		resourceSchemas: make(map[string]resourceSchemaMeta, len(schemaResp.ResourceSchemas)),
		dataSourceTypes: make(map[string]tftypes.Object, len(schemaResp.DataSourceSchemas)),
	}
	for name, s := range schemaResp.ResourceSchemas {
		computed := make(map[string]bool, len(s.Block.Attributes))
		for _, attr := range s.Block.Attributes {
			if attr.Computed {
				computed[attr.Name] = true
			}
		}
		h.resourceSchemas[name] = resourceSchemaMeta{
			objType:  schemaBlockToObjectType(s.Block),
			computed: computed,
		}
	}
	for name, s := range schemaResp.DataSourceSchemas {
		h.dataSourceTypes[name] = schemaBlockToObjectType(s.Block)
	}
	return h
}

func schemaBlockToObjectType(b *tfprotov6.SchemaBlock) tftypes.Object {
	attrTypes := make(map[string]tftypes.Type, len(b.Attributes))
	for _, attr := range b.Attributes {
		if attr.NestedType != nil {
			attrTypes[attr.Name] = schemaNestedToType(attr.NestedType)
		} else {
			attrTypes[attr.Name] = attr.Type
		}
	}
	return tftypes.Object{AttributeTypes: attrTypes}
}

func schemaNestedToType(obj *tfprotov6.SchemaObject) tftypes.Type {
	attrTypes := make(map[string]tftypes.Type, len(obj.Attributes))
	for _, attr := range obj.Attributes {
		if attr.NestedType != nil {
			attrTypes[attr.Name] = schemaNestedToType(attr.NestedType)
		} else {
			attrTypes[attr.Name] = attr.Type
		}
	}
	elem := tftypes.Object{AttributeTypes: attrTypes}
	switch obj.Nesting {
	case tfprotov6.SchemaObjectNestingModeList:
		return tftypes.List{ElementType: elem}
	case tfprotov6.SchemaObjectNestingModeSet:
		return tftypes.Set{ElementType: elem}
	case tfprotov6.SchemaObjectNestingModeMap:
		return tftypes.Map{ElementType: elem}
	case tfprotov6.SchemaObjectNestingModeSingle, tfprotov6.SchemaObjectNestingModeInvalid:
		return elem
	default:
		return elem
	}
}

func buildDynamicObject(t *testing.T, objType tftypes.Object, overrides map[string]tftypes.Value) *tfprotov6.DynamicValue {
	t.Helper()
	vals := make(map[string]tftypes.Value, len(objType.AttributeTypes))
	for k, typ := range objType.AttributeTypes {
		if v, ok := overrides[k]; ok {
			vals[k] = v
		} else {
			vals[k] = tftypes.NewValue(typ, nil)
		}
	}
	dv, err := tfprotov6.NewDynamicValue(objType, tftypes.NewValue(objType, vals))
	if err != nil {
		t.Fatalf("encode dynamic value: %v", err)
	}
	return &dv
}

func buildNullDynamicObject(t *testing.T, objType tftypes.Object) *tfprotov6.DynamicValue {
	t.Helper()
	dv, err := tfprotov6.NewDynamicValue(objType, tftypes.NewValue(objType, nil))
	if err != nil {
		t.Fatalf("encode null dynamic value: %v", err)
	}
	return &dv
}

func decodeObjectValues(t *testing.T, objType tftypes.Object, dv *tfprotov6.DynamicValue) (map[string]tftypes.Value, bool) {
	t.Helper()
	if dv == nil {
		return nil, true
	}
	val, err := dv.Unmarshal(objType)
	if err != nil {
		t.Fatalf("decode dynamic value: %v", err)
	}
	if val.IsNull() {
		return nil, true
	}
	var out map[string]tftypes.Value
	if err := val.As(&out); err != nil {
		t.Fatalf("extract object values: %v", err)
	}
	return out, false
}

func assertNoErrorDiags(t *testing.T, op string, diags []*tfprotov6.Diagnostic) {
	t.Helper()
	for _, d := range diags {
		if d.Severity == tfprotov6.DiagnosticSeverityError {
			t.Fatalf("%s returned unexpected error diagnostic: %s: %s", op, d.Summary, d.Detail)
		}
	}
}

func hasDiagContaining(diags []*tfprotov6.Diagnostic, severity tfprotov6.DiagnosticSeverity, substr string) bool {
	lower := strings.ToLower(substr)
	for _, d := range diags {
		if d.Severity != severity {
			continue
		}
		if strings.Contains(strings.ToLower(d.Summary), lower) || strings.Contains(strings.ToLower(d.Detail), lower) {
			return true
		}
	}
	return false
}

func (h *protoHarness) configure(t *testing.T, attrs map[string]tftypes.Value) []*tfprotov6.Diagnostic {
	t.Helper()
	cfg := buildDynamicObject(t, h.providerType, attrs)
	valResp, err := h.server.ValidateProviderConfig(context.Background(), &tfprotov6.ValidateProviderConfigRequest{
		Config: cfg,
	})
	if err != nil {
		t.Fatalf("ValidateProviderConfig: %v", err)
	}
	for _, d := range valResp.Diagnostics {
		if d.Severity == tfprotov6.DiagnosticSeverityError {
			return valResp.Diagnostics
		}
	}
	cfgResp, err := h.server.ConfigureProvider(context.Background(), &tfprotov6.ConfigureProviderRequest{
		Config: cfg,
	})
	if err != nil {
		t.Fatalf("ConfigureProvider: %v", err)
	}
	return cfgResp.Diagnostics
}

func (h *protoHarness) configureAPIKey(t *testing.T, ascBinary string) {
	t.Helper()
	diags := h.configure(t, map[string]tftypes.Value{
		"auth_mode":   tftypes.NewValue(tftypes.String, "api_key"),
		"team_id":     tftypes.NewValue(tftypes.String, "TEAM123456"),
		"asc_binary":  tftypes.NewValue(tftypes.String, ascBinary),
		"issuer_id":   tftypes.NewValue(tftypes.String, "00000000-0000-0000-0000-000000000001"),
		"key_id":      tftypes.NewValue(tftypes.String, "KEYID12345"),
		"private_key": tftypes.NewValue(tftypes.String, "-----BEGIN PRIVATE KEY-----\nTEST\n-----END PRIVATE KEY-----"),
	})
	assertNoErrorDiags(t, "ConfigureProvider", diags)
}

func (h *protoHarness) readDataSource(t *testing.T, typeName string, cfgAttrs map[string]tftypes.Value) map[string]tftypes.Value {
	t.Helper()
	objType := h.dataSourceTypes[typeName]
	resp, err := h.server.ReadDataSource(context.Background(), &tfprotov6.ReadDataSourceRequest{
		TypeName: typeName,
		Config:   buildDynamicObject(t, objType, cfgAttrs),
	})
	if err != nil {
		t.Fatalf("ReadDataSource(%s): %v", typeName, err)
	}
	assertNoErrorDiags(t, "ReadDataSource("+typeName+")", resp.Diagnostics)
	vals, isNull := decodeObjectValues(t, objType, resp.State)
	if isNull {
		t.Fatalf("ReadDataSource(%s) returned null state", typeName)
	}
	return vals
}

func buildProposedObject(t *testing.T, meta resourceSchemaMeta, cfgAttrs map[string]tftypes.Value) *tfprotov6.DynamicValue {
	t.Helper()
	vals := make(map[string]tftypes.Value, len(meta.objType.AttributeTypes))
	for k, typ := range meta.objType.AttributeTypes {
		if v, ok := cfgAttrs[k]; ok {
			vals[k] = v
		} else if meta.computed[k] {
			vals[k] = tftypes.NewValue(typ, tftypes.UnknownValue)
		} else {
			vals[k] = tftypes.NewValue(typ, nil)
		}
	}
	dv, err := tfprotov6.NewDynamicValue(meta.objType, tftypes.NewValue(meta.objType, vals))
	if err != nil {
		t.Fatalf("encode proposed dynamic value: %v", err)
	}
	return &dv
}

func (h *protoHarness) createResource(t *testing.T, typeName string, cfgAttrs map[string]tftypes.Value) (*tfprotov6.DynamicValue, map[string]tftypes.Value) {
	t.Helper()
	meta := h.resourceSchemas[typeName]
	cfg := buildDynamicObject(t, meta.objType, cfgAttrs)
	prior := buildNullDynamicObject(t, meta.objType)
	proposed := buildProposedObject(t, meta, cfgAttrs)

	planResp, err := h.server.PlanResourceChange(context.Background(), &tfprotov6.PlanResourceChangeRequest{
		TypeName:         typeName,
		PriorState:       prior,
		ProposedNewState: proposed,
		Config:           cfg,
	})
	if err != nil {
		t.Fatalf("PlanResourceChange(create %s): %v", typeName, err)
	}
	assertNoErrorDiags(t, "PlanResourceChange(create "+typeName+")", planResp.Diagnostics)

	applyResp, err := h.server.ApplyResourceChange(context.Background(), &tfprotov6.ApplyResourceChangeRequest{
		TypeName:     typeName,
		PriorState:   prior,
		PlannedState: planResp.PlannedState,
		Config:       cfg,
	})
	if err != nil {
		t.Fatalf("ApplyResourceChange(create %s): %v", typeName, err)
	}
	assertNoErrorDiags(t, "ApplyResourceChange(create "+typeName+")", applyResp.Diagnostics)

	vals, isNull := decodeObjectValues(t, meta.objType, applyResp.NewState)
	if isNull {
		t.Fatalf("ApplyResourceChange(create %s) returned null state", typeName)
	}
	return applyResp.NewState, vals
}

func (h *protoHarness) readResource(t *testing.T, typeName string, state *tfprotov6.DynamicValue) (*tfprotov6.DynamicValue, map[string]tftypes.Value, bool) {
	t.Helper()
	meta := h.resourceSchemas[typeName]
	resp, err := h.server.ReadResource(context.Background(), &tfprotov6.ReadResourceRequest{
		TypeName:     typeName,
		CurrentState: state,
	})
	if err != nil {
		t.Fatalf("ReadResource(%s): %v", typeName, err)
	}
	assertNoErrorDiags(t, "ReadResource("+typeName+")", resp.Diagnostics)
	vals, removed := decodeObjectValues(t, meta.objType, resp.NewState)
	return resp.NewState, vals, removed
}

func (h *protoHarness) updateResource(t *testing.T, typeName string, priorState *tfprotov6.DynamicValue, cfgAttrs map[string]tftypes.Value) (*tfprotov6.DynamicValue, map[string]tftypes.Value) {
	t.Helper()
	meta := h.resourceSchemas[typeName]
	cfg := buildDynamicObject(t, meta.objType, cfgAttrs)
	proposed := buildProposedObject(t, meta, cfgAttrs)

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
	return applyResp.NewState, vals
}

func (h *protoHarness) deleteResource(t *testing.T, typeName string, priorState *tfprotov6.DynamicValue) []*tfprotov6.Diagnostic {
	t.Helper()
	meta := h.resourceSchemas[typeName]
	nullVal := buildNullDynamicObject(t, meta.objType)

	applyResp, err := h.server.ApplyResourceChange(context.Background(), &tfprotov6.ApplyResourceChangeRequest{
		TypeName:     typeName,
		PriorState:   priorState,
		PlannedState: nullVal,
		Config:       nullVal,
	})
	if err != nil {
		t.Fatalf("ApplyResourceChange(delete %s): %v", typeName, err)
	}
	assertNoErrorDiags(t, "ApplyResourceChange(delete "+typeName+")", applyResp.Diagnostics)
	return applyResp.Diagnostics
}

func (h *protoHarness) importResource(t *testing.T, typeName, importID string) (*tfprotov6.DynamicValue, map[string]tftypes.Value) {
	t.Helper()
	impResp, err := h.server.ImportResourceState(context.Background(), &tfprotov6.ImportResourceStateRequest{
		TypeName: typeName,
		ID:       importID,
	})
	if err != nil {
		t.Fatalf("ImportResourceState(%s, %q): %v", typeName, importID, err)
	}
	assertNoErrorDiags(t, fmt.Sprintf("ImportResourceState(%s, %q)", typeName, importID), impResp.Diagnostics)
	if len(impResp.ImportedResources) != 1 {
		t.Fatalf("ImportResourceState(%s, %q) returned %d resources, want 1", typeName, importID, len(impResp.ImportedResources))
	}
	refreshed, vals, removed := h.readResource(t, typeName, impResp.ImportedResources[0].State)
	if removed {
		t.Fatalf("ReadResource after import(%s, %q) removed resource", typeName, importID)
	}
	return refreshed, vals
}

func strVal(s string) tftypes.Value {
	return tftypes.NewValue(tftypes.String, s)
}

func boolVal(b bool) tftypes.Value {
	return tftypes.NewValue(tftypes.Bool, b)
}

func intVal(n int64) tftypes.Value {
	return tftypes.NewValue(tftypes.Number, n)
}

func strListVal(items ...string) tftypes.Value {
	elems := make([]tftypes.Value, 0, len(items))
	for _, s := range items {
		elems = append(elems, strVal(s))
	}
	return tftypes.NewValue(tftypes.List{ElementType: tftypes.String}, elems)
}

func asString(t *testing.T, vals map[string]tftypes.Value, key string) string {
	t.Helper()
	v, ok := vals[key]
	if !ok {
		t.Fatalf("attribute %q not found in state", key)
	}
	if v.IsNull() {
		return ""
	}
	var out string
	if err := v.As(&out); err != nil {
		t.Fatalf("attribute %q as string: %v", key, err)
	}
	return out
}

func asBool(t *testing.T, vals map[string]tftypes.Value, key string) bool {
	t.Helper()
	v, ok := vals[key]
	if !ok {
		t.Fatalf("attribute %q not found in state", key)
	}
	var out bool
	if err := v.As(&out); err != nil {
		t.Fatalf("attribute %q as bool: %v", key, err)
	}
	return out
}

func asInt64(t *testing.T, vals map[string]tftypes.Value, key string) int64 {
	t.Helper()
	v, ok := vals[key]
	if !ok {
		t.Fatalf("attribute %q not found in state", key)
	}
	var bf big.Float
	if err := v.As(&bf); err != nil {
		t.Fatalf("attribute %q as big.Float: %v", key, err)
	}
	out, _ := bf.Int64()
	return out
}

func asStringList(t *testing.T, vals map[string]tftypes.Value, key string) []string {
	t.Helper()
	v, ok := vals[key]
	if !ok {
		t.Fatalf("attribute %q not found in state", key)
	}
	var raw []tftypes.Value
	if err := v.As(&raw); err != nil {
		t.Fatalf("attribute %q as list: %v", key, err)
	}
	out := make([]string, 0, len(raw))
	for _, elem := range raw {
		var s string
		if err := elem.As(&s); err != nil {
			t.Fatalf("attribute %q element as string: %v", key, err)
		}
		out = append(out, s)
	}
	return out
}

func asObjectList(t *testing.T, vals map[string]tftypes.Value, key string) []map[string]tftypes.Value {
	t.Helper()
	v, ok := vals[key]
	if !ok {
		t.Fatalf("attribute %q not found in state", key)
	}
	var raw []tftypes.Value
	if err := v.As(&raw); err != nil {
		t.Fatalf("attribute %q as object list: %v", key, err)
	}
	out := make([]map[string]tftypes.Value, 0, len(raw))
	for _, elem := range raw {
		var obj map[string]tftypes.Value
		if err := elem.As(&obj); err != nil {
			t.Fatalf("attribute %q element as object: %v", key, err)
		}
		out = append(out, obj)
	}
	return out
}

func TestProviderConfigureValidation(t *testing.T) {
	// Clear ambient credential env vars so validation tests are isolated from host shell state.
	for _, envKey := range []string{
		"APPLE_TEAM_ID",
		"APPLE_ASC_BINARY",
		"ASC_ISSUER_ID",
		"ASC_KEY_ID",
		"ASC_PRIVATE_KEY",
		"ASC_WEB_APPLE_ID",
		"CLOUDKIT_MANAGEMENT_TOKEN",
	} {
		t.Setenv(envKey, "")
	}

	t.Run("missing api_key fields returns diagnostics", func(t *testing.T) {
		h := newProtoHarness(t)
		diags := h.configure(t, map[string]tftypes.Value{
			"auth_mode": strVal("api_key"),
		})
		if !hasDiagContaining(diags, tfprotov6.DiagnosticSeverityError, "issuer_id") {
			t.Errorf("expected missing issuer_id diagnostic, got %+v", diags)
		}
		if !hasDiagContaining(diags, tfprotov6.DiagnosticSeverityError, "key_id") {
			t.Errorf("expected missing key_id diagnostic, got %+v", diags)
		}
		if !hasDiagContaining(diags, tfprotov6.DiagnosticSeverityError, "private_key") {
			t.Errorf("expected missing private_key diagnostic, got %+v", diags)
		}
	})

	t.Run("invalid team_id in config rejected", func(t *testing.T) {
		h := newProtoHarness(t)
		diags := h.configure(t, map[string]tftypes.Value{
			"auth_mode":   strVal("api_key"),
			"team_id":     strVal("bad-team"),
			"issuer_id":   strVal("issuer-1"),
			"key_id":      strVal("key-1"),
			"private_key": strVal("pem-body"),
		})
		if !hasDiagContaining(diags, tfprotov6.DiagnosticSeverityError, "10-character") {
			t.Errorf("expected invalid team_id diagnostic, got %+v", diags)
		}
	})

	t.Run("invalid team_id from env rejected", func(t *testing.T) {
		t.Setenv("APPLE_TEAM_ID", "short")
		h := newProtoHarness(t)
		diags := h.configure(t, map[string]tftypes.Value{
			"auth_mode":   strVal("api_key"),
			"issuer_id":   strVal("issuer-1"),
			"key_id":      strVal("key-1"),
			"private_key": strVal("pem-body"),
		})
		if !hasDiagContaining(diags, tfprotov6.DiagnosticSeverityError, "Invalid Apple Developer Team ID") {
			t.Errorf("expected invalid team_id env diagnostic, got %+v", diags)
		}
	})

	t.Run("missing apple_id in web_session mode rejected", func(t *testing.T) {
		h := newProtoHarness(t)
		diags := h.configure(t, map[string]tftypes.Value{
			"auth_mode": strVal("web_session"),
		})
		if !hasDiagContaining(diags, tfprotov6.DiagnosticSeverityError, "apple_id") {
			t.Errorf("expected missing apple_id diagnostic, got %+v", diags)
		}
	})

	t.Run("expired web_session returns actionable diagnostic", func(t *testing.T) {
		mock := newMockASC(t, mockASCState{
			WebAuthAuthenticated: false,
		})
		h := newProtoHarness(t)
		diags := h.configure(t, map[string]tftypes.Value{
			"auth_mode":  strVal("web_session"),
			"apple_id":   strVal("dev@example.com"),
			"asc_binary": strVal(mock.BinaryPath()),
		})
		if !hasDiagContaining(diags, tfprotov6.DiagnosticSeverityError, "Apple web session missing or expired") {
			t.Errorf("expected expired web session diagnostic, got %+v", diags)
		}
		if !hasDiagContaining(diags, tfprotov6.DiagnosticSeverityError, "asc web auth login") {
			t.Errorf("expected remediation command in diagnostic, got %+v", diags)
		}
	})

	t.Run("authenticated web_session succeeds", func(t *testing.T) {
		mock := newMockASC(t, mockASCState{
			WebAuthAuthenticated: true,
		})
		h := newProtoHarness(t)
		diags := h.configure(t, map[string]tftypes.Value{
			"auth_mode":  strVal("web_session"),
			"apple_id":   strVal("dev@example.com"),
			"asc_binary": strVal(mock.BinaryPath()),
		})
		assertNoErrorDiags(t, "ConfigureProvider(web_session)", diags)
	})
}
