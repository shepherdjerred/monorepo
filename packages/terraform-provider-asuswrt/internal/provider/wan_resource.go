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
	_ resource.Resource                = &wanResource{}
	_ resource.ResourceWithConfigure   = &wanResource{}
	_ resource.ResourceWithImportState = &wanResource{}
)

type wanResource struct {
	client *client.Client
}

type wanResourceModel struct {
	ID                types.String `tfsdk:"id"`
	Enabled           types.Bool   `tfsdk:"enabled"`
	Proto             types.String `tfsdk:"proto"`
	MTU               types.Int64  `tfsdk:"mtu"`
	NATEnabled        types.Bool   `tfsdk:"nat_enabled"`
	NATType           types.Int64  `tfsdk:"nat_type"`
	UPnPEnabled       types.Bool   `tfsdk:"upnp_enabled"`
	UPnPSecure        types.Bool   `tfsdk:"upnp_secure"`
	UPnPMinPortInt    types.Int64  `tfsdk:"upnp_min_port_int"`
	UPnPMaxPortInt    types.Int64  `tfsdk:"upnp_max_port_int"`
	UPnPMinPortExt    types.Int64  `tfsdk:"upnp_min_port_ext"`
	UPnPMaxPortExt    types.Int64  `tfsdk:"upnp_max_port_ext"`
	DNSAuto           types.Bool   `tfsdk:"dns_auto"`
	DNS1              types.String `tfsdk:"dns_1"`
	DNS2              types.String `tfsdk:"dns_2"`
	DNSOverTLSEnabled types.Bool   `tfsdk:"dns_over_tls_enabled"`
	DNSOverTLSProfile types.Int64  `tfsdk:"dns_over_tls_profile"`
	DNSSECEnabled     types.Bool   `tfsdk:"dnssec_enabled"`
	DHCPQueryEnabled  types.Bool   `tfsdk:"dhcp_query_enabled"`
	MACClone          types.String `tfsdk:"mac_clone"`
	DualWANMode       types.String `tfsdk:"dualwan_mode"`
}

// NewWANResource returns a new WAN configuration resource.
func NewWANResource() resource.Resource {
	return &wanResource{}
}

func (r *wanResource) Metadata(_ context.Context, req resource.MetadataRequest, resp *resource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_wan"
}

