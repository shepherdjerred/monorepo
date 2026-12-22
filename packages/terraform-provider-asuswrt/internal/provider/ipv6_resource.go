package provider

import (
	"context"

	"github.com/hashicorp/terraform-plugin-framework/path"
	"github.com/hashicorp/terraform-plugin-framework/resource"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/planmodifier"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/stringplanmodifier"
	"github.com/hashicorp/terraform-plugin-framework/schema/validator"
	"github.com/hashicorp/terraform-plugin-framework/types"

	"github.com/shepherdjerred/monorepo/packages/terraform-provider-asuswrt/internal/client"
)

var (
	_ resource.Resource                = &ipv6Resource{}
	_ resource.ResourceWithConfigure   = &ipv6Resource{}
	_ resource.ResourceWithImportState = &ipv6Resource{}
)

type ipv6Resource struct {
	client *client.Client
}

type ipv6ResourceModel struct {
	ID                  types.String `tfsdk:"id"`
	Service             types.String `tfsdk:"service"`
	InterfaceDev        types.String `tfsdk:"interface_dev"`
	DHCPPD              types.Bool   `tfsdk:"dhcp_pd"`
	SixrdDHCP           types.Bool   `tfsdk:"sixrd_dhcp"`
	SixrdRouter         types.String `tfsdk:"sixrd_router"`
	SixrdPrefix         types.String `tfsdk:"sixrd_prefix"`
	SixrdPrefixLength   types.Int64  `tfsdk:"sixrd_prefix_length"`
	SixrdIPv4MaskLength types.Int64  `tfsdk:"sixrd_ipv4_mask_length"`
	TunnelMTU           types.Int64  `tfsdk:"tunnel_mtu"`
	TunnelTTL           types.Int64  `tfsdk:"tunnel_ttl"`
	Radvd               types.Bool   `tfsdk:"radvd"`
	AutoconfType        types.Int64  `tfsdk:"autoconf_type"`
	DNSAuto             types.Bool   `tfsdk:"dns_auto"`
	DNS1                types.String `tfsdk:"dns_1"`
	DNS2                types.String `tfsdk:"dns_2"`
	DNS3                types.String `tfsdk:"dns_3"`
	DHCPLifetime        types.Int64  `tfsdk:"dhcp_lifetime"`
	AcceptDefaultRouter types.Bool   `tfsdk:"accept_default_router"`
	FirewallEnabled     types.Bool   `tfsdk:"firewall_enabled"`
	DropNS              types.Bool   `tfsdk:"drop_ns"`
}

// NewIPv6Resource returns a new IPv6 configuration resource.
func NewIPv6Resource() resource.Resource {
	return &ipv6Resource{}
}

func (r *ipv6Resource) Metadata(_ context.Context, req resource.MetadataRequest, resp *resource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_ipv6"
}

