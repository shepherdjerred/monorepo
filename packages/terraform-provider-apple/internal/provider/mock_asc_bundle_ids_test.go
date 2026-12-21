package provider_test

import "sort"

func handleMockWebBundleIDs(st *mockASCState, args []string) (int, bool) {
	if len(args) == 0 {
		return emitError("missing web bundle-ids subcommand"), false
	}
	if args[0] == "capabilities" {
		return handleMockWebBundleIDCapabilities(st, args[1:])
	}
	flags := parseMockFlags(args[1:])
	switch args[0] {
	case "list":
		keys := make([]string, 0, len(st.PortalBundleIDs))
		for k := range st.PortalBundleIDs {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		items := make([]*mockPortalBundleID, 0, len(keys))
		for _, k := range keys {
			items = append(items, st.PortalBundleIDs[k])
		}
		return emitJSON(map[string]any{"bundleIds": items}), false
	case "view":
		bid := flags.vals["bundle-id"]
		b, ok := st.PortalBundleIDs[bid]
		if !ok {
			return emitError("404 not found: portal bundle id " + bid), false
		}
		included := make([]map[string]string, 0, len(b.AppGroupIDs)+len(b.CloudContainers))
		for _, id := range b.AppGroupIDs {
			included = append(included, map[string]string{"id": id, "type": "appGroups"})
		}
		for _, id := range b.CloudContainers {
			included = append(included, map[string]string{"id": id, "type": "cloudContainers"})
		}
		return emitJSON(map[string]any{
			"data": map[string]any{
				"id":         b.ID,
				"type":       "bundleIds",
				"attributes": map[string]string{"identifier": b.Identifier, "name": b.Name},
			},
			"included": included,
		}), false
	default:
		return emitError("unknown web bundle-ids subcommand: " + args[0]), false
	}
}