func (r *wanResource) Schema(_ context.Context, _ resource.SchemaRequest, resp *resource.SchemaResponse) {
	portValidator := int64RangeValidator{min: 1, max: 65535, summary: "Invalid UPnP port"}

	resp.Schema = schema.Schema{
		Description: "Manages primary WAN interface, upstream DNS, NAT, and UPnP settings.",
		Attributes: map[string]schema.Attribute{
			"id": schema.StringAttribute{
				Description: "Resource identifier (always 'wan').",
				Computed:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.UseStateForUnknown(),
				},
			},
			"enabled": schema.BoolAttribute{
				Description: "Enable primary WAN connection (NVRAM: wan0_enable).",
				Optional:    true,
				Computed:    true,
			},
			"proto": schema.StringAttribute{
				Description: "WAN connection protocol (NVRAM: wan0_proto): dhcp, static, pppoe, pptp, l2tp.",
				Optional:    true,
				Computed:    true,
				Validators: []validator.String{
					stringOneOfValidator{
						allowed: []string{"dhcp", "static", "pppoe", "pptp", "l2tp"},
						summary: "Invalid WAN protocol",
					},
				},
			},
			"mtu": schema.Int64Attribute{
				Description: "WAN interface MTU in bytes (NVRAM: wan0_mtu), 576-1500.",
				Optional:    true,
				Computed:    true,
				Validators:  []validator.Int64{int64RangeValidator{min: 576, max: 1500, summary: "Invalid WAN MTU"}},
			},
			"nat_enabled": schema.BoolAttribute{
				Description: "Enable NAT on primary WAN (NVRAM: wan0_nat_x).",
				Optional:    true,
				Computed:    true,
			},
			"nat_type": schema.Int64Attribute{
				Description: "NAT type (NVRAM: nat_type): 0 = Symmetric, 1 = Fullcone.",
				Optional:    true,
				Computed:    true,
				Validators:  []validator.Int64{int64RangeValidator{min: 0, max: 1, summary: "Invalid NAT type"}},
			},
			"upnp_enabled": schema.BoolAttribute{
				Description: "Enable UPnP IGD on primary WAN (NVRAM: wan0_upnp_enable).",
				Optional:    true,
				Computed:    true,
			},
			"upnp_secure": schema.BoolAttribute{
				Description: "Enable UPnP secure mode (NVRAM: upnp_secure).",
				Optional:    true,
				Computed:    true,
			},
			"upnp_min_port_int": schema.Int64Attribute{
				Description: "UPnP minimum internal port (NVRAM: upnp_min_port_int).",
				Optional:    true,
				Computed:    true,
				Validators:  []validator.Int64{portValidator},
			},
			"upnp_max_port_int": schema.Int64Attribute{
				Description: "UPnP maximum internal port (NVRAM: upnp_max_port_int).",
				Optional:    true,
				Computed:    true,
				Validators:  []validator.Int64{portValidator},
			},
			"upnp_min_port_ext": schema.Int64Attribute{
				Description: "UPnP minimum external port (NVRAM: upnp_min_port_ext).",
				Optional:    true,
				Computed:    true,
				Validators:  []validator.Int64{portValidator},
			},
			"upnp_max_port_ext": schema.Int64Attribute{
				Description: "UPnP maximum external port (NVRAM: upnp_max_port_ext).",
				Optional:    true,
				Computed:    true,
				Validators:  []validator.Int64{portValidator},
			},
			"dns_auto": schema.BoolAttribute{
				Description: "Connect to ISP DNS servers automatically (NVRAM: wan0_dnsenable_x).",
				Optional:    true,
				Computed:    true,
			},
			"dns_1": schema.StringAttribute{
				Description: "Primary manual WAN DNS server (NVRAM: wan0_dns1_x).",
				Optional:    true,
				Computed:    true,
				Validators:  []validator.String{ipv4Validator{allowEmpty: true}},
			},
			"dns_2": schema.StringAttribute{
				Description: "Secondary manual WAN DNS server (NVRAM: wan0_dns2_x).",
				Optional:    true,
				Computed:    true,
				Validators:  []validator.String{ipv4Validator{allowEmpty: true}},
			},
			"dns_over_tls_enabled": schema.BoolAttribute{
				Description: "Enable DNS-over-TLS via Stubby (NVRAM: dnspriv_enable).",
				Optional:    true,
				Computed:    true,
			},
			"dns_over_tls_profile": schema.Int64Attribute{
				Description: "DNS-over-TLS profile (NVRAM: dnspriv_profile): 0 = strict, 1 = opportunistic.",
				Optional:    true,
				Computed:    true,
				Validators:  []validator.Int64{int64RangeValidator{min: 0, max: 1, summary: "Invalid DNS-over-TLS profile"}},
			},
			"dnssec_enabled": schema.BoolAttribute{
				Description: "Enable DNSSEC validation (NVRAM: dnssec_enable).",
				Optional:    true,
				Computed:    true,
			},
			"dhcp_query_enabled": schema.BoolAttribute{
				Description: "Obtain WAN IP automatically via DHCP (NVRAM: wan0_dhcpenable_x).",
				Optional:    true,
				Computed:    true,
			},
			"mac_clone": schema.StringAttribute{
				Description: "Optional WAN cloned MAC address (NVRAM: wan0_hwaddr_x).",
				Optional:    true,
				Computed:    true,
			},
			"dualwan_mode": schema.StringAttribute{
				Description: "Dual-WAN port assignment (NVRAM: wans_dualwan), e.g. 'wan none'.",
				Optional:    true,
				Computed:    true,
			},
		},
	}
}

func (r *wanResource) Configure(_ context.Context, req resource.ConfigureRequest, resp *resource.ConfigureResponse) {
	r.client = configureClient(req, resp)
}

func (r *wanResource) Create(ctx context.Context, req resource.CreateRequest, resp *resource.CreateResponse) {
	var plan, config wanResourceModel

	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	resp.Diagnostics.Append(req.Config.Get(ctx, &config)...)
	if resp.Diagnostics.HasError() {
		return
	}

	plan.ID = types.StringValue("wan")

	resp.Diagnostics.Append(applyNvramBindings(ctx, r.client, "WAN", buildWANBindings(&plan, &config), false)...)
	if resp.Diagnostics.HasError() {
		return
	}

	resp.Diagnostics.Append(readNvramBindings(ctx, r.client, "WAN", buildWANBindings(&plan, &config))...)
	if resp.Diagnostics.HasError() {
		return
	}

	resp.Diagnostics.Append(resp.State.Set(ctx, &plan)...)
}

