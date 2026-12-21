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
	_ resource.Resource                = &adminResource{}
	_ resource.ResourceWithConfigure   = &adminResource{}
	_ resource.ResourceWithImportState = &adminResource{}
)

type adminResource struct {
	client *client.Client
}

type adminResourceModel struct {
	ID                     types.String `tfsdk:"id"`
	HTTPEnable             types.Int64  `tfsdk:"http_enable"`
	HTTPLANPort            types.Int64  `tfsdk:"http_lan_port"`
	HTTPSLANPort           types.Int64  `tfsdk:"https_lan_port"`
	HTTPAutoLogoutMinutes  types.Int64  `tfsdk:"http_auto_logout_minutes"`
	HTTPSCertSave          types.Bool   `tfsdk:"https_cert_save"`
	WANWebAccess           types.Bool   `tfsdk:"wan_web_access"`
	SSHMode                types.Int64  `tfsdk:"sshd_enable"`
	SSHPort                types.Int64  `tfsdk:"sshd_port"`
	SSHPasswordAuth        types.Bool   `tfsdk:"sshd_password_auth"`
	SSHPortForwarding      types.Bool   `tfsdk:"sshd_port_forwarding"`
	TelnetEnabled          types.Bool   `tfsdk:"telnetd_enable"`
	JFFSEnabled            types.Bool   `tfsdk:"jffs_enabled"`
	JFFSScriptsEnabled     types.Bool   `tfsdk:"jffs_scripts_enabled"`
	WPSEnabled             types.Bool   `tfsdk:"wps_enabled"`
	SambaEnabled           types.Bool   `tfsdk:"samba_enabled"`
	FTPEnabled             types.Bool   `tfsdk:"ftp_enabled"`
	DLNAEnabled            types.Bool   `tfsdk:"dlna_enabled"`
	DDNSEnabled            types.Bool   `tfsdk:"ddns_enabled"`
	DDNSServer             types.String `tfsdk:"ddns_server"`
	DDNSHostname           types.String `tfsdk:"ddns_hostname"`
	LEDDisabled            types.Bool   `tfsdk:"led_disabled"`
	LogLevel               types.Int64  `tfsdk:"log_level"`
	ConsoleLogLevel        types.Int64  `tfsdk:"console_log_level"`
	RebootScheduleEnabled  types.Bool   `tfsdk:"reboot_schedule_enabled"`
	RebootSchedule         types.String `tfsdk:"reboot_schedule"`
	QoSEnabled             types.Bool   `tfsdk:"qos_enabled"`
	FlowCacheDisabled      types.Bool   `tfsdk:"flow_cache_disabled"`
	RunnerDisabled         types.Bool   `tfsdk:"runner_disabled"`
	WireGuardServerEnabled types.Bool   `tfsdk:"wireguard_server_enabled"`
	WireGuardClientEnabled types.Bool   `tfsdk:"wireguard_client_enabled"`
	SmartConnect           types.Int64  `tfsdk:"smart_connect"`
}

// NewAdminResource returns a new device administration and services resource.
func NewAdminResource() resource.Resource {
	return &adminResource{}
}

func (r *adminResource) Metadata(_ context.Context, req resource.MetadataRequest, resp *resource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_admin"
}

