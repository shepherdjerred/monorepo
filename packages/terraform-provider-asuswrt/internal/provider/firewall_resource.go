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
	_ resource.Resource                = &firewallResource{}
	_ resource.ResourceWithConfigure   = &firewallResource{}
	_ resource.ResourceWithImportState = &firewallResource{}
)

type firewallResource struct {
	client *client.Client
}

type firewallResourceModel struct {
	ID                    types.String `tfsdk:"id"`
	Enabled               types.Bool   `tfsdk:"enabled"`
	DoSProtection         types.Bool   `tfsdk:"dos_protection"`
	LogMode               types.String `tfsdk:"log_mode"`
	RespondWANPing        types.Bool   `tfsdk:"respond_wan_ping"`
	PortForwardingEnabled types.Bool   `tfsdk:"port_forwarding_enabled"`
	PortTriggerEnabled    types.Bool   `tfsdk:"port_trigger_enabled"`
	DMZIP                 types.String `tfsdk:"dmz_ip"`
	PassthroughPPTP       types.Bool   `tfsdk:"passthrough_pptp"`
	PassthroughL2TP       types.Bool   `tfsdk:"passthrough_l2tp"`
	PassthroughIPSec      types.Bool   `tfsdk:"passthrough_ipsec"`
	PassthroughRTSP       types.Bool   `tfsdk:"passthrough_rtsp"`
	PassthroughH323       types.Bool   `tfsdk:"passthrough_h323"`
	PassthroughSIP        types.Bool   `tfsdk:"passthrough_sip"`
}

// NewFirewallResource returns a new firewall and NAT passthrough resource.
func NewFirewallResource() resource.Resource {
	return &firewallResource{}
}

func (r *firewallResource) Metadata(_ context.Context, req resource.MetadataRequest, resp *resource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_firewall"
}

func (r *firewallResource) Schema(_ context.Context, _ resource.SchemaRequest, resp *resource.SchemaResponse) {
	resp.Schema = schema.Schema{
		Description: "Manages router firewall, port-forwarding master switch, DMZ, and NAT passthrough settings.",
		Attributes: map[string]schema.Attribute{
			"id": schema.StringAttribute{
				Description: "Resource identifier (always 'firewall').",
				Computed:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.UseStateForUnknown(),
				},
			},
			"enabled": schema.BoolAttribute{
				Description: "Enable the SPI firewall (NVRAM: fw_enable_x).",
				Optional:    true,
				Computed:    true,
			},
			"dos_protection": schema.BoolAttribute{
				Description: "Enable DoS protection (NVRAM: fw_dos_x).",
				Optional:    true,
				Computed:    true,
			},
			"log_mode": schema.StringAttribute{
				Description: "Firewall packet logging mode (NVRAM: fw_log_x): none, drop, accept, both.",
				Optional:    true,
				Computed:    true,
				Validators: []validator.String{
					stringOneOfValidator{allowed: []string{"none", "drop", "accept", "both"}, summary: "Invalid firewall log mode"},
				},
			},
			"respond_wan_ping": schema.BoolAttribute{
				Description: "Respond to ICMP echo requests from WAN (NVRAM: misc_ping_x).",
				Optional:    true,
				Computed:    true,
			},
			"port_forwarding_enabled": schema.BoolAttribute{
				Description: "Enable virtual server / port forwarding rules (NVRAM: vts_enable_x).",
				Optional:    true,
				Computed:    true,
			},
			"port_trigger_enabled": schema.BoolAttribute{
				Description: "Enable port triggering (NVRAM: autofw_enable_x).",
				Optional:    true,
				Computed:    true,
			},
			"dmz_ip": schema.StringAttribute{
				Description: "Optional DMZ host IPv4 address (NVRAM: dmz_ip).",
				Optional:    true,
				Computed:    true,
				Validators:  []validator.String{ipv4Validator{allowEmpty: true}},
			},
			"passthrough_pptp": schema.BoolAttribute{
				Description: "Enable PPTP NAT passthrough (NVRAM: fw_pt_pptp).",
				Optional:    true,
				Computed:    true,
			},
			"passthrough_l2tp": schema.BoolAttribute{
				Description: "Enable L2TP NAT passthrough (NVRAM: fw_pt_l2tp).",
				Optional:    true,
				Computed:    true,
			},
			"passthrough_ipsec": schema.BoolAttribute{
				Description: "Enable IPSec NAT passthrough (NVRAM: fw_pt_ipsec).",
				Optional:    true,
				Computed:    true,
			},
			"passthrough_rtsp": schema.BoolAttribute{
				Description: "Enable RTSP ALG/passthrough (NVRAM: fw_pt_rtsp).",
				Optional:    true,
				Computed:    true,
			},
			"passthrough_h323": schema.BoolAttribute{
				Description: "Enable H.323 ALG/passthrough (NVRAM: fw_pt_h323).",
				Optional:    true,
				Computed:    true,
			},
			"passthrough_sip": schema.BoolAttribute{
				Description: "Enable SIP ALG/passthrough (NVRAM: fw_pt_sip).",
				Optional:    true,
				Computed:    true,
			},
		},
	}
}

