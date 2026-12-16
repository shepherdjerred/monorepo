package provider

import (
	"context"

	"github.com/hashicorp/terraform-plugin-framework/datasource"
	"github.com/hashicorp/terraform-plugin-framework/datasource/schema"
	"github.com/hashicorp/terraform-plugin-framework/types"

	"github.com/shepherdjerred/monorepo/packages/terraform-provider-apple/internal/ascrunner"
)

var (
	_ datasource.DataSource              = &devicesDataSource{}
	_ datasource.DataSourceWithConfigure = &devicesDataSource{}
)

type devicesDataSource struct {
	client *ascrunner.Client
}

type devicesDataSourceModel struct {
	Devices []deviceModel `tfsdk:"devices"`
}

type deviceModel struct {
	ID       types.String `tfsdk:"id"`
	Name     types.String `tfsdk:"name"`
	UDID     types.String `tfsdk:"udid"`
	Platform types.String `tfsdk:"platform"`
	Status   types.String `tfsdk:"status"`
	Model    types.String `tfsdk:"model"`
}

// NewDevicesDataSource returns a data source that lists registered test devices for the Apple Developer team.
func NewDevicesDataSource() datasource.DataSource {
	return &devicesDataSource{}
}

func (d *devicesDataSource) Metadata(_ context.Context, req datasource.MetadataRequest, resp *datasource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_devices"
}

func (d *devicesDataSource) Schema(_ context.Context, _ datasource.SchemaRequest, resp *datasource.SchemaResponse) {
	resp.Schema = schema.Schema{
		Description: "Lists registered test devices in the Apple Developer team (read-only inventory).",
		Attributes: map[string]schema.Attribute{
			"devices": schema.ListNestedAttribute{
				Description: "Registered test devices returned by App Store Connect.",
				Computed:    true,
				NestedObject: schema.NestedAttributeObject{
					Attributes: map[string]schema.Attribute{
						"id": schema.StringAttribute{
							Description: "Opaque device ID.",
							Computed:    true,
						},
						"name": schema.StringAttribute{
							Description: "Device display name.",
							Computed:    true,
						},
						"udid": schema.StringAttribute{
							Description: "Device UDID.",
							Computed:    true,
						},
						"platform": schema.StringAttribute{
							Description: "Device platform (for example, IOS or MAC_OS).",
							Computed:    true,
						},
						"status": schema.StringAttribute{
							Description: "Device registration status (ENABLED or DISABLED).",
							Computed:    true,
						},
						"model": schema.StringAttribute{
							Description: "Device hardware model.",
							Computed:    true,
						},
					},
				},
			},
		},
	}
}

func (d *devicesDataSource) Configure(_ context.Context, req datasource.ConfigureRequest, resp *datasource.ConfigureResponse) {
	d.client = extractClient(req.ProviderData, &resp.Diagnostics)
}

func (d *devicesDataSource) Read(ctx context.Context, req datasource.ReadRequest, resp *datasource.ReadResponse) {
	var data devicesDataSourceModel
	resp.Diagnostics.Append(req.Config.Get(ctx, &data)...)
	if resp.Diagnostics.HasError() {
		return
	}

	devices, err := d.client.ListDevices(ctx)
	if err != nil {
		resp.Diagnostics.AddError("Failed to list Apple devices", err.Error())
		return
	}

	items := make([]deviceModel, 0, len(devices))
	for _, dev := range devices {
		items = append(items, deviceModel{
			ID:       types.StringValue(dev.ID),
			Name:     types.StringValue(dev.Name),
			UDID:     types.StringValue(dev.UDID),
			Platform: types.StringValue(dev.Platform),
			Status:   types.StringValue(dev.Status),
			Model:    types.StringValue(dev.Model),
		})
	}
	data.Devices = items

	resp.Diagnostics.Append(resp.State.Set(ctx, &data)...)
}
