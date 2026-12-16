package provider

import (
	"context"

	"github.com/hashicorp/terraform-plugin-framework/datasource"
	"github.com/hashicorp/terraform-plugin-framework/datasource/schema"
	"github.com/hashicorp/terraform-plugin-framework/types"

	"github.com/shepherdjerred/monorepo/packages/terraform-provider-apple/internal/ascrunner"
)

var (
	_ datasource.DataSource              = &appDataSource{}
	_ datasource.DataSourceWithConfigure = &appDataSource{}
)

type appDataSource struct {
	client *ascrunner.Client
}

type appDataSourceModel struct {
	BundleID      types.String `tfsdk:"bundle_id"`
	ID            types.String `tfsdk:"id"`
	Name          types.String `tfsdk:"name"`
	SKU           types.String `tfsdk:"sku"`
	PrimaryLocale types.String `tfsdk:"primary_locale"`
}

// NewAppDataSource returns a data source that resolves an App Store Connect app by bundle ID.
func NewAppDataSource() datasource.DataSource {
	return &appDataSource{}
}

func (d *appDataSource) Metadata(_ context.Context, req datasource.MetadataRequest, resp *datasource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_app"
}

func (d *appDataSource) Schema(_ context.Context, _ datasource.SchemaRequest, resp *datasource.SchemaResponse) {
	resp.Schema = schema.Schema{
		Description: "Looks up an App Store Connect application by its bundle identifier.",
		Attributes: map[string]schema.Attribute{
			"bundle_id": schema.StringAttribute{
				Description: "Exact bundle identifier of the App Store Connect app.",
				Required:    true,
			},
			"id": schema.StringAttribute{
				Description: "Opaque App Store Connect app ID.",
				Computed:    true,
			},
			"name": schema.StringAttribute{
				Description: "Display name of the app.",
				Computed:    true,
			},
			"sku": schema.StringAttribute{
				Description: "Unique SKU assigned to the app.",
				Computed:    true,
			},
			"primary_locale": schema.StringAttribute{
				Description: "Primary locale configured for the app.",
				Computed:    true,
			},
		},
	}
}

func (d *appDataSource) Configure(_ context.Context, req datasource.ConfigureRequest, resp *datasource.ConfigureResponse) {
	d.client = extractClient(req.ProviderData, &resp.Diagnostics)
}

func (d *appDataSource) Read(ctx context.Context, req datasource.ReadRequest, resp *datasource.ReadResponse) {
	var data appDataSourceModel
	resp.Diagnostics.Append(req.Config.Get(ctx, &data)...)
	if resp.Diagnostics.HasError() {
		return
	}

	app, err := d.client.FindAppByBundleID(ctx, data.BundleID.ValueString())
	if err != nil {
		resp.Diagnostics.AddError("Failed to read Apple app", err.Error())
		return
	}

	data.ID = types.StringValue(app.ID)
	data.BundleID = types.StringValue(app.BundleID)
	data.Name = types.StringValue(app.Name)
	data.SKU = types.StringValue(app.SKU)
	data.PrimaryLocale = types.StringValue(app.PrimaryLocale)

	resp.Diagnostics.Append(resp.State.Set(ctx, &data)...)
}
