package provider

import (
	"context"
	"fmt"
	"regexp"
	"strconv"

	"github.com/hashicorp/terraform-plugin-framework/diag"
	"github.com/hashicorp/terraform-plugin-framework/path"
	"github.com/hashicorp/terraform-plugin-framework/resource"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/int64planmodifier"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/planmodifier"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/stringplanmodifier"
	"github.com/hashicorp/terraform-plugin-framework/schema/validator"
	"github.com/hashicorp/terraform-plugin-framework/types"

	"github.com/shepherdjerred/monorepo/packages/terraform-provider-asuswrt/internal/client"
)

var (
	_ resource.Resource                = &wirelessNetworkResource{}
	_ resource.ResourceWithConfigure   = &wirelessNetworkResource{}
	_ resource.ResourceWithImportState = &wirelessNetworkResource{}
)

type wirelessNetworkResource struct {
	client *client.Client
}

type wirelessNetworkResourceModel struct {
	ID                  types.String `tfsdk:"id"`
	Band                types.Int64  `tfsdk:"band"`
	Subunit             types.Int64  `tfsdk:"subunit"`
	SSID                types.String `tfsdk:"ssid"`
	AuthMode            types.String `tfsdk:"auth_mode"`
	Crypto              types.String `tfsdk:"crypto"`
	WPAPassphrase       types.String `tfsdk:"wpa_passphrase"`
	Channel             types.Int64  `tfsdk:"channel"`
	Bandwidth           types.Int64  `tfsdk:"bandwidth"`
	Hidden              types.Bool   `tfsdk:"hidden"`
	Enabled             types.Bool   `tfsdk:"enabled"`
	BSSEnabled          types.Bool   `tfsdk:"bss_enabled"`
	MFP                 types.Int64  `tfsdk:"mfp"`
	APIsolate           types.Bool   `tfsdk:"ap_isolate"`
	LANAccess           types.String `tfsdk:"lan_access"`
	WiFi6Enabled        types.Bool   `tfsdk:"wifi6_enabled"`
	WiFi7Enabled        types.Bool   `tfsdk:"wifi7_enabled"`
	Bandwidth160        types.Bool   `tfsdk:"bandwidth_160"`
	ACSDFS              types.Bool   `tfsdk:"acs_dfs"`
	RoamingRSSI         types.Int64  `tfsdk:"roaming_rssi"`
	TxPower             types.Int64  `tfsdk:"tx_power"`
	CountryCode         types.String `tfsdk:"country_code"`
	BeaconInterval      types.Int64  `tfsdk:"beacon_interval"`
	DTIMInterval        types.Int64  `tfsdk:"dtim_interval"`
	Beamforming         types.Bool   `tfsdk:"beamforming"`
	ImplicitBeamforming types.Bool   `tfsdk:"implicit_beamforming"`
	MUMIMO              types.Bool   `tfsdk:"mu_mimo"`
	MBOEnabled          types.Bool   `tfsdk:"mbo_enabled"`
	MACFilterMode       types.String `tfsdk:"mac_filter_mode"`
}

// NewWirelessNetworkResource returns a new wireless network resource.
func NewWirelessNetworkResource() resource.Resource {
	return &wirelessNetworkResource{}
}

func (r *wirelessNetworkResource) Metadata(_ context.Context, req resource.MetadataRequest, resp *resource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_wireless_network"
}

