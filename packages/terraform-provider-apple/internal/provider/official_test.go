package provider_test

import (
	"fmt"
	"slices"
	"testing"
	"time"

	"github.com/hashicorp/terraform-plugin-go/tfprotov6"
	"github.com/hashicorp/terraform-plugin-go/tftypes"
	"github.com/hashicorp/terraform-plugin-testing/helper/resource"
)

func TestBundleIDResourceLifecycle(t *testing.T) {
	t.Parallel()

	mock := newMockASC(t, mockASCState{})
	h := newProtoHarness(t)
	h.configureAPIKey(t, mock.BinaryPath())

	// Create.
	state, vals := h.createResource(t, "apple_bundle_id", map[string]tftypes.Value{
		"identifier": strVal("com.example.demo"),
		"name":       strVal("Demo App"),
		"platform":   strVal("IOS"),
	})
	id := asString(t, vals, "id")
	if id == "" {
		t.Fatal("expected non-empty bundle ID")
	}
	if got := asString(t, vals, "seed_id"); got != "TEAM123456" {
		t.Errorf("seed_id = %q, want TEAM123456", got)
	}

	// Update name.
	state, vals = h.updateResource(t, "apple_bundle_id", state, map[string]tftypes.Value{
		"identifier": strVal("com.example.demo"),
		"name":       strVal("Demo App Renamed"),
		"platform":   strVal("IOS"),
	})
	if got := asString(t, vals, "name"); got != "Demo App Renamed" {
		t.Errorf("updated name = %q, want Demo App Renamed", got)
	}

	// Import by reverse-DNS identifier.
	_, impByIdent := h.importResource(t, "apple_bundle_id", "com.example.demo")
	if got := asString(t, impByIdent, "id"); got != id {
		t.Errorf("import by identifier id = %q, want %q", got, id)
	}
	if got := asString(t, impByIdent, "name"); got != "Demo App Renamed" {
		t.Errorf("import by identifier name = %q, want Demo App Renamed", got)
	}

	// Import by opaque ID.
	_, impByID := h.importResource(t, "apple_bundle_id", id)
	if got := asString(t, impByID, "identifier"); got != "com.example.demo" {
		t.Errorf("import by ID identifier = %q, want com.example.demo", got)
	}

	// Out-of-band drift detection (external rename).
	st := mock.LoadState(t)
	st.BundleIDs[id].Name = "Drifted Name"
	mock.SaveState(t, st)
	state, driftedVals, removed := h.readResource(t, "apple_bundle_id", state)
	if removed {
		t.Fatal("expected resource to remain present on rename drift")
	}
	if got := asString(t, driftedVals, "name"); got != "Drifted Name" {
		t.Errorf("drifted name = %q, want Drifted Name", got)
	}

	// Delete.
	h.deleteResource(t, "apple_bundle_id", state)
	if _, exists := mock.LoadState(t).BundleIDs[id]; exists {
		t.Errorf("bundle ID %q still present in mock state after delete", id)
	}

	// Read after deletion removes from state.
	_, _, removed = h.readResource(t, "apple_bundle_id", state)
	if !removed {
		t.Error("expected ReadResource on deleted bundle ID to remove resource from state")
	}
}

