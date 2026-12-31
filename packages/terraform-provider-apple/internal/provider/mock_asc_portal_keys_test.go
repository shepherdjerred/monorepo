package provider_test

func handleMockWebSignInKeys(st *mockASCState, args []string) (int, bool) {
	if len(args) == 0 {
		return emitError("missing web sign-in-keys subcommand"), false
	}
	flags := parseMockFlags(args[1:])
	switch args[0] {
	case "create":
		id := st.nextID("skey")
		if err := writeMockP8Key(flags.vals["output-dir"], id, "SIWA"); err != nil {
			return emitError(err.Error()), false
		}
		key := &mockPortalAuthKey{
			ID:          id,
			Kind:        "sign_in",
			Name:        flags.vals["name"],
			BundleID:    flags.vals["bundle-id"],
			CanDownload: false,
		}
		st.PortalAuthKeys[id] = key
		return emitJSON(map[string]any{"key": key}), true
	case "view":
		keyID := flags.vals["key-id"]
		key, ok := st.PortalAuthKeys[keyID]
		if !ok {
			return emitError("404 not found: portal auth key " + keyID), false
		}
		return emitJSON(map[string]any{"keys": []map[string]any{{
			"keyId": key.ID, "keyName": key.Name, "bundleId": key.BundleID,
			"canDownload": key.CanDownload,
		}}}), false
	case "revoke":
		keyID := flags.vals["key-id"]
		if _, ok := st.PortalAuthKeys[keyID]; !ok {
			return emitError("404 not found: sign-in key " + keyID), false
		}
		delete(st.PortalAuthKeys, keyID)
		return emitJSON(map[string]any{"revoked": true}), true
	default:
		return emitError("unknown web sign-in-keys subcommand: " + args[0]), false
	}
}