func (r *wirelessNetworkResource) Schema(_ context.Context, _ resource.SchemaRequest, resp *resource.SchemaResponse) {
	attrs := map[string]schema.Attribute{
		"id": schema.StringAttribute{
			Description: "Resource identifier (wl{band} or wl{band}.{subunit}).",
			Computed:    true,
			PlanModifiers: []planmodifier.String{
				stringplanmodifier.UseStateForUnknown(),
			},
		},
		"band": schema.Int64Attribute{
			Description: "Radio band index: 0 = 2.4GHz, 1 = 5GHz. Upper bound covers tri- and quad-band routers (wl0-wl3).",
			Required:    true,
			PlanModifiers: []planmodifier.Int64{
				int64planmodifier.RequiresReplace(),
			},
			Validators: []validator.Int64{
				int64RangeValidator{min: 0, max: 3, summary: "Invalid wireless band"},
			},
		},
		"subunit": schema.Int64Attribute{
			Description: "Optional virtual interface subunit index (1-7) for guest or Merlin 3006 SDN fronthaul interfaces (e.g. 1 for wl0.1/wl1.1). Omit for the primary band radio.",
			Optional:    true,
			PlanModifiers: []planmodifier.Int64{
				int64planmodifier.RequiresReplace(),
			},
			Validators: []validator.Int64{
				int64RangeValidator{min: 1, max: 7, summary: "Invalid wireless subunit"},
			},
		},
		"ssid": schema.StringAttribute{
			Description: "Wireless network name. Optional so root-radio resources on SDN APs can manage radio settings without touching a backhaul SSID.",
			Optional:    true,
			Computed:    true,
		},
		"auth_mode": schema.StringAttribute{
			Description: "Authentication mode: open, psk, psk2, pskpsk2, sae, psk2sae, wpa2, owe.",
			Optional:    true,
			Computed:    true,
		},
		"crypto": schema.StringAttribute{
			Description: "Encryption type: aes, tkip+aes, aes+gcmp256.",
			Optional:    true,
			Computed:    true,
		},
		"wpa_passphrase": schema.StringAttribute{
			Description: "WPA pre-shared key. Write-only: never read back from the router, so it is not populated on import. Omit it from tracked config to keep plans clean.",
			Optional:    true,
			Sensitive:   true,
		},
		"channel": schema.Int64Attribute{
			Description: "Channel number. 0 = auto. Bounded to what a chanspec can express and this provider can read back.",
			Optional:    true,
			Computed:    true,
			Validators: []validator.Int64{
				int64RangeValidator{min: 0, max: 999, summary: "Invalid wireless channel"},
			},
		},
		"bandwidth": schema.Int64Attribute{
			Description: "Channel bandwidth: 0=auto, 1=20MHz, 2=40MHz, 3/4=80MHz, 5=160MHz.",
			Optional:    true,
			Computed:    true,
			Validators:  []validator.Int64{bandwidthValidator{}},
		},
		"hidden": schema.BoolAttribute{
			Description: "Hide SSID from broadcast.",
			Optional:    true,
			Computed:    true,
		},
	}

	for k, v := range wirelessExtraSchemaAttributes() {
		attrs[k] = v
	}

	resp.Schema = schema.Schema{
		Description: "Manages wireless network and radio settings for a band (wl{band}) or virtual interface (wl{band}.{subunit}).",
		Attributes:  attrs,
	}
}

func (r *wirelessNetworkResource) Configure(_ context.Context, req resource.ConfigureRequest, resp *resource.ConfigureResponse) {
	if req.ProviderData == nil {
		return
	}

	c, ok := req.ProviderData.(*client.Client)
	if !ok {
		resp.Diagnostics.AddError("Unexpected provider data type", fmt.Sprintf("Expected *client.Client, got %T", req.ProviderData))

		return
	}

	r.client = c
}

func (r *wirelessNetworkResource) Create(ctx context.Context, req resource.CreateRequest, resp *resource.CreateResponse) {
	var plan wirelessNetworkResourceModel

	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}

	// The config (null for every attribute the user omitted) gates which
	// Optional+Computed attributes are written; the plan values are Computed and
	// would be non-null after refresh even when unconfigured. See applyWireless.
	var config wirelessNetworkResourceModel

	resp.Diagnostics.Append(req.Config.Get(ctx, &config)...)
	if resp.Diagnostics.HasError() {
		return
	}

	id, prefix := wirelessIDAndPrefix(plan.Band.ValueInt64(), plan.Subunit)
	plan.ID = types.StringValue(id)

	if err := r.applyWireless(ctx, prefix, &plan, &config); err != nil {
		resp.Diagnostics.AddError("Failed to configure wireless", err.Error())

		return
	}

	// Optional+Computed attributes the config omitted are still Unknown after
	// applyWireless. Terraform requires every attribute to be known after
	// apply, so read the router back to resolve them to their real (or null)
	// value.
	resp.Diagnostics.Append(r.readWireless(ctx, prefix, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}

	resp.Diagnostics.Append(resp.State.Set(ctx, &plan)...)
}