func (r *adminResource) Schema(_ context.Context, _ resource.SchemaRequest, resp *resource.SchemaResponse) {
	portValidator := int64RangeValidator{min: 1, max: 65535, summary: "Invalid TCP port"}
	logLevelValidator := int64RangeValidator{min: 0, max: 7, summary: "Invalid syslog level"}

	resp.Schema = schema.Schema{
		Description: "Manages administration, web UI, SSH, WPS, file-sharing, logging, hardware-offload, and device service settings.",
		Attributes: map[string]schema.Attribute{
			"id": schema.StringAttribute{
				Description: "Resource identifier (always 'admin').",
				Computed:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.UseStateForUnknown(),
				},
			},
			"http_enable": schema.Int64Attribute{
				Description: "Web UI authentication mode (NVRAM: http_enable): 0 = HTTP, 1 = HTTPS only, 2 = Both.",
				Optional:    true,
				Computed:    true,
				Validators:  []validator.Int64{int64RangeValidator{min: 0, max: 2, summary: "Invalid http_enable mode"}},
			},
			"http_lan_port": schema.Int64Attribute{
				Description: "Web UI HTTP LAN port (NVRAM: http_lanport).",
				Optional:    true,
				Computed:    true,
				Validators:  []validator.Int64{portValidator},
			},
			"https_lan_port": schema.Int64Attribute{
				Description: "Web UI HTTPS LAN port (NVRAM: https_lanport).",
				Optional:    true,
				Computed:    true,
				Validators:  []validator.Int64{portValidator},
			},
			"http_auto_logout_minutes": schema.Int64Attribute{
				Description: "Web UI inactivity auto-logout in minutes (NVRAM: http_autologout). 0 disables.",
				Optional:    true,
				Computed:    true,
				Validators:  []validator.Int64{int64RangeValidator{min: 0, max: 1440, summary: "Invalid auto-logout duration"}},
			},
			"https_cert_save": schema.BoolAttribute{
				Description: "Persist HTTPS certificate in JFFS (NVRAM: https_crt_save).",
				Optional:    true,
				Computed:    true,
			},
			"wan_web_access": schema.BoolAttribute{
				Description: "Allow web UI access from WAN (NVRAM: misc_http_x).",
				Optional:    true,
				Computed:    true,
			},
			"sshd_enable": schema.Int64Attribute{
				Description: "SSH daemon mode (NVRAM: sshd_enable): 0 = disabled, 1 = LAN + WAN, 2 = LAN only.",
				Optional:    true,
				Computed:    true,
				Validators:  []validator.Int64{int64RangeValidator{min: 0, max: 2, summary: "Invalid sshd_enable mode"}},
			},
			"sshd_port": schema.Int64Attribute{
				Description: "SSH daemon port (NVRAM: sshd_port).",
				Optional:    true,
				Computed:    true,
				Validators:  []validator.Int64{portValidator},
			},
			"sshd_password_auth": schema.BoolAttribute{
				Description: "Allow SSH password authentication (NVRAM: sshd_pass).",
				Optional:    true,
				Computed:    true,
			},
			"sshd_port_forwarding": schema.BoolAttribute{
				Description: "Allow SSH TCP port forwarding (NVRAM: sshd_forwarding).",
				Optional:    true,
				Computed:    true,
			},
			"telnetd_enable": schema.BoolAttribute{
				Description: "Enable Telnet daemon (NVRAM: telnetd_enable).",
				Optional:    true,
				Computed:    true,
			},
			"jffs_enabled": schema.BoolAttribute{
				Description: "Enable JFFS persistent partition (NVRAM: jffs2_on).",
				Optional:    true,
				Computed:    true,
			},
			"jffs_scripts_enabled": schema.BoolAttribute{
				Description: "Enable JFFS custom scripts and configs (NVRAM: jffs2_scripts).",
				Optional:    true,
				Computed:    true,
			},
			"wps_enabled": schema.BoolAttribute{
				Description: "Enable Wi-Fi Protected Setup (NVRAM: wps_enable).",
				Optional:    true,
				Computed:    true,
			},
			"samba_enabled": schema.BoolAttribute{
				Description: "Enable SMB/Samba file sharing (NVRAM: enable_samba).",
				Optional:    true,
				Computed:    true,
			},
			"ftp_enabled": schema.BoolAttribute{
				Description: "Enable FTP server (NVRAM: enable_ftp).",
				Optional:    true,
				Computed:    true,
			},
			"dlna_enabled": schema.BoolAttribute{
				Description: "Enable UPnP/DLNA media server (NVRAM: dms_enable).",
				Optional:    true,
				Computed:    true,
			},
			"ddns_enabled": schema.BoolAttribute{
				Description: "Enable DDNS client (NVRAM: ddns_enable_x).",
				Optional:    true,
				Computed:    true,
			},
			"ddns_server": schema.StringAttribute{
				Description: "DDNS provider name (NVRAM: ddns_server_x).",
				Optional:    true,
				Computed:    true,
			},
			"ddns_hostname": schema.StringAttribute{
				Description: "DDNS hostname (NVRAM: ddns_hostname_x).",
				Optional:    true,
				Computed:    true,
			},
			"led_disabled": schema.BoolAttribute{
				Description: "Turn off front-panel status LEDs (NVRAM: led_disable).",
				Optional:    true,
				Computed:    true,
			},
			"log_level": schema.Int64Attribute{
				Description: "Default syslog verbosity level 0-7 (NVRAM: log_level).",
				Optional:    true,
				Computed:    true,
				Validators:  []validator.Int64{logLevelValidator},
			},
			"console_log_level": schema.Int64Attribute{
				Description: "Console log level 0-7 (NVRAM: console_loglevel).",
				Optional:    true,
				Computed:    true,
				Validators:  []validator.Int64{logLevelValidator},
			},
			"reboot_schedule_enabled": schema.BoolAttribute{
				Description: "Enable automatic scheduled reboot (NVRAM: reboot_schedule_enable).",
				Optional:    true,
				Computed:    true,
			},
			"reboot_schedule": schema.StringAttribute{
				Description: "Automatic reboot schedule bitmask + HHMM (NVRAM: reboot_schedule).",
				Optional:    true,
				Computed:    true,
			},
			"qos_enabled": schema.BoolAttribute{
				Description: "Enable QoS traffic prioritization (NVRAM: qos_enable).",
				Optional:    true,
				Computed:    true,
			},
			"flow_cache_disabled": schema.BoolAttribute{
				Description: "Disable Broadcom Flow Cache hardware acceleration (NVRAM: fc_disable).",
				Optional:    true,
				Computed:    true,
			},
			"runner_disabled": schema.BoolAttribute{
				Description: "Disable Broadcom Runner packet acceleration (NVRAM: runner_disable).",
				Optional:    true,
				Computed:    true,
			},
			"wireguard_server_enabled": schema.BoolAttribute{
				Description: "Enable built-in WireGuard VPN server (NVRAM: wgs_enable).",
				Optional:    true,
				Computed:    true,
			},
			"wireguard_client_enabled": schema.BoolAttribute{
				Description: "Enable built-in WireGuard VPN client (NVRAM: wgc_enable).",
				Optional:    true,
				Computed:    true,
			},
			"smart_connect": schema.Int64Attribute{
				Description: "Wi-Fi Smart Connect band steering mode (NVRAM: smart_connect_x): 0 = off, 1 = all bands, 2 = 5GHz only.",
				Optional:    true,
				Computed:    true,
				Validators:  []validator.Int64{int64RangeValidator{min: 0, max: 2, summary: "Invalid smart_connect mode"}},
			},
		},
	}
}

