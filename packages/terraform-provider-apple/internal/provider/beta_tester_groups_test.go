package provider_test

import (
	"slices"
	"testing"

	"github.com/hashicorp/terraform-plugin-go/tftypes"
)

func mockBetaGroupsForApp(appID string, ids ...string) mockASCState {
	groups := make(map[string]*mockBetaGroup, len(ids))
	for _, id := range ids {
		groups[id] = &mockBetaGroup{ID: id, AppID: appID}
	}
	return mockASCState{BetaGroups: groups}
}

func handleMockAppBetaGroups(st *mockASCState, args []string) (int, bool) {
	if len(args) == 0 || args[0] != "list" {
		return handleMockBetaGroups(st, args)
	}
	flags := parseMockFlags(args[1:])
	groups := make([]map[string]any, 0)
	for _, group := range st.BetaGroups {
		if group.AppID == flags.vals["app"] {
			groups = append(groups, betaGroupEnvelope(group))
		}
	}
	return emitJSON(map[string]any{"data": groups}), false
}

func TestBetaTesterPreservesOtherApps(t *testing.T) {
	t.Parallel()

	mock := newMockASC(t, mockASCState{
		BetaGroups: map[string]*mockBetaGroup{
			"ios": {ID: "ios", AppID: "app-1"},
			"mac": {ID: "mac", AppID: "app-2"},
		},
		BetaTesters: map[string]*mockBetaTester{
			"tester": {ID: "tester", Email: "tester@example.com", GroupIDs: []string{"mac"}},
		},
	})
	h := newProtoHarness(t)
	h.configureAPIKey(t, mock.BinaryPath())
	state, vals := h.importResource(t, "apple_beta_tester", "app-1/tester")
	if got := asStringSet(t, vals, "group_ids"); len(got) != 0 {
		t.Fatalf("imported groups = %v, want none for app-1", got)
	}
	state, vals = h.updateResource(t, "apple_beta_tester", state, map[string]tftypes.Value{
		"app_id":    strVal("app-1"),
		"email":     strVal("tester@example.com"),
		"group_ids": strSetVal("ios"),
	})
	if got := asStringSet(t, vals, "group_ids"); !slices.Equal(got, []string{"ios"}) {
		t.Fatalf("updated groups = %v, want [ios] for app-1", got)
	}
	if got := mock.LoadState(t).BetaTesters["tester"].GroupIDs; !slices.Equal(got, []string{"ios", "mac"}) {
		t.Fatalf("team memberships = %v, want [ios mac]", got)
	}
	h.deleteResource(t, "apple_beta_tester", state)
	if got := mock.LoadState(t).BetaTesters["tester"].GroupIDs; !slices.Equal(got, []string{"mac"}) {
		t.Fatalf("team memberships after destroy = %v, want [mac]", got)
	}
}