func TestBundleIDCapabilityResourceLifecycle(t *testing.T) {
	t.Parallel()

	mock := newMockASC(t, mockASCState{
		BundleIDs: map[string]*mockBundleID{
			"bid-100": {
				ID:         "bid-100",
				Identifier: "com.example.cap",
				Name:       "Cap App",
				Platform:   "IOS",
				SeedID:     "TEAM123456",
			},
		},
	})
	h := newProtoHarness(t)
	h.configureAPIKey(t, mock.BinaryPath())

	initialSettings := `[{"key":"ICLOUD_VERSION","options":[{"key":"XCODE_6"}]}]`
	updatedSettings := `[{"key":"ICLOUD_VERSION","options":[{"key":"XCODE_13"}]}]`

	// Create.
	state, vals := h.createResource(t, "apple_bundle_id_capability", map[string]tftypes.Value{
		"bundle_id":       strVal("bid-100"),
		"capability_type": strVal("ICLOUD"),
		"settings_json":   strVal(initialSettings),
	})
	capID := asString(t, vals, "id")
	if capID == "" {
		t.Fatal("expected non-empty capability ID")
	}
	if got := asString(t, vals, "capability_type"); got != "ICLOUD" {
		t.Errorf("capability_type = %q, want ICLOUD", got)
	}

	// Update settings_json.
	state, vals = h.updateResource(t, "apple_bundle_id_capability", state, map[string]tftypes.Value{
		"bundle_id":       strVal("bid-100"),
		"capability_type": strVal("ICLOUD"),
		"settings_json":   strVal(updatedSettings),
	})
	if got := asString(t, vals, "settings_json"); got != updatedSettings {
		t.Errorf("updated settings_json = %q, want %q", got, updatedSettings)
	}

	// Import by <bundle_id>/<capability_type>.
	_, impVals := h.importResource(t, "apple_bundle_id_capability", "bid-100/ICLOUD")
	if got := asString(t, impVals, "id"); got != capID {
		t.Errorf("imported capability id = %q, want %q", got, capID)
	}
	if got := asString(t, impVals, "settings_json"); got != updatedSettings {
		t.Errorf("imported settings_json = %q, want %q", got, updatedSettings)
	}

	// Delete.
	h.deleteResource(t, "apple_bundle_id_capability", state)
	if _, exists := mock.LoadState(t).Capabilities[capID]; exists {
		t.Errorf("capability %q still exists in mock state after delete", capID)
	}
}

func TestXcodeCloudWorkflowResourceLifecycle(t *testing.T) {
	t.Parallel()

	mock := newMockASC(t, mockASCState{})
	h := newProtoHarness(t)
	h.configureAPIKey(t, mock.BinaryPath())

	createPayload := `{"clean":false,"containerFilePath":"App.xcodeproj","description":"PR checks","isEnabled":true,"name":"CI Build"}`
	updatePayload := `{"clean":true,"containerFilePath":"App.xcodeproj","description":"Release checks","isEnabled":false,"name":"Release Build"}`

	// Create.
	state, vals := h.createResource(t, "apple_xcode_cloud_workflow", map[string]tftypes.Value{
		"payload_json": strVal(createPayload),
	})
	wfID := asString(t, vals, "id")
	if wfID == "" {
		t.Fatal("expected non-empty workflow ID")
	}
	if got := asString(t, vals, "name"); got != "CI Build" {
		t.Errorf("name = %q, want CI Build", got)
	}
	if !asBool(t, vals, "is_enabled") {
		t.Error("is_enabled = false, want true")
	}
	if asBool(t, vals, "clean") {
		t.Error("clean = true, want false")
	}

	// Update.
	state, vals = h.updateResource(t, "apple_xcode_cloud_workflow", state, map[string]tftypes.Value{
		"payload_json": strVal(updatePayload),
	})
	if got := asString(t, vals, "name"); got != "Release Build" {
		t.Errorf("updated name = %q, want Release Build", got)
	}
	if asBool(t, vals, "is_enabled") {
		t.Error("updated is_enabled = true, want false")
	}
	if !asBool(t, vals, "clean") {
		t.Error("updated clean = false, want true")
	}

	// Import by workflow ID.
	_, impVals := h.importResource(t, "apple_xcode_cloud_workflow", wfID)
	if got := asString(t, impVals, "name"); got != "Release Build" {
		t.Errorf("imported name = %q, want Release Build", got)
	}
	if got := asString(t, impVals, "container_file_path"); got != "App.xcodeproj" {
		t.Errorf("imported container_file_path = %q, want App.xcodeproj", got)
	}

	// Delete.
	h.deleteResource(t, "apple_xcode_cloud_workflow", state)
	if _, exists := mock.LoadState(t).CIWorkflows[wfID]; exists {
		t.Errorf("workflow %q still exists after delete", wfID)
	}
}