func (r *wirelessNetworkResource) Read(ctx context.Context, req resource.ReadRequest, resp *resource.ReadResponse) {
	var state wirelessNetworkResourceModel

	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	_, prefix := wirelessIDAndPrefix(state.Band.ValueInt64(), state.Subunit)

	resp.Diagnostics.Append(r.readWireless(ctx, prefix, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
}

func (r *wirelessNetworkResource) Update(ctx context.Context, req resource.UpdateRequest, resp *resource.UpdateResponse) {
	var plan wirelessNetworkResourceModel

	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}

	// The config (null for every attribute the user omitted) gates which
	// Optional+Computed attributes are written, so an update that changes only
	// e.g. ssid does not rewrite the channel, crypto, or hidden flag from the
	// Computed-refreshed plan values. See applyWireless.
	var config wirelessNetworkResourceModel

	resp.Diagnostics.Append(req.Config.Get(ctx, &config)...)
	if resp.Diagnostics.HasError() {
		return
	}

	id, prefix := wirelessIDAndPrefix(plan.Band.ValueInt64(), plan.Subunit)
	plan.ID = types.StringValue(id)

	if err := r.applyWireless(ctx, prefix, &plan, &config); err != nil {
		resp.Diagnostics.AddError("Failed to configure wireless", err.Error())

		return
	}

	resp.Diagnostics.Append(r.readWireless(ctx, prefix, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}

	resp.Diagnostics.Append(resp.State.Set(ctx, &plan)...)
}

// readWireless populates model from the router's current NVRAM values for the
// given interface prefix (wl{band}_ or wl{band}.{subunit}_). WPA passphrase is
// write-only; it is never read back to avoid state drift.
func (r *wirelessNetworkResource) readWireless(ctx context.Context, prefix string, model *wirelessNetworkResourceModel) diag.Diagnostics {
	var diags diag.Diagnostics

	extraKeys := bindingKeys(buildWirelessExtraBindings(prefix, model, model))
	keys := make([]string, 0, 7+len(extraKeys))
	keys = append(keys,
		prefix+"ssid",
		prefix+"auth_mode_x",
		prefix+"crypto",
		prefix+"wpa_psk",
		prefix+"chanspec",
		prefix+"bw",
		prefix+"closed",
	)
	keys = append(keys, extraKeys...)

	result, err := r.client.NvramGet(ctx, keys)
	if err != nil {
		diags.AddError("Failed to read wireless settings", err.Error())

		return diags
	}

	readOptionalString(&model.SSID, result, prefix+"ssid")
	readOptionalString(&model.AuthMode, result, prefix+"auth_mode_x")
	readOptionalString(&model.Crypto, result, prefix+"crypto")

	if err := readOptionalInt64(&model.Channel, result, prefix+"chanspec", parseChannel); err != nil {
		diags.AddError("Invalid wireless chanspec encoding", err.Error())

		return diags
	}

	if err := readOptionalInt64FromString(&model.Bandwidth, result, prefix+"bw"); err != nil {
		diags.AddError("Invalid wireless bandwidth encoding", err.Error())

		return diags
	}

	if err := readOptionalBoolFromFlag(&model.Hidden, result, prefix+"closed"); err != nil {
		diags.AddError("Invalid wireless hidden-flag encoding", err.Error())

		return diags
	}

	if err := readWirelessExtraValues(result, prefix, model); err != nil {
		diags.AddError("Invalid wireless NVRAM encoding", err.Error())

		return diags
	}

	return diags
}

func (r *wirelessNetworkResource) Delete(_ context.Context, _ resource.DeleteRequest, _ *resource.DeleteResponse) {
	// Wireless radios cannot be deleted; this is a no-op.
}

// ImportState imports a wireless band by its index ("0", "1") or a virtual
// interface by "band.subunit" ("0.1", "1.1"), after confirming the router
// actually has that interface. Read then populates the remaining attributes.
func (r *wirelessNetworkResource) ImportState(ctx context.Context, req resource.ImportStateRequest, resp *resource.ImportStateResponse) {
	band, subunit, err := parseWirelessImportID(req.ID)
	if err != nil {
		resp.Diagnostics.AddError("Invalid import ID", err.Error())

		return
	}

	id, prefix := wirelessIDAndPrefix(band, subunit)
	ssidKey := prefix + "ssid"

	ssid, err := r.client.NvramGetSingle(ctx, ssidKey)
	if err != nil {
		resp.Diagnostics.AddError("Failed to verify wireless band", fmt.Sprintf("reading %s: %s", ssidKey, err))

		return
	}

	if ssid == "" {
		resp.Diagnostics.AddError(
			"Wireless band not found",
			fmt.Sprintf(
				"The router reports no radio for band %d (%s is empty or absent). "+
					"Band 0 is 2.4GHz and band 1 is 5GHz on a dual-band router; check the index.",
				band, ssidKey,
			),
		)

		return
	}

	resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root("band"), band)...)
	if !subunit.IsNull() {
		resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root("subunit"), subunit.ValueInt64())...)
	}

	resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root("id"), id)...)
}

