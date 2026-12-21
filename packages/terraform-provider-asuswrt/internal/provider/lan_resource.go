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
	_ resource.Resource                = &lanResource{}
	_ resource.ResourceWithConfigure   = &lanResource{}
	_ resource.ResourceWithImportState = &lanResource{}
)

type lanResource struct {
	client *client.Client
}

type lanResourceModel struct {
	ID                types.String `tfsdk:"id"`
	Proto             types.String `tfsdk:"proto"`
	IPAddress         types.String `tfsdk:"ip_address"`
	Netmask           types.String `tfsdk:"netmask"`
	Gateway           types.String `tfsdk:"gateway"`
	Domain            types.String `tfsdk:"domain"`
	DNSAuto           types.Bool   `tfsdk:"dns_auto"`
	DNS1              types.String `tfsdk:"dns_1"`
	DNS2              types.String `tfsdk:"dns_2"`
	STPEnabled        types.Bool   `tfsdk:"stp_enabled"`
	DHCPEnabled       types.Bool   `tfsdk:"dhcp_enabled"`
	DHCPStart         types.String `tfsdk:"dhcp_start"`
	DHCPEnd           types.String `tfsdk:"dhcp_end"`
	DHCPLeaseSeconds  types.Int64  `tfsdk:"dhcp_lease_seconds"`
	DHCPGateway       types.String `tfsdk:"dhcp_gateway"`
	DHCPDNS1          types.String `tfsdk:"dhcp_dns_1"`
	DHCPDNS2          types.String `tfsdk:"dhcp_dns_2"`
	DHCPStaticEnabled types.Bool   `tfsdk:"dhcp_static_enabled"`
	DHCPQueryLog      types.Bool   `tfsdk:"dhcp_query_log"`
}

// NewLANResource returns a new LAN and DHCP server configuration resource.
func NewLANResource() resource.Resource {
	return &lanResource{}
}

func (r *lanResource) Metadata(_ context.Context, req resource.MetadataRequest, resp *resource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_lan"
}

