package provider

import (
	"context"

	"github.com/hashicorp/terraform-plugin-framework/datasource"
	"github.com/hashicorp/terraform-plugin-framework/datasource/schema"
	"github.com/hashicorp/terraform-plugin-framework/types"

	"github.com/shepherdjerred/monorepo/packages/terraform-provider-apple/internal/ascrunner"
)

var (
	_ datasource.DataSource              = &ciProductDataSource{}
	_ datasource.DataSourceWithConfigure = &ciProductDataSource{}
)

type ciProductDataSource struct {
	client *ascrunner.Client
}

type ciProductDataSourceModel struct {
	App                 types.String `tfsdk:"app"`
	ID                  types.String `tfsdk:"id"`
	Name                types.String `tfsdk:"name"`
	ProductType         types.String `tfsdk:"product_type"`
	PrimaryRepositoryID types.String `tfsdk:"primary_repository_id"`
}

// NewCIProductDataSource returns a data source that resolves an Xcode Cloud product by app ID or bundle ID.
func NewCIProductDataSource() datasource.DataSource {
	return &ciProductDataSource{}
}

func (d *ciProductDataSource) Metadata(_ context.Context, req datasource.MetadataRequest, resp *datasource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_ci_product"
}

func (d *ciProductDataSource) Schema(_ context.Context, _ datasource.SchemaRequest, resp *datasource.SchemaResponse) {
	resp.Schema = schema.Schema{
		Description: "Looks up an Xcode Cloud product linked to an App Store Connect app.",
		Attributes: map[string]schema.Attribute{
			"app": schema.StringAttribute{
				Description: "App Store Connect app ID or bundle identifier.",
				Required:    true,
			},
			"id": schema.StringAttribute{
				Description: "Opaque Xcode Cloud product ID.",
				Computed:    true,
			},
			"name": schema.StringAttribute{
				Description: "Display name of the Xcode Cloud product.",
				Computed:    true,
			},
			"product_type": schema.StringAttribute{
				Description: "Xcode Cloud product type (for example, APP or FRAMEWORK).",
				Computed:    true,
			},
			"primary_repository_id": schema.StringAttribute{
				Description: "Primary SCM repository ID linked to the Xcode Cloud product.",
				Computed:    true,
			},
		},
	}
}

func (d *ciProductDataSource) Configure(_ context.Context, req datasource.ConfigureRequest, resp *datasource.ConfigureResponse) {
	d.client = extractClient(req.ProviderData, &resp.Diagnostics)
}

func (d *ciProductDataSource) Read(ctx context.Context, req datasource.ReadRequest, resp *datasource.ReadResponse) {
	var data ciProductDataSourceModel
	resp.Diagnostics.Append(req.Config.Get(ctx, &data)...)
	if resp.Diagnostics.HasError() {
		return
	}

	product, err := d.client.FindCIProductByApp(ctx, data.App.ValueString())
	if err != nil {
		resp.Diagnostics.AddError("Failed to read Xcode Cloud product", err.Error())
		return
	}

	data.ID = types.StringValue(product.ID)
	data.Name = types.StringValue(product.Name)
	data.ProductType = types.StringValue(product.ProductType)
	data.PrimaryRepositoryID = types.StringValue(product.PrimaryRepositoryID)

	resp.Diagnostics.Append(resp.State.Set(ctx, &data)...)
}