// applyWireless writes per-band or per-subunit wireless NVRAM. Every
// Optional+Computed attribute is gated on config rather than on the plan so
// unconfigured attributes (including backhaul SSIDs on SDN APs) are never
// rewritten.
func (r *wirelessNetworkResource) applyWireless(ctx context.Context, prefix string, plan, config *wirelessNetworkResourceModel) error {
	values := map[string]string{}

	if !config.SSID.IsNull() {
		setOptionalString(values, prefix+"ssid", plan.SSID)
	}

	if !config.AuthMode.IsNull() {
		setOptionalString(values, prefix+"auth_mode_x", plan.AuthMode)
	}

	setConfiguredWirelessValues(values, prefix, plan, config)
	setConfiguredWirelessExtraValues(values, prefix, plan, config)

	if err := r.setChanspec(ctx, values, prefix, config.Channel, config.Bandwidth); err != nil {
		return err
	}

	if !config.Bandwidth.IsNull() && !config.Bandwidth.IsUnknown() {
		values[prefix+"bw"] = strconv.FormatInt(config.Bandwidth.ValueInt64(), 10)
	}

	if len(values) == 0 {
		return nil
	}

	if err := r.client.NvramSet(ctx, values, client.ServiceWireless); err != nil {
		return fmt.Errorf("setting wireless NVRAM: %w", err)
	}

	return nil
}

func (r *wirelessNetworkResource) setChanspec(ctx context.Context, values map[string]string, prefix string, channel, bandwidth types.Int64) error {
	channelSet := !channel.IsNull() && !channel.IsUnknown()
	bandwidthSet := !bandwidth.IsNull() && !bandwidth.IsUnknown()
	if !channelSet && !bandwidthSet {
		return nil
	}

	ch, err := r.resolveChannelNumber(ctx, prefix, channel)
	if err != nil {
		return err
	}

	bw, err := r.resolveBandwidthCode(ctx, prefix, bandwidth)
	if err != nil {
		return err
	}

	chanspec, err := formatChanspec(ch, bw)
	if err != nil {
		return fmt.Errorf("formatting chanspec: %w", err)
	}

	values[prefix+"chanspec"] = chanspec

	return nil
}

func (r *wirelessNetworkResource) resolveChannelNumber(ctx context.Context, prefix string, channel types.Int64) (int, error) {
	if !channel.IsNull() && !channel.IsUnknown() {
		return int(channel.ValueInt64()), nil
	}

	key := prefix + "chanspec"

	cur, err := r.client.NvramGetSingle(ctx, key)
	if err != nil {
		return 0, fmt.Errorf("reading current chanspec %s: %w", key, err)
	}

	if cur == "" {
		return 0, fmt.Errorf("cannot change bandwidth: %s is empty or absent, so the current channel is unknown; set channel explicitly", key)
	}

	ch, err := parseChannel(cur)
	if err != nil {
		return 0, fmt.Errorf("cannot change bandwidth: %w; set channel explicitly", err)
	}

	return ch, nil
}