func TestBetaGroupResourceLifecycle(t *testing.T) {
	t.Parallel()

	mock := newMockASC(t, mockASCState{})
	h := newProtoHarness(t)
	h.configureAPIKey(t, mock.BinaryPath())

	// Create.
	state, vals := h.createResource(t, "apple_beta_group", map[string]tftypes.Value{
		"app_id":                    strVal("app-1"),
		"name":                      strVal("External Testers"),
		"public_link_enabled":       boolVal(true),
		"public_link_limit_enabled": boolVal(true),
		"public_link_limit":         intVal(100),
		"feedback_enabled":          boolVal(true),
	})
	groupID := asString(t, vals, "id")
	if groupID == "" {
		t.Fatal("expected non-empty beta group ID")
	}
	if got := asString(t, vals, "public_link"); got != "https://testflight.apple.com/join/"+groupID {
		t.Errorf("public_link = %q, want https://testflight.apple.com/join/%s", got, groupID)
	}

	// Update.
	state, vals = h.updateResource(t, "apple_beta_group", state, map[string]tftypes.Value{
		"app_id":                    strVal("app-1"),
		"name":                      strVal("VIP Testers"),
		"public_link_enabled":       boolVal(false),
		"public_link_limit_enabled": boolVal(false),
		"public_link_limit":         intVal(0),
		"feedback_enabled":          boolVal(false),
	})
	if got := asString(t, vals, "name"); got != "VIP Testers" {
		t.Errorf("updated name = %q, want VIP Testers", got)
	}
	if asBool(t, vals, "public_link_enabled") {
		t.Error("updated public_link_enabled = true, want false")
	}
	if got := asString(t, vals, "public_link"); got != "" {
		t.Errorf("updated public_link = %q, want empty", got)
	}

	// Import by <app_id>/<group_id>.
	_, impVals := h.importResource(t, "apple_beta_group", "app-1/"+groupID)
	if got := asString(t, impVals, "name"); got != "VIP Testers" {
		t.Errorf("imported name = %q, want VIP Testers", got)
	}
	if got := asString(t, impVals, "app_id"); got != "app-1" {
		t.Errorf("imported app_id = %q, want app-1", got)
	}

	// Delete.
	h.deleteResource(t, "apple_beta_group", state)
	if _, exists := mock.LoadState(t).BetaGroups[groupID]; exists {
		t.Errorf("beta group %q still exists after delete", groupID)
	}
}

func TestBetaAppLocalizationResourceLifecycle(t *testing.T) {
	t.Parallel()

	mock := newMockASC(t, mockASCState{})
	h := newProtoHarness(t)
	h.configureAPIKey(t, mock.BinaryPath())

	// Create.
	state, vals := h.createResource(t, "apple_beta_app_localization", map[string]tftypes.Value{
		"app_id":             strVal("app-1"),
		"locale":             strVal("en-US"),
		"description":        strVal("Initial beta description"),
		"feedback_email":     strVal("beta@example.com"),
		"marketing_url":      strVal("https://example.com"),
		"privacy_policy_url": strVal("https://example.com/privacy"),
	})
	locID := asString(t, vals, "id")
	if locID == "" {
		t.Fatal("expected non-empty localization ID")
	}

	// Update.
	state, vals = h.updateResource(t, "apple_beta_app_localization", state, map[string]tftypes.Value{
		"app_id":             strVal("app-1"),
		"locale":             strVal("en-US"),
		"description":        strVal("Updated beta description"),
		"feedback_email":     strVal("support@example.com"),
		"marketing_url":      strVal("https://example.com/v2"),
		"privacy_policy_url": strVal("https://example.com/privacy-v2"),
	})
	if got := asString(t, vals, "description"); got != "Updated beta description" {
		t.Errorf("updated description = %q, want Updated beta description", got)
	}

	// Import by <app_id>/<localization_id>.
	_, impVals := h.importResource(t, "apple_beta_app_localization", "app-1/"+locID)
	if got := asString(t, impVals, "feedback_email"); got != "support@example.com" {
		t.Errorf("imported feedback_email = %q, want support@example.com", got)
	}

	// Delete.
	h.deleteResource(t, "apple_beta_app_localization", state)
	if _, exists := mock.LoadState(t).BetaAppLocalizations[locID]; exists {
		t.Errorf("localization %q still exists after delete", locID)
	}
}