func (r *adminResource) Configure(_ context.Context, req resource.ConfigureRequest, resp *resource.ConfigureResponse) {
	r.client = configureClient(req, resp)
}

func (r *adminResource) Create(ctx context.Context, req resource.CreateRequest, resp *resource.CreateResponse) {
	var plan, config adminResourceModel

	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	resp.Diagnostics.Append(req.Config.Get(ctx, &config)...)
	if resp.Diagnostics.HasError() {
		return
	}

	plan.ID = types.StringValue("admin")

	resp.Diagnostics.Append(applyNvramBindings(ctx, r.client, "admin", buildAdminBindings(&plan, &config), false)...)
	if resp.Diagnostics.HasError() {
		return
	}

	resp.Diagnostics.Append(readNvramBindings(ctx, r.client, "admin", buildAdminBindings(&plan, &config))...)
	if resp.Diagnostics.HasError() {
		return
	}

	resp.Diagnostics.Append(resp.State.Set(ctx, &plan)...)
}

func (r *adminResource) Read(ctx context.Context, req resource.ReadRequest, resp *resource.ReadResponse) {
	var state adminResourceModel

	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	resp.Diagnostics.Append(readNvramBindings(ctx, r.client, "admin", buildAdminBindings(&state, &state))...)
	if resp.Diagnostics.HasError() {
		return
	}

	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
}

func (r *adminResource) Update(ctx context.Context, req resource.UpdateRequest, resp *resource.UpdateResponse) {
	var plan, config adminResourceModel

	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	resp.Diagnostics.Append(req.Config.Get(ctx, &config)...)
	if resp.Diagnostics.HasError() {
		return
	}

	plan.ID = types.StringValue("admin")

	resp.Diagnostics.Append(applyNvramBindings(ctx, r.client, "admin", buildAdminBindings(&plan, &config), true)...)
	if resp.Diagnostics.HasError() {
		return
	}

	resp.Diagnostics.Append(readNvramBindings(ctx, r.client, "admin", buildAdminBindings(&plan, &config))...)
	if resp.Diagnostics.HasError() {
		return
	}

	resp.Diagnostics.Append(resp.State.Set(ctx, &plan)...)
}