func (r *wirelessNetworkResource) resolveBandwidthCode(ctx context.Context, prefix string, bandwidth types.Int64) (int, error) {
	if !bandwidth.IsNull() && !bandwidth.IsUnknown() {
		return int(bandwidth.ValueInt64()), nil
	}

	key := prefix + "bw"

	cur, err := r.client.NvramGetSingle(ctx, key)
	if err != nil {
		return 0, fmt.Errorf("reading current bandwidth %s: %w", key, err)
	}

	if cur == "" {
		return 0, fmt.Errorf(
			"router reported no current bandwidth for %s, so writing a channel would omit the width and narrow the radio; set bandwidth explicitly",
			key,
		)
	}

	code, err := strconv.Atoi(cur)
	if err != nil {
		return 0, fmt.Errorf("parsing current bandwidth %s=%q: %w", key, cur, err)
	}

	return code, nil
}

// setConfiguredWirelessValues adds the non-chanspec optional wireless
// attributes to values.
//
// crypto and hidden are Optional+Computed: when omitted, refresh fills them
// from the router and planning carries them forward, so the planned value alone
// cannot say whether the operator configured them. Gating on config means an
// update that changes only e.g. ssid never rewrites them, which with a saved
// plan or -refresh=false would otherwise revert a newer out-of-band value.
//
// wpa_passphrase is Optional but not Computed and is never read back, so its
// planned value is always the configured one and needs no gate.
func setConfiguredWirelessValues(values map[string]string, prefix string, plan, config *wirelessNetworkResourceModel) {
	if !config.Crypto.IsNull() {
		setOptionalString(values, prefix+"crypto", plan.Crypto)
	}

	setOptionalString(values, prefix+"wpa_psk", plan.WPAPassphrase)

	if !config.Hidden.IsNull() && !plan.Hidden.IsUnknown() {
		values[prefix+"closed"] = boolToFlag(plan.Hidden.ValueBool())
	}
}

// setOptionalString adds a string attribute to the values map if it is set.
func setOptionalString(values map[string]string, key string, attr types.String) {
	if !attr.IsNull() && !attr.IsUnknown() {
		values[key] = attr.ValueString()
	}
}

// readOptionalInt64 reads an NVRAM value and applies a transform to get an
// int64. Populates from a non-empty value regardless of whether the target is
// null (so imported/Computed-Unknown state reflects the router); an empty
// NVRAM value clears the target to null unless it's already null, so a value
// cleared on the router (rather than merely unconfigured) surfaces as drift
// instead of leaving a stale target.
func readOptionalInt64(target *types.Int64, result map[string]string, key string, transform func(string) (int, error)) error {
	v, ok := result[key]
	if !ok {
		return nil
	}

	if v == "" {
		if !target.IsNull() {
			*target = types.Int64Null()
		}

		return nil
	}

	n, err := transform(v)
	if err != nil {
		return err
	}

	*target = types.Int64Value(int64(n))

	return nil
}

// readOptionalInt64FromString reads a numeric string from NVRAM into an int64
// attribute, applying the same empty-clears-stale-state behavior as
// readOptionalInt64. A non-empty, non-numeric value is a malformed encoding
// (e.g. after a firmware or key-layout change) and returns an error rather than
// silently leaving the attribute at its prior/Unknown value.
func readOptionalInt64FromString(target *types.Int64, result map[string]string, key string) error {
	v, ok := result[key]
	if !ok {
		return nil
	}

	if v == "" {
		if !target.IsNull() {
			*target = types.Int64Null()
		}

		return nil
	}

	parsed, err := strconv.ParseInt(v, 10, 64)
	if err != nil {
		return fmt.Errorf("NVRAM %s has a non-numeric value %q", key, v)
	}

	*target = types.Int64Value(parsed)

	return nil
}

