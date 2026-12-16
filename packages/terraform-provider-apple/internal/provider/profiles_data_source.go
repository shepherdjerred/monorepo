package provider

import (
	"context"

	"github.com/hashicorp/terraform-plugin-framework/datasource"
	"github.com/hashicorp/terraform-plugin-framework/datasource/schema"
	"github.com/hashicorp/terraform-plugin-framework/types"

	"github.com/shepherdjerred/monorepo/packages/terraform-provider-apple/internal/ascrunner"
)

var (
	_ datasource.DataSource              = &profilesDataSource{}
	_ datasource.DataSourceWithConfigure = &profilesDataSource{}
)

type profilesDataSource struct {
	client *ascrunner.Client
}

type profilesDataSourceModel struct {
	ProfileType types.String   `tfsdk:"profile_type"`
	Profiles    []profileModel `tfsdk:"profiles"`
}

type profileModel struct {
	ID             types.String `tfsdk:"id"`
	Name           types.String `tfsdk:"name"`
	ProfileType    types.String `tfsdk:"profile_type"`
	ProfileState   types.String `tfsdk:"profile_state"`
	UUID           types.String `tfsdk:"uuid"`
	ExpirationDate types.String `tfsdk:"expiration_date"`
	BundleID       types.String `tfsdk:"bundle_id"`
}

// NewProfilesDataSource returns a data source that lists provisioning profiles for the Apple Developer team.
func NewProfilesDataSource() datasource.DataSource {
	return &profilesDataSource{}
}

func (d *profilesDataSource) Metadata(_ context.Context, req datasource.MetadataRequest, resp *datasource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_profiles"
}

func (d *profilesDataSource) Schema(_ context.Context, _ datasource.SchemaRequest, resp *datasource.SchemaResponse) {
	resp.Schema = schema.Schema{
		Description: "Lists provisioning profiles in the Apple Developer team (read-only inventory).",
		Attributes: map[string]schema.Attribute{
			"profile_type": schema.StringAttribute{
				Description: "Optional provisioning profile type filter (for example, IOS_APP_STORE).",
				Optional:    true,
			},
			"profiles": schema.ListNestedAttribute{
				Description: "Provisioning profiles returned by App Store Connect.",
				Computed:    true,
				NestedObject: schema.NestedAttributeObject{
					Attributes: map[string]schema.Attribute{
						"id": schema.StringAttribute{
							Description: "Opaque provisioning profile ID.",
							Computed:    true,
						},
						"name": schema.StringAttribute{
							Description: "Provisioning profile name.",
							Computed:    true,
						},
						"profile_type": schema.StringAttribute{
							Description: "App Store Connect profile type.",
							Computed:    true,
						},
						"profile_state": schema.StringAttribute{
							Description: "Current profile state (ACTIVE or INVALID).",
							Computed:    true,
						},
						"uuid": schema.StringAttribute{
							Description: "Provisioning profile UUID.",
							Computed:    true,
						},
						"expiration_date": schema.StringAttribute{
							Description: "RFC3339 profile expiration timestamp.",
							Computed:    true,
						},
						"bundle_id": schema.StringAttribute{
							Description: "Opaque App Store Connect Bundle ID linked to the profile.",
							Computed:    true,
						},
					},
				},
			},
		},
	}
}

func (d *profilesDataSource) Configure(_ context.Context, req datasource.ConfigureRequest, resp *datasource.ConfigureResponse) {
	d.client = extractClient(req.ProviderData, &resp.Diagnostics)
}

func (d *profilesDataSource) Read(ctx context.Context, req datasource.ReadRequest, resp *datasource.ReadResponse) {
	var data profilesDataSourceModel
	resp.Diagnostics.Append(req.Config.Get(ctx, &data)...)
	if resp.Diagnostics.HasError() {
		return
	}

	profiles, err := d.client.ListProfiles(ctx, data.ProfileType.ValueString())
	if err != nil {
		resp.Diagnostics.AddError("Failed to list Apple provisioning profiles", err.Error())
		return
	}

	items := make([]profileModel, 0, len(profiles))
	for _, profile := range profiles {
		items = append(items, profileModel{
			ID:             types.StringValue(profile.ID),
			Name:           types.StringValue(profile.Name),
			ProfileType:    types.StringValue(profile.ProfileType),
			ProfileState:   types.StringValue(profile.ProfileState),
			UUID:           types.StringValue(profile.UUID),
			ExpirationDate: types.StringValue(profile.ExpirationDate),
			BundleID:       types.StringValue(profile.BundleID),
		})
	}
	data.Profiles = items

	resp.Diagnostics.Append(resp.State.Set(ctx, &data)...)
}
