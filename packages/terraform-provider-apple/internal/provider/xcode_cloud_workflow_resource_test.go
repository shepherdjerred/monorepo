package provider_test

import (
	"encoding/json"
	"fmt"
	"testing"

	"github.com/hashicorp/terraform-plugin-go/tftypes"
)

func TestXcodeCloudWorkflowResourceEnablementPatch(t *testing.T) {
	t.Parallel()

	const resource = "apple_xcode_cloud_workflow"
	const originalActions = `[{"actionType":"ARCHIVE","name":"Archive"}]`
	const serverActions = `[{"actionType":"ARCHIVE","name":"Archive","id":"server-action"}]`
	const changedActions = `[{"actionType":"ARCHIVE","name":"Archive release"}]`
	attributes := func(enabled bool, actions string) string {
		return fmt.Sprintf(`{"name":"CI Build","isEnabled":%t,"actions":%s}`, enabled, actions)
	}
	values := func(payload string) map[string]tftypes.Value {
		return map[string]tftypes.Value{"payload_json": strVal(payload)}
	}

	mock := newMockASC(t, mockASCState{})
	h := newProtoHarness(t)
	h.configureAPIKey(t, mock.BinaryPath())
	state, vals := h.createResource(t, resource, values(attributes(false, originalActions)))
	id := asString(t, vals, "id")
	payload := func(enabled bool, actions string) string {
		return fmt.Sprintf(`{"data":{"id":%q,"type":"ciWorkflows","attributes":%s}}`, id, attributes(enabled, actions))
	}
	state, _ = h.updateResource(t, resource, state, values(payload(false, originalActions)))

	// The mock replaces actions when a PATCH includes them, just as Apple
	// interprets a full update. The next update must preserve this server ID.
	mockState := mock.LoadState(t)
	mockState.CIWorkflows[id].Attributes = json.RawMessage(attributes(false, serverActions))
	mock.SaveState(t, mockState)

	type archiveAction struct {
		ID   string `json:"id"`
		Name string `json:"name"`
	}
	archive := func() archiveAction {
		t.Helper()
		var workflow struct {
			Actions []archiveAction `json:"actions"`
		}
		raw := mock.LoadState(t).CIWorkflows[id].Attributes
		if err := json.Unmarshal(raw, &workflow); err != nil {
			t.Fatalf("decode workflow attributes: %v", err)
		}
		if len(workflow.Actions) != 1 {
			t.Fatalf("actions = %v, want one archive action", workflow.Actions)
		}
		return workflow.Actions[0]
	}

	enabled := payload(true, originalActions)
	state, vals = h.updateResource(t, resource, state, values(enabled))
	if !asBool(t, vals, "is_enabled") {
		t.Error("is_enabled = false after enablement update")
	}
	if got := asString(t, vals, "payload_json"); got != enabled {
		t.Errorf("payload_json = %q, want complete desired payload %q", got, enabled)
	}
	if got := archive(); got.ID != "server-action" {
		t.Errorf("enablement update replaced server action: %+v", got)
	}

	_, vals = h.updateResource(t, resource, state, values(payload(false, changedActions)))
	if asBool(t, vals, "is_enabled") {
		t.Error("is_enabled = true after full update")
	}
	if got := archive(); got.Name != "Archive release" {
		t.Errorf("full update did not update archive action: %+v", got)
	}
}