func TestAppMetadataResourceLifecycle(t *testing.T) {
	t.Parallel()

	mock := newMockASC(t, mockASCState{
		Apps: map[string]*mockApp{
			"app-42": {
				ID:            "app-42",
				Name:          "Facet",
				BundleID:      "com.example.facet",
				SKU:           "FACET-001",
				PrimaryLocale: "en-US",
			},
		},
	})
	h := newProtoHarness(t)
	h.configureAPIKey(t, mock.BinaryPath())

	// Adopt/create metadata on existing app.
	state, vals := h.createResource(t, "apple_app_metadata", map[string]tftypes.Value{
		"app_id":           strVal("app-42"),
		"locale":           strVal("en-US"),
		"primary_locale":   strVal("en-GB"),
		"description":      strVal("Task management for power users"),
		"keywords":         strVal("tasks,notes,sync"),
		"support_url":      strVal("https://example.com/support"),
		"marketing_url":    strVal("https://example.com"),
		"promotional_text": strVal("Now with sync"),
		"whats_new":        strVal("Initial release"),
	})
	if got := asString(t, vals, "id"); got != "app-42" {
		t.Errorf("id = %q, want app-42", got)
	}
	if got := asString(t, vals, "primary_locale"); got != "en-GB" {
		t.Errorf("primary_locale = %q, want en-GB", got)
	}

	// Update.
	state, vals = h.updateResource(t, "apple_app_metadata", state, map[string]tftypes.Value{
		"app_id":           strVal("app-42"),
		"locale":           strVal("en-US"),
		"primary_locale":   strVal("en-US"),
		"description":      strVal("Updated app description"),
		"keywords":         strVal("tasks,notes,obsidian"),
		"support_url":      strVal("https://example.com/help"),
		"marketing_url":    strVal("https://example.com"),
		"promotional_text": strVal("Faster sync"),
		"whats_new":        strVal("Bug fixes"),
	})
	if got := asString(t, vals, "description"); got != "Updated app description" {
		t.Errorf("updated description = %q, want Updated app description", got)
	}
	if got := asString(t, vals, "primary_locale"); got != "en-US" {
		t.Errorf("updated primary_locale = %q, want en-US", got)
	}

	// Import by <app_id>/<locale>.
	_, impVals := h.importResource(t, "apple_app_metadata", "app-42/en-US")
	if got := asString(t, impVals, "keywords"); got != "tasks,notes,obsidian" {
		t.Errorf("imported keywords = %q, want tasks,notes,obsidian", got)
	}

	// Forget-on-delete: warns and leaves app + metadata intact in App Store Connect.
	deleteDiags := h.deleteResource(t, "apple_app_metadata", state)
	if !hasDiagContaining(deleteDiags, tfprotov6.DiagnosticSeverityWarning, "never deleted") {
		t.Errorf("expected forget-on-delete warning diagnostic, got %+v", deleteDiags)
	}
	afterDelete := mock.LoadState(t)
	if _, exists := afterDelete.Apps["app-42"]; !exists {
		t.Error("app-42 was unexpectedly deleted from mock ASC")
	}
	if afterDelete.AppMetadata["app-42"]["en-US"] == nil {
		t.Error("app-42 en-US metadata was unexpectedly deleted from mock ASC")
	}
}