func (r *firewallResource) Configure(_ context.Context, req resource.ConfigureRequest, resp *resource.ConfigureResponse) {
	r.client = configureClient(req, resp)
}

func (r *firewallResource) Create(ctx context.Context, req resource.CreateRequest, resp *resource.CreateResponse) {
	var plan, config firewallResourceModel

	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	resp.Diagnostics.Append(req.Config.Get(ctx, &config)...)
	if resp.Diagnostics.HasError() {
		return
	}

	plan.ID = types.StringValue("firewall")

	resp.Diagnostics.Append(applyNvramBindings(ctx, r.client, "firewall", buildFirewallBindings(&plan, &config), false)...)
	if resp.Diagnostics.HasError() {
		return
	}

	resp.Diagnostics.Append(readNvramBindings(ctx, r.client, "firewall", buildFirewallBindings(&plan, &config))...)
	if resp.Diagnostics.HasError() {
		return
	}

	resp.Diagnostics.Append(resp.State.Set(ctx, &plan)...)
}

func (r *firewallResource) Read(ctx context.Context, req resource.ReadRequest, resp *resource.ReadResponse) {
	var state firewallResourceModel

	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	resp.Diagnostics.Append(readNvramBindings(ctx, r.client, "firewall", buildFirewallBindings(&state, &state))...)
	if resp.Diagnostics.HasError() {
		return
	}

	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
}

func (r *firewallResource) Update(ctx context.Context, req resource.UpdateRequest, resp *resource.UpdateResponse) {
	var plan, config firewallResourceModel

	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	resp.Diagnostics.Append(req.Config.Get(ctx, &config)...)
	if resp.Diagnostics.HasError() {
		return
	}

	plan.ID = types.StringValue("firewall")

	resp.Diagnostics.Append(applyNvramBindings(ctx, r.client, "firewall", buildFirewallBindings(&plan, &config), true)...)
	if resp.Diagnostics.HasError() {
		return
	}

	resp.Diagnostics.Append(readNvramBindings(ctx, r.client, "firewall", buildFirewallBindings(&plan, &config))...)
	if resp.Diagnostics.HasError() {
		return
	}

	resp.Diagnostics.Append(resp.State.Set(ctx, &plan)...)
}

func (r *firewallResource) Delete(_ context.Context, _ resource.DeleteRequest, _ *resource.DeleteResponse) {
	// Firewall settings are singleton router NVRAM keys; deletion is a no-op.
}

func (r *firewallResource) ImportState(ctx context.Context, _ resource.ImportStateRequest, resp *resource.ImportStateResponse) {
	resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root("id"), "firewall")...)
}

func buildFirewallBindings(model, cfg *firewallResourceModel) []nvramFieldBinding {
	return []nvramFieldBinding{
		boolField(&model.Enabled, cfg.Enabled, "fw_enable_x", client.ServiceFirewall),
		boolField(&model.DoSProtection, cfg.DoSProtection, "fw_dos_x", client.ServiceFirewall),
		strField(&model.LogMode, cfg.LogMode, "fw_log_x", client.ServiceFirewall),
		boolField(&model.RespondWANPing, cfg.RespondWANPing, "misc_ping_x", client.ServiceFirewall),
		boolField(&model.PortForwardingEnabled, cfg.PortForwardingEnabled, "vts_enable_x", client.ServiceFirewall),
		boolField(&model.PortTriggerEnabled, cfg.PortTriggerEnabled, "autofw_enable_x", client.ServiceFirewall),
		strField(&model.DMZIP, cfg.DMZIP, "dmz_ip", client.ServiceFirewall),
		boolField(&model.PassthroughPPTP, cfg.PassthroughPPTP, "fw_pt_pptp", client.ServiceFirewall),
		boolField(&model.PassthroughL2TP, cfg.PassthroughL2TP, "fw_pt_l2tp", client.ServiceFirewall),
		boolField(&model.PassthroughIPSec, cfg.PassthroughIPSec, "fw_pt_ipsec", client.ServiceFirewall),
		boolField(&model.PassthroughRTSP, cfg.PassthroughRTSP, "fw_pt_rtsp", client.ServiceFirewall),
		boolField(&model.PassthroughH323, cfg.PassthroughH323, "fw_pt_h323", client.ServiceFirewall),
		boolField(&model.PassthroughSIP, cfg.PassthroughSIP, "fw_pt_sip", client.ServiceFirewall),
	}
}