// readOptionalBoolFromFlag reads a "0"/"1" NVRAM flag into a bool attribute,
// applying the same empty-clears-stale-state behavior as readOptionalInt64. A
// non-empty value other than "0" or "1" is a malformed encoding and returns an
// error rather than being silently coerced to false.
func readOptionalBoolFromFlag(target *types.Bool, result map[string]string, key string) error {
	v, ok := result[key]
	if !ok {
		return nil
	}

	if v == "" {
		if !target.IsNull() {
			*target = types.BoolNull()
		}

		return nil
	}

	if v != "0" && v != "1" {
		return fmt.Errorf("NVRAM %s has a non-boolean flag value %q (expected 0 or 1)", key, v)
	}

	*target = types.BoolValue(v == "1")

	return nil
}

// boolToFlag converts a bool to "0" or "1".
func boolToFlag(b bool) string {
	if b {
		return "1"
	}

	return "0"
}

// chanspecPattern matches exactly the chanspec forms this provider models:
// an optional 2g/5g/6g band prefix, the channel, an optional 2.4 GHz 40 MHz
// sideband marker ("u"/"l"), and an optional "/<width>" with an optional 6 GHz
// sideband index ("6g37/320-1").
//
// It is deliberately anchored and exhaustive. Stripping the pieces off with
// unrestricted Index/TrimRight calls instead would silently accept malformed
// NVRAM: "bogusg37/320-1" would read as channel 37 (everything before the last
// 'g' discarded) and "6ul" as channel 6 (both markers trimmed), so refresh
// would record fabricated-but-valid state rather than raising the diagnostic
// parseChannel promises.
var chanspecPattern = regexp.MustCompile(`^(?:[256]g)?(\d{1,3})[ul]?(?:/\d{1,3}(?:[-+]\d{1,2})?)?$`)

// parseChannel extracts the channel number from a chanspec string. It handles
// the plain "36" and "36/80" forms, the 2.4 GHz 40 MHz sideband forms ("6u" /
// "6l"), and 6 GHz band-prefixed forms ("6g37/320-1"). "" and "0" mean automatic
// channel selection. A non-empty form whose channel cannot be parsed returns an
// error rather than silently reporting channel 0 (automatic), which would hide
// the router's real channel on import/refresh and produce false drift.
func parseChannel(chanspec string) (int, error) {
	if chanspec == "" || chanspec == "0" {
		return 0, nil
	}

	match := chanspecPattern.FindStringSubmatch(chanspec)
	if match == nil {
		return 0, fmt.Errorf("unparseable chanspec %q", chanspec)
	}

	ch, err := strconv.Atoi(match[1])
	if err != nil {
		return 0, fmt.Errorf("unparseable chanspec %q", chanspec)
	}

	return ch, nil
}

// formatChanspec creates a chanspec string from channel and bandwidth. It
// returns an error for bandwidth codes it cannot model, so an unsupported
// value fails the apply loudly instead of silently writing a bare channel
// (which would narrow the radio to the firmware default — e.g. turning a
// 149/80 chanspec into 149).
//
// The bandwidth is validated before the automatic-channel shortcut: channel 0
// makes the chanspec itself "0", but the same code is still written to
// wl<band>_bw, so returning early without checking would let an arbitrary
// value reach the router and report success.
func formatChanspec(channel, bandwidth int) (string, error) {
	bwStr, err := bandwidthToString(bandwidth)
	if err != nil {
		return "", err
	}

	if channel == 0 {
		return "0", nil
	}

	if bwStr == "" {
		return strconv.Itoa(channel), nil
	}

	return strconv.Itoa(channel) + "/" + bwStr, nil
}

// bandwidthToString converts the wl_bw bandwidth code to the chanspec suffix.
// Code 0 (auto) maps to an empty suffix (a bare channel, which the firmware
// reads as auto width). On this hardware the 80 MHz radio uses code 3 (some
// firmwares report 4), so both are accepted. Any other code returns an error
// rather than a silent empty suffix, which would corrupt the chanspec.
func bandwidthToString(bw int) (string, error) {
	switch bw {
	case 0:
		return "", nil
	case 1:
		return "20", nil
	case 2:
		return "40", nil
	case 3, 4:
		return "80", nil
	case 5:
		return "160", nil
	default:
		return "", fmt.Errorf("unsupported wl_bw bandwidth code %d (expected 0=auto, 1=20MHz, 2=40MHz, 3/4=80MHz, 5=160MHz)", bw)
	}
}