func TestWebhookResourceLifecycle(t *testing.T) {
	t.Parallel()

	mock := newMockASC(t, mockASCState{})
	h := newProtoHarness(t)
	h.configureAPIKey(t, mock.BinaryPath())

	// Create.
	state, vals := h.createResource(t, "apple_webhook", map[string]tftypes.Value{
		"app_id":  strVal("app-1"),
		"name":    strVal("Build Events"),
		"url":     strVal("https://hooks.example.com/asc"),
		"secret":  strVal("super-secret-signing-key"),
		"events":  strListVal("BUILD_UPLOAD_STATE_UPDATED", "BETA_FEEDBACK_CRASH_SUBMISSION_CREATED"),
		"enabled": boolVal(true),
	})
	whID := asString(t, vals, "id")
	if whID == "" {
		t.Fatal("expected non-empty webhook ID")
	}
	if got := asString(t, vals, "secret"); got != "super-secret-signing-key" {
		t.Errorf("secret after create = %q, want super-secret-signing-key", got)
	}

	// Read must preserve write-only secret in state even though ASC API does not return it.
	state, readVals, removed := h.readResource(t, "apple_webhook", state)
	if removed {
		t.Fatal("webhook unexpectedly removed on Read")
	}
	if got := asString(t, readVals, "secret"); got != "super-secret-signing-key" {
		t.Errorf("secret after Read = %q, want super-secret-signing-key", got)
	}

	// Update name, events, enabled, and secret.
	state, vals = h.updateResource(t, "apple_webhook", state, map[string]tftypes.Value{
		"app_id":  strVal("app-1"),
		"name":    strVal("Build Events v2"),
		"url":     strVal("https://hooks.example.com/asc/v2"),
		"secret":  strVal("rotated-secret-key"),
		"events":  strListVal("APP_STORE_VERSION_APP_VERSION_STATE_UPDATED"),
		"enabled": boolVal(false),
	})
	if got := asString(t, vals, "secret"); got != "rotated-secret-key" {
		t.Errorf("secret after update = %q, want rotated-secret-key", got)
	}
	if got := asString(t, vals, "name"); got != "Build Events v2" {
		t.Errorf("name after update = %q, want Build Events v2", got)
	}
	if asBool(t, vals, "enabled") {
		t.Error("enabled after update = true, want false")
	}
	gotEvents := asStringList(t, vals, "events")
	wantEvents := []string{"APP_STORE_VERSION_APP_VERSION_STATE_UPDATED"}
	if !slices.Equal(gotEvents, wantEvents) {
		t.Errorf("events = %v, want %v", gotEvents, wantEvents)
	}
	if mockSecret := mock.LoadState(t).Webhooks[whID].Secret; mockSecret != "rotated-secret-key" {
		t.Errorf("mock webhook secret = %q, want rotated-secret-key", mockSecret)
	}

	// Import by <app_id>/<webhook_id>.
	_, impVals := h.importResource(t, "apple_webhook", "app-1/"+whID)
	if got := asString(t, impVals, "name"); got != "Build Events v2" {
		t.Errorf("imported webhook name = %q, want Build Events v2", got)
	}
	if got := asString(t, impVals, "url"); got != "https://hooks.example.com/asc/v2" {
		t.Errorf("imported webhook url = %q, want https://hooks.example.com/asc/v2", got)
	}

	// Delete.
	h.deleteResource(t, "apple_webhook", state)
	if _, exists := mock.LoadState(t).Webhooks[whID]; exists {
		t.Errorf("webhook %q still exists after delete", whID)
	}
}

