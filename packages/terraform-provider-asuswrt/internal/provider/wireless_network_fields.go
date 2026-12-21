package provider

import (
	"fmt"
	"strconv"
	"strings"

	"github.com/hashicorp/terraform-plugin-framework/resource/schema"
	"github.com/hashicorp/terraform-plugin-framework/schema/validator"
	"github.com/hashicorp/terraform-plugin-framework/types"

	"github.com/shepherdjerred/monorepo/packages/terraform-provider-asuswrt/internal/client"
)

func wirelessIDAndPrefix(band int64, subunit types.Int64) (id, prefix string) {
	if !subunit.IsNull() && !subunit.IsUnknown() {
		id = fmt.Sprintf("wl%d.%d", band, subunit.ValueInt64())

		return id, id + "_"
	}

	id = fmt.Sprintf("wl%d", band)

	return id, id + "_"
}

// parseWirelessImportID parses "0" (root radio) or "0.1" (virtual interface).
func parseWirelessImportID(raw string) (band int64, subunit types.Int64, err error) {
	trimmed := strings.TrimSpace(raw)
	bandStr, subStr, hasSub := strings.Cut(trimmed, ".")

	band, err = strconv.ParseInt(bandStr, 10, 64)
	if err != nil {
		return 0, types.Int64Null(), fmt.Errorf("wireless import ID must be a band index or band.subunit (e.g. 0, 1, 0.1); got %q", raw)
	}

	if band < 0 {
		return 0, types.Int64Null(), fmt.Errorf("wireless band index cannot be negative; got %d", band)
	}

	if !hasSub {
		return band, types.Int64Null(), nil
	}

	sub, err := strconv.ParseInt(subStr, 10, 64)
	if err != nil || sub < 1 || sub > 7 {
		return 0, types.Int64Null(), fmt.Errorf("wireless subunit must be between 1 and 7; got %q", subStr)
	}

	return band, types.Int64Value(sub), nil
}

func wirelessExtraSchemaAttributes() map[string]schema.Attribute {
	return map[string]schema.Attribute{
		"enabled": schema.BoolAttribute{
			Description: "Enable the radio or interface (NVRAM: wl{prefix}radio).",
			Optional:    true,
			Computed:    true,
		},
		"bss_enabled": schema.BoolAttribute{
			Description: "Enable a virtual/SDN BSS interface such as wl0.1 (NVRAM: wl{band}.{subunit}_bss_enabled).",
			Optional:    true,
			Computed:    true,
		},
		"mfp": schema.Int64Attribute{
			Description: "Protected Management Frames (802.11w, NVRAM: wl{prefix}mfp): 0 = disabled, 1 = capable, 2 = required.",
			Optional:    true,
			Computed:    true,
			Validators:  []validator.Int64{int64RangeValidator{min: 0, max: 2, summary: "Invalid wireless MFP mode"}},
		},
		"ap_isolate": schema.BoolAttribute{
			Description: "Isolate wireless clients from each other (NVRAM: wl{prefix}ap_isolate).",
			Optional:    true,
			Computed:    true,
		},
		"lan_access": schema.StringAttribute{
			Description: "Guest/virtual interface LAN access policy (NVRAM: wl{prefix}lanaccess): on or off.",
			Optional:    true,
			Computed:    true,
			Validators: []validator.String{
				stringOneOfValidator{allowed: []string{"on", "off"}, summary: "Invalid wireless lan_access value"},
			},
		},
		"wifi6_enabled": schema.BoolAttribute{
			Description: "Enable 802.11ax / Wi-Fi 6 mode on this radio (NVRAM: wl{prefix}11ax).",
			Optional:    true,
			Computed:    true,
		},
		"wifi7_enabled": schema.BoolAttribute{
			Description: "Enable 802.11be / Wi-Fi 7 mode on this radio (NVRAM: wl{prefix}11be).",
			Optional:    true,
			Computed:    true,
		},
		"bandwidth_160": schema.BoolAttribute{
			Description: "Allow 160 MHz channel width on this radio (NVRAM: wl{prefix}bw_160).",
			Optional:    true,
			Computed:    true,
		},
		"acs_dfs": schema.BoolAttribute{
			Description: "Allow DFS channels during auto channel selection (NVRAM: wl{prefix}acs_dfs).",
			Optional:    true,
			Computed:    true,
		},
		"roaming_rssi": schema.Int64Attribute{
			Description: "Roaming assistant RSSI disconnect threshold in dBm (NVRAM: wl{prefix}user_rssi). 0 disables, e.g. -70.",
			Optional:    true,
			Computed:    true,
			Validators:  []validator.Int64{int64RangeValidator{min: -100, max: 0, summary: "Invalid roaming RSSI threshold"}},
		},
		"tx_power": schema.Int64Attribute{
			Description: "Transmit power percentage 0-100 (NVRAM: wl{prefix}txpower).",
			Optional:    true,
			Computed:    true,
			Validators:  []validator.Int64{int64RangeValidator{min: 0, max: 100, summary: "Invalid transmit power percentage"}},
		},
		"country_code": schema.StringAttribute{
			Description: "Regulatory country code, e.g. US (NVRAM: wl{prefix}country_code).",
			Optional:    true,
			Computed:    true,
		},
		"beacon_interval": schema.Int64Attribute{
			Description: "Beacon interval in ms, 20-1000 (NVRAM: wl{prefix}bcn).",
			Optional:    true,
			Computed:    true,
			Validators:  []validator.Int64{int64RangeValidator{min: 20, max: 1000, summary: "Invalid beacon interval"}},
		},
		"dtim_interval": schema.Int64Attribute{
			Description: "DTIM interval, 1-255 (NVRAM: wl{prefix}dtim).",
			Optional:    true,
			Computed:    true,
			Validators:  []validator.Int64{int64RangeValidator{min: 1, max: 255, summary: "Invalid DTIM interval"}},
		},
		"beamforming": schema.BoolAttribute{
			Description: "Enable explicit beamforming (NVRAM: wl{prefix}txbf).",
			Optional:    true,
			Computed:    true,
		},
		"implicit_beamforming": schema.BoolAttribute{
			Description: "Enable universal/implicit beamforming (NVRAM: wl{prefix}itxbf).",
			Optional:    true,
			Computed:    true,
		},
		"mu_mimo": schema.BoolAttribute{
			Description: "Enable Multi-User MIMO (NVRAM: wl{prefix}mumimo).",
			Optional:    true,
			Computed:    true,
		},
		"mbo_enabled": schema.BoolAttribute{
			Description: "Enable Agile Multiband / MBO (NVRAM: wl{prefix}mbo_enable).",
			Optional:    true,
			Computed:    true,
		},
		"mac_filter_mode": schema.StringAttribute{
			Description: "MAC filter mode (NVRAM: wl{prefix}macmode): disabled, allow, or deny.",
			Optional:    true,
			Computed:    true,
			Validators: []validator.String{
				stringOneOfValidator{allowed: []string{"disabled", "allow", "deny"}, summary: "Invalid MAC filter mode"},
			},
		},
	}
}