func (r *adminResource) Delete(_ context.Context, _ resource.DeleteRequest, _ *resource.DeleteResponse) {
	// Admin settings are singleton device NVRAM keys; deletion is a no-op.
}

func (r *adminResource) ImportState(ctx context.Context, _ resource.ImportStateRequest, resp *resource.ImportStateResponse) {
	resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root("id"), "admin")...)
}

func buildAdminBindings(model, cfg *adminResourceModel) []nvramFieldBinding {
	return []nvramFieldBinding{
		intField(&model.HTTPEnable, cfg.HTTPEnable, "http_enable", client.ServiceHTTPD),
		intField(&model.HTTPLANPort, cfg.HTTPLANPort, "http_lanport", client.ServiceHTTPD),
		intField(&model.HTTPSLANPort, cfg.HTTPSLANPort, "https_lanport", client.ServiceHTTPD),
		intField(&model.HTTPAutoLogoutMinutes, cfg.HTTPAutoLogoutMinutes, "http_autologout", client.ServiceHTTPD),
		boolField(&model.HTTPSCertSave, cfg.HTTPSCertSave, "https_crt_save", client.ServiceHTTPD),
		boolField(&model.WANWebAccess, cfg.WANWebAccess, "misc_http_x", client.ServiceFirewall),
		intField(&model.SSHMode, cfg.SSHMode, "sshd_enable", client.ServiceSSH),
		intField(&model.SSHPort, cfg.SSHPort, "sshd_port", client.ServiceSSH),
		boolField(&model.SSHPasswordAuth, cfg.SSHPasswordAuth, "sshd_pass", client.ServiceSSH),
		boolField(&model.SSHPortForwarding, cfg.SSHPortForwarding, "sshd_forwarding", client.ServiceSSH),
		boolField(&model.TelnetEnabled, cfg.TelnetEnabled, "telnetd_enable", client.ServiceNet),
		boolField(&model.JFFSEnabled, cfg.JFFSEnabled, "jffs2_on", ""),
		boolField(&model.JFFSScriptsEnabled, cfg.JFFSScriptsEnabled, "jffs2_scripts", ""),
		boolField(&model.WPSEnabled, cfg.WPSEnabled, "wps_enable", client.ServiceWireless),
		boolField(&model.SambaEnabled, cfg.SambaEnabled, "enable_samba", client.ServiceFTPSamba),
		boolField(&model.FTPEnabled, cfg.FTPEnabled, "enable_ftp", client.ServiceFTPSamba),
		boolField(&model.DLNAEnabled, cfg.DLNAEnabled, "dms_enable", client.ServiceDMS),
		boolField(&model.DDNSEnabled, cfg.DDNSEnabled, "ddns_enable_x", client.ServiceDDNS),
		strField(&model.DDNSServer, cfg.DDNSServer, "ddns_server_x", client.ServiceDDNS),
		strField(&model.DDNSHostname, cfg.DDNSHostname, "ddns_hostname_x", client.ServiceDDNS),
		boolField(&model.LEDDisabled, cfg.LEDDisabled, "led_disable", client.ServiceLEDs),
		intField(&model.LogLevel, cfg.LogLevel, "log_level", client.ServiceLogger),
		intField(&model.ConsoleLogLevel, cfg.ConsoleLogLevel, "console_loglevel", client.ServiceLogger),
		boolField(&model.RebootScheduleEnabled, cfg.RebootScheduleEnabled, "reboot_schedule_enable", ""),
		strField(&model.RebootSchedule, cfg.RebootSchedule, "reboot_schedule", ""),
		boolField(&model.QoSEnabled, cfg.QoSEnabled, "qos_enable", client.ServiceQoS),
		boolField(&model.FlowCacheDisabled, cfg.FlowCacheDisabled, "fc_disable", ""),
		boolField(&model.RunnerDisabled, cfg.RunnerDisabled, "runner_disable", ""),
		boolField(&model.WireGuardServerEnabled, cfg.WireGuardServerEnabled, "wgs_enable", ""),
		boolField(&model.WireGuardClientEnabled, cfg.WireGuardClientEnabled, "wgc_enable", ""),
		intField(&model.SmartConnect, cfg.SmartConnect, "smart_connect_x", client.ServiceWireless),
	}
}