func TestInventoryDataSources(t *testing.T) {
	t.Parallel()

	futureExpiry := time.Now().UTC().Add(30*24*time.Hour + 2*time.Hour).Format(time.RFC3339)

	mock := newMockASC(t, mockASCState{
		Apps: map[string]*mockApp{
			"app-1": {
				ID:            "app-1",
				Name:          "Facet",
				BundleID:      "com.example.facet",
				SKU:           "FACET-SKU",
				PrimaryLocale: "en-US",
			},
		},
		CIProducts: []mockCIProduct{
			{
				ID:                  "prod-1",
				AppID:               "app-1",
				BundleID:            "com.example.facet",
				Name:                "Facet CI",
				ProductType:         "APP",
				PrimaryRepositoryID: "repo-99",
			},
		},
		Certificates: []mockCertificate{
			{
				ID:              "cert-1",
				Name:            "Apple Distribution",
				CertificateType: "IOS_DISTRIBUTION",
				SerialNumber:    "ABC123",
				ExpirationDate:  futureExpiry,
				DisplayName:     "Distribution: Example",
			},
			{
				ID:              "cert-2",
				Name:            "Developer ID",
				CertificateType: "DEVELOPER_ID_APPLICATION",
				SerialNumber:    "DEF456",
				ExpirationDate:  "not-a-timestamp",
				DisplayName:     "Developer ID: Example",
			},
		},
		Profiles: []mockProfile{
			{
				ID:             "prof-1",
				Name:           "Facet AppStore",
				ProfileType:    "IOS_APP_STORE",
				ProfileState:   "ACTIVE",
				UUID:           "1111-2222",
				ExpirationDate: futureExpiry,
				BundleID:       "bid-1",
			},
			{
				ID:             "prof-2",
				Name:           "Facet Mac Direct",
				ProfileType:    "MAC_APP_DIRECT",
				ProfileState:   "ACTIVE",
				UUID:           "3333-4444",
				ExpirationDate: futureExpiry,
				BundleID:       "bid-2",
			},
		},
		Devices: []mockDevice{
			{
				ID:       "dev-1",
				Name:     "Jerred iPhone",
				UDID:     "00008130-001122334455",
				Platform: "IOS",
				Status:   "ENABLED",
				Model:    "iPhone16,1",
			},
		},
	})

	h := newProtoHarness(t)
	h.configureAPIKey(t, mock.BinaryPath())

	t.Run("apple_app", func(t *testing.T) {
		t.Parallel()
		vals := h.readDataSource(t, "apple_app", map[string]tftypes.Value{
			"bundle_id": strVal("com.example.facet"),
		})
		if got := asString(t, vals, "id"); got != "app-1" {
			t.Errorf("id = %q, want app-1", got)
		}
		if got := asString(t, vals, "name"); got != "Facet" {
			t.Errorf("name = %q, want Facet", got)
		}
		if got := asString(t, vals, "sku"); got != "FACET-SKU" {
			t.Errorf("sku = %q, want FACET-SKU", got)
		}
		if got := asString(t, vals, "primary_locale"); got != "en-US" {
			t.Errorf("primary_locale = %q, want en-US", got)
		}
	})

	t.Run("apple_ci_product", func(t *testing.T) {
		t.Parallel()
		vals := h.readDataSource(t, "apple_ci_product", map[string]tftypes.Value{
			"app": strVal("com.example.facet"),
		})
		if got := asString(t, vals, "id"); got != "prod-1" {
			t.Errorf("id = %q, want prod-1", got)
		}
		if got := asString(t, vals, "name"); got != "Facet CI" {
			t.Errorf("name = %q, want Facet CI", got)
		}
		if got := asString(t, vals, "product_type"); got != "APP" {
			t.Errorf("product_type = %q, want APP", got)
		}
		if got := asString(t, vals, "primary_repository_id"); got != "repo-99" {
			t.Errorf("primary_repository_id = %q, want repo-99", got)
		}
	})

	t.Run("apple_certificates", func(t *testing.T) {
		t.Parallel()
		all := h.readDataSource(t, "apple_certificates", nil)
		certs := asObjectList(t, all, "certificates")
		if len(certs) != 2 {
			t.Fatalf("len(certificates) = %d, want 2", len(certs))
		}
		if days := asInt64(t, certs[0], "days_until_expiry"); days != 30 {
			t.Errorf("certs[0].days_until_expiry = %d, want 30", days)
		}
		if days := asInt64(t, certs[1], "days_until_expiry"); days != 0 {
			t.Errorf("certs[1].days_until_expiry = %d, want 0 for unparseable timestamp", days)
		}

		filtered := h.readDataSource(t, "apple_certificates", map[string]tftypes.Value{
			"certificate_type": strVal("IOS_DISTRIBUTION"),
		})
		filteredCerts := asObjectList(t, filtered, "certificates")
		if len(filteredCerts) != 1 || asString(t, filteredCerts[0], "id") != "cert-1" {
			t.Errorf("filtered certificates = %+v, want only cert-1", filteredCerts)
		}
	})

	t.Run("apple_profiles", func(t *testing.T) {
		t.Parallel()
		all := h.readDataSource(t, "apple_profiles", nil)
		profiles := asObjectList(t, all, "profiles")
		if len(profiles) != 2 {
			t.Fatalf("len(profiles) = %d, want 2", len(profiles))
		}
		if got := asString(t, profiles[0], "bundle_id"); got != "bid-1" {
			t.Errorf("profiles[0].bundle_id = %q, want bid-1", got)
		}

		filtered := h.readDataSource(t, "apple_profiles", map[string]tftypes.Value{
			"profile_type": strVal("MAC_APP_DIRECT"),
		})
		filteredProfiles := asObjectList(t, filtered, "profiles")
		if len(filteredProfiles) != 1 || asString(t, filteredProfiles[0], "id") != "prof-2" {
			t.Errorf("filtered profiles = %+v, want only prof-2", filteredProfiles)
		}
	})

	t.Run("apple_devices", func(t *testing.T) {
		t.Parallel()
		vals := h.readDataSource(t, "apple_devices", nil)
		devices := asObjectList(t, vals, "devices")
		if len(devices) != 1 {
			t.Fatalf("len(devices) = %d, want 1", len(devices))
		}
		if got := asString(t, devices[0], "udid"); got != "00008130-001122334455" {
			t.Errorf("devices[0].udid = %q, want 00008130-001122334455", got)
		}
		if got := asString(t, devices[0], "model"); got != "iPhone16,1" {
			t.Errorf("devices[0].model = %q, want iPhone16,1", got)
		}
	})
}