func (r *lanResource) Schema(_ context.Context, _ resource.SchemaRequest, resp *resource.SchemaResponse) {
	resp.Schema = schema.Schema{
		Description: "Manages LAN interface addressing, Spanning Tree, and DHCP server settings.",
		Attributes: map[string]schema.Attribute{
			"id": schema.StringAttribute{
				Description: "Resource identifier (always 'lan').",
				Computed:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.UseStateForUnknown(),
				},
			},
			"proto": schema.StringAttribute{
				Description: "LAN addressing mode (NVRAM: lan_proto): static or dhcp (common on APs).",
				Optional:    true,
				Computed:    true,
				Validators: []validator.String{
					stringOneOfValidator{allowed: []string{"static", "dhcp"}, summary: "Invalid LAN protocol"},
				},
			},
			"ip_address": schema.StringAttribute{
				Description: "Device LAN IPv4 address (NVRAM: lan_ipaddr).",
				Optional:    true,
				Computed:    true,
				Validators:  []validator.String{ipv4Validator{}},
			},
			"netmask": schema.StringAttribute{
				Description: "LAN subnet mask (NVRAM: lan_netmask).",
				Optional:    true,
				Computed:    true,
				Validators:  []validator.String{ipv4Validator{}},
			},
			"gateway": schema.StringAttribute{
				Description: "LAN default gateway IPv4 address (NVRAM: lan_gateway).",
				Optional:    true,
				Computed:    true,
				Validators:  []validator.String{ipv4Validator{allowEmpty: true}},
			},
			"domain": schema.StringAttribute{
				Description: "Local LAN domain suffix (NVRAM: lan_domain).",
				Optional:    true,
				Computed:    true,
			},
			"dns_auto": schema.BoolAttribute{
				Description: "Obtain LAN DNS automatically in AP mode (NVRAM: lan_dnsenable_x).",
				Optional:    true,
				Computed:    true,
			},
			"dns_1": schema.StringAttribute{
				Description: "Manual LAN DNS server 1 (NVRAM: lan_dns1_x).",
				Optional:    true,
				Computed:    true,
				Validators:  []validator.String{ipv4Validator{allowEmpty: true}},
			},
			"dns_2": schema.StringAttribute{
				Description: "Manual LAN DNS server 2 (NVRAM: lan_dns2_x).",
				Optional:    true,
				Computed:    true,
				Validators:  []validator.String{ipv4Validator{allowEmpty: true}},
			},
			"stp_enabled": schema.BoolAttribute{
				Description: "Enable Spanning Tree Protocol on the LAN bridge (NVRAM: lan_stp).",
				Optional:    true,
				Computed:    true,
			},
			"dhcp_enabled": schema.BoolAttribute{
				Description: "Enable the LAN DHCP server (NVRAM: dhcp_enable_x).",
				Optional:    true,
				Computed:    true,
			},
			"dhcp_start": schema.StringAttribute{
				Description: "DHCP pool start IPv4 address (NVRAM: dhcp_start).",
				Optional:    true,
				Computed:    true,
				Validators:  []validator.String{ipv4Validator{}},
			},
			"dhcp_end": schema.StringAttribute{
				Description: "DHCP pool end IPv4 address (NVRAM: dhcp_end).",
				Optional:    true,
				Computed:    true,
				Validators:  []validator.String{ipv4Validator{}},
			},
			"dhcp_lease_seconds": schema.Int64Attribute{
				Description: "DHCP lease duration in seconds (NVRAM: dhcp_lease).",
				Optional:    true,
				Computed:    true,
				Validators:  []validator.Int64{int64RangeValidator{min: 120, max: 2678400, summary: "Invalid DHCP lease duration"}},
			},
			"dhcp_gateway": schema.StringAttribute{
				Description: "Custom DHCP default gateway advertised to clients (NVRAM: dhcp_gateway_x).",
				Optional:    true,
				Computed:    true,
				Validators:  []validator.String{ipv4Validator{allowEmpty: true}},
			},
			"dhcp_dns_1": schema.StringAttribute{
				Description: "Custom DHCP DNS server 1 advertised to clients (NVRAM: dhcp_dns1_x).",
				Optional:    true,
				Computed:    true,
				Validators:  []validator.String{ipv4Validator{allowEmpty: true}},
			},
			"dhcp_dns_2": schema.StringAttribute{
				Description: "Custom DHCP DNS server 2 advertised to clients (NVRAM: dhcp_dns2_x).",
				Optional:    true,
				Computed:    true,
				Validators:  []validator.String{ipv4Validator{allowEmpty: true}},
			},
			"dhcp_static_enabled": schema.BoolAttribute{
				Description: "Enable manual DHCP static lease assignments (NVRAM: dhcp_static_x).",
				Optional:    true,
				Computed:    true,
			},
			"dhcp_query_log": schema.BoolAttribute{
				Description: "Enable dnsmasq query logging (NVRAM: dhcpd_querylog).",
				Optional:    true,
				Computed:    true,
			},
		},
	}
}

func (r *lanResource) Configure(_ context.Context, req resource.ConfigureRequest, resp *resource.ConfigureResponse) {
	r.client = configureClient(req, resp)
}

func (r *lanResource) Create(ctx context.Context, req resource.CreateRequest, resp *resource.CreateResponse) {
	var plan, config lanResourceModel

	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	resp.Diagnostics.Append(req.Config.Get(ctx, &config)...)
	if resp.Diagnostics.HasError() {
		return
	}

	plan.ID = types.StringValue("lan")

	resp.Diagnostics.Append(applyNvramBindings(ctx, r.client, "LAN", buildLANBindings(&plan, &config), false)...)
	if resp.Diagnostics.HasError() {
		return
	}

	resp.Diagnostics.Append(readNvramBindings(ctx, r.client, "LAN", buildLANBindings(&plan, &config))...)
	if resp.Diagnostics.HasError() {
		return
	}

	resp.Diagnostics.Append(resp.State.Set(ctx, &plan)...)
}