func (r *wanResource) Read(ctx context.Context, req resource.ReadRequest, resp *resource.ReadResponse) {
	var state wanResourceModel

	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	resp.Diagnostics.Append(readNvramBindings(ctx, r.client, "WAN", buildWANBindings(&state, &state))...)
	if resp.Diagnostics.HasError() {
		return
	}

	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
}

func (r *wanResource) Update(ctx context.Context, req resource.UpdateRequest, resp *resource.UpdateResponse) {
	var plan, config wanResourceModel

	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	resp.Diagnostics.Append(req.Config.Get(ctx, &config)...)
	if resp.Diagnostics.HasError() {
		return
	}

	plan.ID = types.StringValue("wan")

	resp.Diagnostics.Append(applyNvramBindings(ctx, r.client, "WAN", buildWANBindings(&plan, &config), true)...)
	if resp.Diagnostics.HasError() {
		return
	}

	resp.Diagnostics.Append(readNvramBindings(ctx, r.client, "WAN", buildWANBindings(&plan, &config))...)
	if resp.Diagnostics.HasError() {
		return
	}

	resp.Diagnostics.Append(resp.State.Set(ctx, &plan)...)
}

func (r *wanResource) Delete(_ context.Context, _ resource.DeleteRequest, _ *resource.DeleteResponse) {
	// WAN settings are singleton router NVRAM keys; deletion is a no-op.
}

func (r *wanResource) ImportState(ctx context.Context, _ resource.ImportStateRequest, resp *resource.ImportStateResponse) {
	resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root("id"), "wan")...)
}

func buildWANBindings(model, cfg *wanResourceModel) []nvramFieldBinding {
	return []nvramFieldBinding{
		boolField(&model.Enabled, cfg.Enabled, "wan0_enable", client.ServiceWAN),
		strField(&model.Proto, cfg.Proto, "wan0_proto", client.ServiceWAN),
		intField(&model.MTU, cfg.MTU, "wan0_mtu", client.ServiceWAN),
		boolField(&model.NATEnabled, cfg.NATEnabled, "wan0_nat_x", client.ServiceFirewall),
		intField(&model.NATType, cfg.NATType, "nat_type", client.ServiceFirewall),
		boolField(&model.UPnPEnabled, cfg.UPnPEnabled, "wan0_upnp_enable", client.ServiceUPnP),
		boolField(&model.UPnPSecure, cfg.UPnPSecure, "upnp_secure", client.ServiceUPnP),
		intField(&model.UPnPMinPortInt, cfg.UPnPMinPortInt, "upnp_min_port_int", client.ServiceUPnP),
		intField(&model.UPnPMaxPortInt, cfg.UPnPMaxPortInt, "upnp_max_port_int", client.ServiceUPnP),
		intField(&model.UPnPMinPortExt, cfg.UPnPMinPortExt, "upnp_min_port_ext", client.ServiceUPnP),
		intField(&model.UPnPMaxPortExt, cfg.UPnPMaxPortExt, "upnp_max_port_ext", client.ServiceUPnP),
		// WAN DNS NVRAM keys (wan0_dns*) require restart_wan so Merlin
		// regenerates wan0_dns/wan0_xdns and /tmp/resolv.dnsmasq;
		// restart_dnsmasq alone only bounces the daemon with stale resolvers.
		boolField(&model.DNSAuto, cfg.DNSAuto, "wan0_dnsenable_x", client.ServiceWAN),
		strField(&model.DNS1, cfg.DNS1, "wan0_dns1_x", client.ServiceWAN),
		strField(&model.DNS2, cfg.DNS2, "wan0_dns2_x", client.ServiceWAN),
		boolField(&model.DNSOverTLSEnabled, cfg.DNSOverTLSEnabled, "dnspriv_enable", client.ServiceDNSMasq),
		intField(&model.DNSOverTLSProfile, cfg.DNSOverTLSProfile, "dnspriv_profile", client.ServiceDNSMasq),
		boolField(&model.DNSSECEnabled, cfg.DNSSECEnabled, "dnssec_enable", client.ServiceDNSMasq),
		boolField(&model.DHCPQueryEnabled, cfg.DHCPQueryEnabled, "wan0_dhcpenable_x", client.ServiceWAN),
		strField(&model.MACClone, cfg.MACClone, "wan0_hwaddr_x", client.ServiceWAN),
		strField(&model.DualWANMode, cfg.DualWANMode, "wans_dualwan", client.ServiceWAN),
	}
}