func TestAccOfficialBundleIDAndAppDataSource(t *testing.T) {
	t.Parallel()

	mock := newMockASC(t, mockASCState{
		Apps: map[string]*mockApp{
			"app-1": {
				ID:            "app-1",
				Name:          "Facet",
				BundleID:      "com.example.facet",
				SKU:           "FACET-SKU",
				PrimaryLocale: "en-US",
			},
		},
	})

	providerCfg := fmt.Sprintf(`
provider "apple" {
  auth_mode   = "api_key"
  team_id     = "TEAM123456"
  asc_binary  = %q
  issuer_id   = "00000000-0000-0000-0000-000000000001"
  key_id      = "KEYID12345"
  private_key = "-----BEGIN PRIVATE KEY-----\nTEST\n-----END PRIVATE KEY-----"
}
`, mock.BinaryPath())

	resource.Test(t, resource.TestCase{
		ProtoV6ProviderFactories: TestAccProtoV6ProviderFactories,
		Steps: []resource.TestStep{
			{
				Config: providerCfg + `
resource "apple_bundle_id" "test" {
  identifier = "com.example.acc"
  name       = "Acc App"
  platform   = "IOS"
}

data "apple_app" "facet" {
  bundle_id = "com.example.facet"
}
`,
				Check: resource.ComposeAggregateTestCheckFunc(
					resource.TestCheckResourceAttr("apple_bundle_id.test", "identifier", "com.example.acc"),
					resource.TestCheckResourceAttr("apple_bundle_id.test", "name", "Acc App"),
					resource.TestCheckResourceAttr("data.apple_app.facet", "id", "app-1"),
					resource.TestCheckResourceAttr("data.apple_app.facet", "name", "Facet"),
				),
			},
			{
				ResourceName:      "apple_bundle_id.test",
				ImportState:       true,
				ImportStateId:     "com.example.acc",
				ImportStateVerify: true,
			},
		},
	})
}
