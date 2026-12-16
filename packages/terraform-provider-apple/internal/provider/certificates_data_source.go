package provider

import (
	"context"
	"time"

	"github.com/hashicorp/terraform-plugin-framework/datasource"
	"github.com/hashicorp/terraform-plugin-framework/datasource/schema"
	"github.com/hashicorp/terraform-plugin-framework/types"

	"github.com/shepherdjerred/monorepo/packages/terraform-provider-apple/internal/ascrunner"
)

var (
	_ datasource.DataSource              = &certificatesDataSource{}
	_ datasource.DataSourceWithConfigure = &certificatesDataSource{}
)

type certificatesDataSource struct {
	client *ascrunner.Client
}

type certificatesDataSourceModel struct {
	CertificateType types.String       `tfsdk:"certificate_type"`
	Certificates    []certificateModel `tfsdk:"certificates"`
}

type certificateModel struct {
	ID              types.String `tfsdk:"id"`
	Name            types.String `tfsdk:"name"`
	CertificateType types.String `tfsdk:"certificate_type"`
	SerialNumber    types.String `tfsdk:"serial_number"`
	ExpirationDate  types.String `tfsdk:"expiration_date"`
	DisplayName     types.String `tfsdk:"display_name"`
	DaysUntilExpiry types.Int64  `tfsdk:"days_until_expiry"`
}

// NewCertificatesDataSource returns a data source that lists signing certificates for the Apple Developer team.
func NewCertificatesDataSource() datasource.DataSource {
	return &certificatesDataSource{}
}

func (d *certificatesDataSource) Metadata(_ context.Context, req datasource.MetadataRequest, resp *datasource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_certificates"
}

func (d *certificatesDataSource) Schema(_ context.Context, _ datasource.SchemaRequest, resp *datasource.SchemaResponse) {
	resp.Schema = schema.Schema{
		Description: "Lists signing certificates in the Apple Developer team (read-only inventory).",
		Attributes: map[string]schema.Attribute{
			"certificate_type": schema.StringAttribute{
				Description: "Optional certificate type filter (for example, IOS_DISTRIBUTION or DEVELOPER_ID_APPLICATION).",
				Optional:    true,
			},
			"certificates": schema.ListNestedAttribute{
				Description: "Signing certificates returned by App Store Connect.",
				Computed:    true,
				NestedObject: schema.NestedAttributeObject{
					Attributes: map[string]schema.Attribute{
						"id": schema.StringAttribute{
							Description: "Opaque certificate ID.",
							Computed:    true,
						},
						"name": schema.StringAttribute{
							Description: "Certificate name.",
							Computed:    true,
						},
						"certificate_type": schema.StringAttribute{
							Description: "App Store Connect certificate type.",
							Computed:    true,
						},
						"serial_number": schema.StringAttribute{
							Description: "Certificate serial number.",
							Computed:    true,
						},
						"expiration_date": schema.StringAttribute{
							Description: "RFC3339 certificate expiration timestamp.",
							Computed:    true,
						},
						"display_name": schema.StringAttribute{
							Description: "Human-readable certificate display name.",
							Computed:    true,
						},
						"days_until_expiry": schema.Int64Attribute{
							Description: "Whole days remaining until expiration_date relative to UTC now (0 if unparseable).",
							Computed:    true,
						},
					},
				},
			},
		},
	}
}

func (d *certificatesDataSource) Configure(_ context.Context, req datasource.ConfigureRequest, resp *datasource.ConfigureResponse) {
	d.client = extractClient(req.ProviderData, &resp.Diagnostics)
}

func (d *certificatesDataSource) Read(ctx context.Context, req datasource.ReadRequest, resp *datasource.ReadResponse) {
	var data certificatesDataSourceModel
	resp.Diagnostics.Append(req.Config.Get(ctx, &data)...)
	if resp.Diagnostics.HasError() {
		return
	}

	certs, err := d.client.ListCertificates(ctx, data.CertificateType.ValueString())
	if err != nil {
		resp.Diagnostics.AddError("Failed to list Apple certificates", err.Error())
		return
	}

	now := time.Now().UTC()
	items := make([]certificateModel, 0, len(certs))
	for _, cert := range certs {
		items = append(items, certificateModel{
			ID:              types.StringValue(cert.ID),
			Name:            types.StringValue(cert.Name),
			CertificateType: types.StringValue(cert.CertificateType),
			SerialNumber:    types.StringValue(cert.SerialNumber),
			ExpirationDate:  types.StringValue(cert.ExpirationDate),
			DisplayName:     types.StringValue(cert.DisplayName),
			DaysUntilExpiry: types.Int64Value(daysUntilExpiry(cert.ExpirationDate, now)),
		})
	}
	data.Certificates = items

	resp.Diagnostics.Append(resp.State.Set(ctx, &data)...)
}

func daysUntilExpiry(expirationDate string, now time.Time) int64 {
	if expirationDate == "" {
		return 0
	}
	exp, err := time.Parse(time.RFC3339, expirationDate)
	if err != nil {
		return 0
	}
	return int64(exp.Sub(now) / (24 * time.Hour))
}