func buildWirelessExtraBindings(prefix string, model, cfg *wirelessNetworkResourceModel) []nvramFieldBinding {
	return []nvramFieldBinding{
		boolField(&model.Enabled, cfg.Enabled, prefix+"radio", client.ServiceWireless),
		boolField(&model.BSSEnabled, cfg.BSSEnabled, prefix+"bss_enabled", client.ServiceWireless),
		intField(&model.MFP, cfg.MFP, prefix+"mfp", client.ServiceWireless),
		boolField(&model.APIsolate, cfg.APIsolate, prefix+"ap_isolate", client.ServiceWireless),
		strField(&model.LANAccess, cfg.LANAccess, prefix+"lanaccess", client.ServiceWireless),
		boolField(&model.WiFi6Enabled, cfg.WiFi6Enabled, prefix+"11ax", client.ServiceWireless),
		boolField(&model.WiFi7Enabled, cfg.WiFi7Enabled, prefix+"11be", client.ServiceWireless),
		boolField(&model.Bandwidth160, cfg.Bandwidth160, prefix+"bw_160", client.ServiceWireless),
		boolField(&model.ACSDFS, cfg.ACSDFS, prefix+"acs_dfs", client.ServiceWireless),
		intField(&model.RoamingRSSI, cfg.RoamingRSSI, prefix+"user_rssi", client.ServiceWireless),
		intField(&model.TxPower, cfg.TxPower, prefix+"txpower", client.ServiceWireless),
		strField(&model.CountryCode, cfg.CountryCode, prefix+"country_code", client.ServiceWireless),
		intField(&model.BeaconInterval, cfg.BeaconInterval, prefix+"bcn", client.ServiceWireless),
		intField(&model.DTIMInterval, cfg.DTIMInterval, prefix+"dtim", client.ServiceWireless),
		boolField(&model.Beamforming, cfg.Beamforming, prefix+"txbf", client.ServiceWireless),
		boolField(&model.ImplicitBeamforming, cfg.ImplicitBeamforming, prefix+"itxbf", client.ServiceWireless),
		boolField(&model.MUMIMO, cfg.MUMIMO, prefix+"mumimo", client.ServiceWireless),
		boolField(&model.MBOEnabled, cfg.MBOEnabled, prefix+"mbo_enable", client.ServiceWireless),
		strField(&model.MACFilterMode, cfg.MACFilterMode, prefix+"macmode", client.ServiceWireless),
	}
}

func setConfiguredWirelessExtraValues(
	values map[string]string,
	prefix string,
	plan, config *wirelessNetworkResourceModel,
) {
	bindings := buildWirelessExtraBindings(prefix, plan, config)
	for i := range bindings {
		b := &bindings[i]
		if !b.configured {
			continue
		}

		if encoded, ok := b.encodePlanned(); ok {
			values[b.nvramKey] = encoded
		}
	}
}

func readWirelessExtraValues(
	result map[string]string,
	prefix string,
	model *wirelessNetworkResourceModel,
) error {
	bindings := buildWirelessExtraBindings(prefix, model, model)
	for i := range bindings {
		if err := bindings[i].readFrom(result); err != nil {
			return err
		}
	}

	return nil
}