func (r *lanResource) Read(ctx context.Context, req resource.ReadRequest, resp *resource.ReadResponse) {
	var state lanResourceModel

	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	resp.Diagnostics.Append(readNvramBindings(ctx, r.client, "LAN", buildLANBindings(&state, &state))...)
	if resp.Diagnostics.HasError() {
		return
	}

	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
}

func (r *lanResource) Update(ctx context.Context, req resource.UpdateRequest, resp *resource.UpdateResponse) {
	var plan, config lanResourceModel

	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	resp.Diagnostics.Append(req.Config.Get(ctx, &config)...)
	if resp.Diagnostics.HasError() {
		return
	}

	plan.ID = types.StringValue("lan")

	resp.Diagnostics.Append(applyNvramBindings(ctx, r.client, "LAN", buildLANBindings(&plan, &config), true)...)
	if resp.Diagnostics.HasError() {
		return
	}

	resp.Diagnostics.Append(readNvramBindings(ctx, r.client, "LAN", buildLANBindings(&plan, &config))...)
	if resp.Diagnostics.HasError() {
		return
	}

	resp.Diagnostics.Append(resp.State.Set(ctx, &plan)...)
}

func (r *lanResource) Delete(_ context.Context, _ resource.DeleteRequest, _ *resource.DeleteResponse) {
	// LAN settings are singleton device NVRAM keys; deletion is a no-op.
}

func (r *lanResource) ImportState(ctx context.Context, _ resource.ImportStateRequest, resp *resource.ImportStateResponse) {
	resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root("id"), "lan")...)
}

func buildLANBindings(model, cfg *lanResourceModel) []nvramFieldBinding {
	return []nvramFieldBinding{
		strField(&model.Proto, cfg.Proto, "lan_proto", client.ServiceNetAndPhy),
		strField(&model.IPAddress, cfg.IPAddress, "lan_ipaddr", client.ServiceNetAndPhy),
		strField(&model.Netmask, cfg.Netmask, "lan_netmask", client.ServiceNetAndPhy),
		strField(&model.Gateway, cfg.Gateway, "lan_gateway", client.ServiceNetAndPhy),
		strField(&model.Domain, cfg.Domain, "lan_domain", client.ServiceDNSMasq),
		boolField(&model.DNSAuto, cfg.DNSAuto, "lan_dnsenable_x", client.ServiceNetAndPhy),
		strField(&model.DNS1, cfg.DNS1, "lan_dns1_x", client.ServiceNetAndPhy),
		strField(&model.DNS2, cfg.DNS2, "lan_dns2_x", client.ServiceNetAndPhy),
		boolField(&model.STPEnabled, cfg.STPEnabled, "lan_stp", client.ServiceNetAndPhy),
		boolField(&model.DHCPEnabled, cfg.DHCPEnabled, "dhcp_enable_x", client.ServiceDNSMasq),
		strField(&model.DHCPStart, cfg.DHCPStart, "dhcp_start", client.ServiceDNSMasq),
		strField(&model.DHCPEnd, cfg.DHCPEnd, "dhcp_end", client.ServiceDNSMasq),
		intField(&model.DHCPLeaseSeconds, cfg.DHCPLeaseSeconds, "dhcp_lease", client.ServiceDNSMasq),
		strField(&model.DHCPGateway, cfg.DHCPGateway, "dhcp_gateway_x", client.ServiceDNSMasq),
		strField(&model.DHCPDNS1, cfg.DHCPDNS1, "dhcp_dns1_x", client.ServiceDNSMasq),
		strField(&model.DHCPDNS2, cfg.DHCPDNS2, "dhcp_dns2_x", client.ServiceDNSMasq),
		boolField(&model.DHCPStaticEnabled, cfg.DHCPStaticEnabled, "dhcp_static_x", client.ServiceDNSMasq),
		boolField(&model.DHCPQueryLog, cfg.DHCPQueryLog, "dhcpd_querylog", client.ServiceDNSMasq),
	}
}
