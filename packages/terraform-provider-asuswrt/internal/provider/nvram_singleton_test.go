package provider

import (
	"reflect"
	"testing"

	"github.com/hashicorp/terraform-plugin-framework/path"
	"github.com/hashicorp/terraform-plugin-framework/schema/validator"
	"github.com/hashicorp/terraform-plugin-framework/types"

	"github.com/shepherdjerred/monorepo/packages/terraform-provider-asuswrt/internal/client"
)

func TestCollectBindingChanges(t *testing.T) {
	t.Parallel()

	t.Run("update skips unconfigured and matching fields", func(t *testing.T) {
		t.Parallel()

		mtu := types.Int64Value(1480)
		svc := types.StringValue("6rd")
		fw := types.BoolValue(true)

		bindings := []nvramFieldBinding{
			strField(&svc, types.StringNull(), "ipv6_service", client.ServiceNet),
			intField(&mtu, types.Int64Value(1480), "ipv6_tun_mtu", client.ServiceNet),
			boolField(&fw, types.BoolValue(true), "ipv6_fw_enable", client.ServiceFirewall),
		}
		live := map[string]string{
			"ipv6_service":   "disabled",
			"ipv6_tun_mtu":   "1280",
			"ipv6_fw_enable": "1",
		}

		values, services := collectBindingChanges(bindings, live, true)
		wantValues := map[string]string{"ipv6_tun_mtu": "1480"}
		wantServices := []string{client.ServiceNet}

		if !reflect.DeepEqual(values, wantValues) {
			t.Errorf("values = %v, want %v", values, wantValues)
		}
		if !reflect.DeepEqual(services, wantServices) {
			t.Errorf("services = %v, want %v", services, wantServices)
		}
	})

	t.Run("create writes known fields and deduplicates services", func(t *testing.T) {
		t.Parallel()

		mtu := types.Int64Value(1480)
		ttl := types.Int64Value(255)
		unknown := types.StringUnknown()

		bindings := []nvramFieldBinding{
			intField(&mtu, types.Int64Value(1480), "ipv6_tun_mtu", client.ServiceNet),
			intField(&ttl, types.Int64Value(255), "ipv6_tun_ttl", client.ServiceNet),
			strField(&unknown, types.StringNull(), "ipv6_dns1", client.ServiceNet),
		}

		values, services := collectBindingChanges(bindings, nil, false)
		wantValues := map[string]string{"ipv6_tun_mtu": "1480", "ipv6_tun_ttl": "255"}
		wantServices := []string{client.ServiceNet}

		if !reflect.DeepEqual(values, wantValues) {
			t.Errorf("values = %v, want %v", values, wantValues)
		}
		if !reflect.DeepEqual(services, wantServices) {
			t.Errorf("services = %v, want %v", services, wantServices)
		}
	})
}

func TestParseWirelessImportID(t *testing.T) {
	t.Parallel()

	tests := []struct {
		raw     string
		band    int64
		sub     types.Int64
		wantErr bool
	}{
		{"0", 0, types.Int64Null(), false},
		{"1", 1, types.Int64Null(), false},
		{"0.1", 0, types.Int64Value(1), false},
		{"1.7", 1, types.Int64Value(7), false},
		{"-1", 0, types.Int64Null(), true},
		{"0.0", 0, types.Int64Null(), true},
		{"0.8", 0, types.Int64Null(), true},
		{"abc", 0, types.Int64Null(), true},
	}

	for _, tt := range tests {
		t.Run(tt.raw, func(t *testing.T) {
			t.Parallel()

			band, sub, err := parseWirelessImportID(tt.raw)
			if tt.wantErr {
				if err == nil {
					t.Fatalf("parseWirelessImportID(%q) succeeded (%d, %v), want error", tt.raw, band, sub)
				}
				return
			}
			if err != nil {
				t.Fatalf("parseWirelessImportID(%q) unexpected error: %v", tt.raw, err)
			}
			if band != tt.band || !sub.Equal(tt.sub) {
				t.Errorf("got (%d, %v), want (%d, %v)", band, sub, tt.band, tt.sub)
			}
		})
	}
}

func TestCustomValidators(t *testing.T) {
	t.Parallel()

	t.Run("ipv4Validator", func(t *testing.T) {
		t.Parallel()

		for _, tc := range []struct {
			val        string
			allowEmpty bool
			wantErr    bool
		}{
			{"192.168.1.1", false, false},
			{"205.171.2.64", false, false},
			{"2602::", false, true},
			{"", false, true},
			{"", true, false},
			{"bad", true, true},
		} {
			resp := &validator.StringResponse{}
			ipv4Validator{allowEmpty: tc.allowEmpty}.ValidateString(
				t.Context(),
				validator.StringRequest{Path: path.Root("ip"), ConfigValue: types.StringValue(tc.val)},
				resp,
			)
			if resp.Diagnostics.HasError() != tc.wantErr {
				t.Errorf("ipv4(%q, allowEmpty=%v) err=%v, want %v", tc.val, tc.allowEmpty, resp.Diagnostics.HasError(), tc.wantErr)
			}
		}
	})

	t.Run("ipv6Validator", func(t *testing.T) {
		t.Parallel()

		for _, tc := range []struct {
			val        string
			allowEmpty bool
			wantErr    bool
		}{
			{"2602::", false, false},
			{"2606:4700:4700::1111", false, false},
			{"192.168.1.1", false, true},
			{"", false, true},
			{"", true, false},
		} {
			resp := &validator.StringResponse{}
			ipv6Validator{allowEmpty: tc.allowEmpty}.ValidateString(
				t.Context(),
				validator.StringRequest{Path: path.Root("ip6"), ConfigValue: types.StringValue(tc.val)},
				resp,
			)
			if resp.Diagnostics.HasError() != tc.wantErr {
				t.Errorf("ipv6(%q, allowEmpty=%v) err=%v, want %v", tc.val, tc.allowEmpty, resp.Diagnostics.HasError(), tc.wantErr)
			}
		}
	})

	t.Run("tunnelMTUValidator", func(t *testing.T) {
		t.Parallel()

		for _, tc := range []struct {
			val     int64
			wantErr bool
		}{
			{0, false},
			{1280, false},
			{1480, false},
			{1500, false},
			{1279, true},
			{1501, true},
			{-1, true},
		} {
			resp := &validator.Int64Response{}
			tunnelMTUValidator{}.ValidateInt64(
				t.Context(),
				validator.Int64Request{Path: path.Root("tunnel_mtu"), ConfigValue: types.Int64Value(tc.val)},
				resp,
			)
			if resp.Diagnostics.HasError() != tc.wantErr {
				t.Errorf("tunnelMTU(%d) err=%v, want %v", tc.val, resp.Diagnostics.HasError(), tc.wantErr)
			}
		}
	})
}