func (r *ipv6Resource) Schema(_ context.Context, _ resource.SchemaRequest, resp *resource.SchemaResponse) {
	resp.Schema = schema.Schema{
		Description: "Manages IPv6 connectivity, 6rd tunnel, Router Advertisement, and IPv6 firewall settings.",
		Attributes: map[string]schema.Attribute{
			"id": schema.StringAttribute{
				Description: "Resource identifier (always 'ipv6').",
				Computed:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.UseStateForUnknown(),
				},
			},
			"service": schema.StringAttribute{
				Description: "IPv6 connection mode (NVRAM: ipv6_service): disabled, dhcp6, 6in4, 6to4, 6rd, other, passthrough.",
				Optional:    true,
				Computed:    true,
				Validators: []validator.String{
					stringOneOfValidator{
						allowed: []string{"disabled", "dhcp6", "6in4", "6to4", "6rd", "other", "passthrough"},
						summary: "Invalid IPv6 service mode",
					},
				},
			},
			"interface_dev": schema.StringAttribute{
				Description: "IPv6 upstream interface device (NVRAM: ipv6_ifdev): ppp or eth.",
				Optional:    true,
				Computed:    true,
				Validators: []validator.String{
					stringOneOfValidator{allowed: []string{"ppp", "eth"}, summary: "Invalid IPv6 interface device"},
				},
			},
			"dhcp_pd": schema.BoolAttribute{
				Description: "Enable DHCPv6 Prefix Delegation (NVRAM: ipv6_dhcp_pd).",
				Optional:    true,
				Computed:    true,
			},
			"sixrd_dhcp": schema.BoolAttribute{
				Description: "Obtain 6rd parameters automatically via DHCP option 212 (NVRAM: ipv6_6rd_dhcp).",
				Optional:    true,
				Computed:    true,
			},
			"sixrd_router": schema.StringAttribute{
				Description: "IPv4 border relay router for 6rd (NVRAM: ipv6_6rd_router).",
				Optional:    true,
				Computed:    true,
				Validators:  []validator.String{ipv4Validator{}},
			},
			"sixrd_prefix": schema.StringAttribute{
				Description: "IPv6 6rd prefix base (NVRAM: ipv6_6rd_prefix), e.g. 2602::.",
				Optional:    true,
				Computed:    true,
				Validators:  []validator.String{ipv6Validator{}},
			},
			"sixrd_prefix_length": schema.Int64Attribute{
				Description: "IPv6 6rd prefix length (NVRAM: ipv6_6rd_prefixlen), e.g. 24.",
				Optional:    true,
				Computed:    true,
				Validators:  []validator.Int64{int64RangeValidator{min: 0, max: 128, summary: "Invalid 6rd prefix length"}},
			},
			"sixrd_ipv4_mask_length": schema.Int64Attribute{
				Description: "IPv4 mask length for 6rd (NVRAM: ipv6_6rd_ip4size), 0-32.",
				Optional:    true,
				Computed:    true,
				Validators:  []validator.Int64{int64RangeValidator{min: 0, max: 32, summary: "Invalid 6rd IPv4 mask length"}},
			},
			"tunnel_mtu": schema.Int64Attribute{
				Description: "IPv6 tunnel MTU in bytes (NVRAM: ipv6_tun_mtu). 0 = auto, or 1280-1500 (1480 for 6rd over 1500-byte IPv4 WAN).",
				Optional:    true,
				Computed:    true,
				Validators:  []validator.Int64{tunnelMTUValidator{}},
			},
			"tunnel_ttl": schema.Int64Attribute{
				Description: "IPv6 tunnel TTL (NVRAM: ipv6_tun_ttl), 1-255.",
				Optional:    true,
				Computed:    true,
				Validators:  []validator.Int64{int64RangeValidator{min: 1, max: 255, summary: "Invalid IPv6 tunnel TTL"}},
			},
			"radvd": schema.BoolAttribute{
				Description: "Enable Router Advertisement daemon (NVRAM: ipv6_radvd).",
				Optional:    true,
				Computed:    true,
			},
			"autoconf_type": schema.Int64Attribute{
				Description: "LAN IPv6 autoconfiguration mode (NVRAM: ipv6_autoconf_type): 0 = stateless (SLAAC), 1 = stateful (DHCPv6).",
				Optional:    true,
				Computed:    true,
				Validators:  []validator.Int64{int64RangeValidator{min: 0, max: 1, summary: "Invalid IPv6 autoconf type"}},
			},
			"dns_auto": schema.BoolAttribute{
				Description: "Connect to IPv6 DNS servers automatically (NVRAM: ipv6_dnsenable).",
				Optional:    true,
				Computed:    true,
			},
			"dns_1": schema.StringAttribute{
				Description: "Manual IPv6 DNS server 1 (NVRAM: ipv6_dns1).",
				Optional:    true,
				Computed:    true,
				Validators:  []validator.String{ipv6Validator{allowEmpty: true}},
			},
			"dns_2": schema.StringAttribute{
				Description: "Manual IPv6 DNS server 2 (NVRAM: ipv6_dns2).",
				Optional:    true,
				Computed:    true,
				Validators:  []validator.String{ipv6Validator{allowEmpty: true}},
			},
			"dns_3": schema.StringAttribute{
				Description: "Manual IPv6 DNS server 3 (NVRAM: ipv6_dns3).",
				Optional:    true,
				Computed:    true,
				Validators:  []validator.String{ipv6Validator{allowEmpty: true}},
			},
			"dhcp_lifetime": schema.Int64Attribute{
				Description: "IPv6 DHCP/RA lease lifetime in seconds (NVRAM: ipv6_dhcp_lifetime).",
				Optional:    true,
				Computed:    true,
				Validators:  []validator.Int64{int64RangeValidator{min: 120, max: 2678400, summary: "Invalid IPv6 DHCP lifetime"}},
			},
			"accept_default_router": schema.BoolAttribute{
				Description: "Accept IPv6 Router Advertisements on WAN (NVRAM: ipv6_accept_defrtr).",
				Optional:    true,
				Computed:    true,
			},
			"firewall_enabled": schema.BoolAttribute{
				Description: "Enable IPv6 firewall (NVRAM: ipv6_fw_enable).",
				Optional:    true,
				Computed:    true,
			},
			"drop_ns": schema.BoolAttribute{
				Description: "Drop unsolicited IPv6 Neighbor Solicitation packets (NVRAM: ipv6_ns_drop).",
				Optional:    true,
				Computed:    true,
			},
		},
	}
}

func (r *ipv6Resource) Configure(_ context.Context, req resource.ConfigureRequest, resp *resource.ConfigureResponse) {
	r.client = configureClient(req, resp)
}

func (r *ipv6Resource) Create(ctx context.Context, req resource.CreateRequest, resp *resource.CreateResponse) {
	var plan, config ipv6ResourceModel

	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	resp.Diagnostics.Append(req.Config.Get(ctx, &config)...)
	if resp.Diagnostics.HasError() {
		return
	}

	plan.ID = types.StringValue("ipv6")

	resp.Diagnostics.Append(applyNvramBindings(ctx, r.client, "IPv6", buildIPv6Bindings(&plan, &config), false)...)
	if resp.Diagnostics.HasError() {
		return
	}

	resp.Diagnostics.Append(readNvramBindings(ctx, r.client, "IPv6", buildIPv6Bindings(&plan, &config))...)
	if resp.Diagnostics.HasError() {
		return
	}

	resp.Diagnostics.Append(resp.State.Set(ctx, &plan)...)
}

func (r *ipv6Resource) Read(ctx context.Context, req resource.ReadRequest, resp *resource.ReadResponse) {
	var state ipv6ResourceModel

	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	resp.Diagnostics.Append(readNvramBindings(ctx, r.client, "IPv6", buildIPv6Bindings(&state, &state))...)
	if resp.Diagnostics.HasError() {
		return
	}

	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
}

func (r *ipv6Resource) Update(ctx context.Context, req resource.UpdateRequest, resp *resource.UpdateResponse) {
	var plan, config ipv6ResourceModel

	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	resp.Diagnostics.Append(req.Config.Get(ctx, &config)...)
	if resp.Diagnostics.HasError() {
		return
	}

	plan.ID = types.StringValue("ipv6")

	resp.Diagnostics.Append(applyNvramBindings(ctx, r.client, "IPv6", buildIPv6Bindings(&plan, &config), true)...)
	if resp.Diagnostics.HasError() {
		return
	}

	resp.Diagnostics.Append(readNvramBindings(ctx, r.client, "IPv6", buildIPv6Bindings(&plan, &config))...)
	if resp.Diagnostics.HasError() {
		return
	}

	resp.Diagnostics.Append(resp.State.Set(ctx, &plan)...)
}

func (r *ipv6Resource) Delete(_ context.Context, _ resource.DeleteRequest, _ *resource.DeleteResponse) {
	// IPv6 settings are singleton router NVRAM keys; deletion is a no-op.
}

func (r *ipv6Resource) ImportState(ctx context.Context, _ resource.ImportStateRequest, resp *resource.ImportStateResponse) {
	resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root("id"), "ipv6")...)
}

func buildIPv6Bindings(model, cfg *ipv6ResourceModel) []nvramFieldBinding {
	return []nvramFieldBinding{
		strField(&model.Service, cfg.Service, "ipv6_service", client.ServiceNet),
		strField(&model.InterfaceDev, cfg.InterfaceDev, "ipv6_ifdev", client.ServiceNet),
		boolField(&model.DHCPPD, cfg.DHCPPD, "ipv6_dhcp_pd", client.ServiceNet),
		boolField(&model.SixrdDHCP, cfg.SixrdDHCP, "ipv6_6rd_dhcp", client.ServiceNet),
		strField(&model.SixrdRouter, cfg.SixrdRouter, "ipv6_6rd_router", client.ServiceNet),
		strField(&model.SixrdPrefix, cfg.SixrdPrefix, "ipv6_6rd_prefix", client.ServiceNet),
		intField(&model.SixrdPrefixLength, cfg.SixrdPrefixLength, "ipv6_6rd_prefixlen", client.ServiceNet),
		intField(&model.SixrdIPv4MaskLength, cfg.SixrdIPv4MaskLength, "ipv6_6rd_ip4size", client.ServiceNet),
		intField(&model.TunnelMTU, cfg.TunnelMTU, "ipv6_tun_mtu", client.ServiceNet),
		intField(&model.TunnelTTL, cfg.TunnelTTL, "ipv6_tun_ttl", client.ServiceNet),
		boolField(&model.Radvd, cfg.Radvd, "ipv6_radvd", client.ServiceNet),
		intField(&model.AutoconfType, cfg.AutoconfType, "ipv6_autoconf_type", client.ServiceNet),
		boolField(&model.DNSAuto, cfg.DNSAuto, "ipv6_dnsenable", client.ServiceNet),
		strField(&model.DNS1, cfg.DNS1, "ipv6_dns1", client.ServiceNet),
		strField(&model.DNS2, cfg.DNS2, "ipv6_dns2", client.ServiceNet),
		strField(&model.DNS3, cfg.DNS3, "ipv6_dns3", client.ServiceNet),
		intField(&model.DHCPLifetime, cfg.DHCPLifetime, "ipv6_dhcp_lifetime", client.ServiceNet),
		boolField(&model.AcceptDefaultRouter, cfg.AcceptDefaultRouter, "ipv6_accept_defrtr", client.ServiceNet),
		boolField(&model.FirewallEnabled, cfg.FirewallEnabled, "ipv6_fw_enable", client.ServiceFirewall),
		boolField(&model.DropNS, cfg.DropNS, "ipv6_ns_drop", client.ServiceNet),
	}
}
