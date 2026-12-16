package signing

import (
	"context"
	"errors"

	"github.com/hashicorp/terraform-plugin-framework-validators/stringvalidator"
	"github.com/hashicorp/terraform-plugin-framework/path"
	"github.com/hashicorp/terraform-plugin-framework/resource"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/boolplanmodifier"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/planmodifier"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/stringdefault"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/stringplanmodifier"
	"github.com/hashicorp/terraform-plugin-framework/schema/validator"
	"github.com/hashicorp/terraform-plugin-framework/types"

	"github.com/shepherdjerred/monorepo/packages/terraform-provider-apple/internal/ascrunner"
	"github.com/shepherdjerred/monorepo/packages/terraform-provider-apple/internal/providerutil"
)

var (
	_ resource.Resource                = &certificateResource{}
	_ resource.ResourceWithConfigure   = &certificateResource{}
	_ resource.ResourceWithImportState = &certificateResource{}
)

type certificateResource struct {
	client *ascrunner.Client
}

type certificateResourceModel struct {
	ID                 types.String `tfsdk:"id"`
	CertificateType    types.String `tfsdk:"certificate_type"`
	CSRContent         types.String `tfsdk:"csr_content"`
	CommonName         types.String `tfsdk:"common_name"`
	PassTypeID         types.String `tfsdk:"pass_type_id"`
	MerchantID         types.String `tfsdk:"merchant_id"`
	P12Password        types.String `tfsdk:"p12_password"`
	P12Encoding        types.String `tfsdk:"p12_encoding"`
	Activated          types.Bool   `tfsdk:"activated"`
	DisplayName        types.String `tfsdk:"display_name"`
	SerialNumber       types.String `tfsdk:"serial_number"`
	ExpirationDate     types.String `tfsdk:"expiration_date"`
	CertificateContent types.String `tfsdk:"certificate_content"`
	PrivateKeyPEM      types.String `tfsdk:"private_key_pem"`
	P12Base64          types.String `tfsdk:"p12_base64"`
}

// NewCertificateResource returns a resource managing an App Store Connect signing certificate.
func NewCertificateResource() resource.Resource {
	return &certificateResource{}
}

func (r *certificateResource) Metadata(_ context.Context, req resource.MetadataRequest, resp *resource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_certificate"
}

func (r *certificateResource) Schema(_ context.Context, _ resource.SchemaRequest, resp *resource.SchemaResponse) {
	resp.Schema = schema.Schema{
		Description: "Manages an App Store Connect signing certificate via the official REST API.",
		Attributes: map[string]schema.Attribute{
			"id": schema.StringAttribute{
				Description: "Opaque App Store Connect certificate resource identifier.",
				Computed:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.UseStateForUnknown(),
				},
			},
			"certificate_type": schema.StringAttribute{
				Description: "Apple signing certificate type (for example, IOS_DISTRIBUTION, DEVELOPMENT, PASS_TYPE_ID).",
				Required:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.RequiresReplace(),
				},
			},
			"csr_content": schema.StringAttribute{
				Description: "Optional PEM-encoded certificate signing request. When omitted, a CSR and private key are generated automatically.",
				Optional:    true,
				Sensitive:   true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.RequiresReplace(),
				},
			},
			"common_name": schema.StringAttribute{
				Description: "Subject Common Name (CN) used when generating a CSR.",
				Optional:    true,
				Computed:    true,
				Default:     stringdefault.StaticString("asc"),
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.RequiresReplace(),
				},
			},
			"pass_type_id": schema.StringAttribute{
				Description: "Pass Type ID resource identifier required for PASS_TYPE_ID certificate types.",
				Optional:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.RequiresReplace(),
				},
			},
			"merchant_id": schema.StringAttribute{
				Description: "Merchant ID resource identifier required for APPLE_PAY certificate types.",
				Optional:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.RequiresReplace(),
				},
			},
			"p12_password": schema.StringAttribute{
				Description: "Password protecting the exported PKCS#12 bundle when a CSR and private key are generated.",
				Optional:    true,
				Sensitive:   true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.RequiresReplace(),
				},
			},
			"p12_encoding": schema.StringAttribute{
				Description: "PKCS#12 encoding format: modern or legacy.",
				Optional:    true,
				Computed:    true,
				Default:     stringdefault.StaticString("legacy"),
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.RequiresReplace(),
				},
				Validators: []validator.String{
					stringvalidator.OneOf("modern", "legacy"),
				},
			},
			"activated": schema.BoolAttribute{
				Description: "Whether the signing certificate is activated.",
				Optional:    true,
				Computed:    true,
				PlanModifiers: []planmodifier.Bool{
					boolplanmodifier.UseStateForUnknown(),
				},
			},
			"display_name": schema.StringAttribute{
				Description: "Display name assigned by Apple for the certificate.",
				Computed:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.UseStateForUnknown(),
				},
			},
			"serial_number": schema.StringAttribute{
				Description: "Certificate serial number issued by Apple.",
				Computed:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.UseStateForUnknown(),
				},
			},
			"expiration_date": schema.StringAttribute{
				Description: "ISO-8601 expiration timestamp of the certificate.",
				Computed:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.UseStateForUnknown(),
				},
			},
			"certificate_content": schema.StringAttribute{
				Description: "Base64-encoded DER certificate payload issued by Apple.",
				Computed:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.UseStateForUnknown(),
				},
			},
			"private_key_pem": schema.StringAttribute{
				Description: "Generated PEM private key captured once on creation when csr_content is omitted.",
				Computed:    true,
				Sensitive:   true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.UseStateForUnknown(),
				},
			},
			"p12_base64": schema.StringAttribute{
				Description: "Base64-encoded PKCS#12 archive captured once on creation when p12_password is set.",
				Computed:    true,
				Sensitive:   true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.UseStateForUnknown(),
				},
			},
		},
	}
}

func (r *certificateResource) Configure(_ context.Context, req resource.ConfigureRequest, resp *resource.ConfigureResponse) {
	r.client = providerutil.ExtractClient(req.ProviderData, &resp.Diagnostics)
}

func (r *certificateResource) Create(ctx context.Context, req resource.CreateRequest, resp *resource.CreateResponse) {
	var plan certificateResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}

	input := ascrunner.CertificateCreateInput{
		CertificateType: plan.CertificateType.ValueString(),
		CSRContent:      plan.CSRContent.ValueString(),
		CommonName:      plan.CommonName.ValueString(),
		PassTypeID:      plan.PassTypeID.ValueString(),
		MerchantID:      plan.MerchantID.ValueString(),
		P12Password:     plan.P12Password.ValueString(),
		P12Encoding:     plan.P12Encoding.ValueString(),
	}
	created, err := r.client.CreateCertificate(ctx, &input)
	if err != nil {
		resp.Diagnostics.AddError("Failed to create certificate", err.Error())
		return
	}

	if shouldSyncActivated(&plan, created) {
		updated, updateErr := r.client.UpdateCertificate(ctx, created.ID, plan.Activated.ValueBool())
		if updateErr != nil {
			resp.Diagnostics.AddError("Failed to set certificate activation state", updateErr.Error())
			return
		}
		updated.PrivateKeyPEM = created.PrivateKeyPEM
		updated.P12Base64 = created.P12Base64
		if updated.CertificateContent == "" {
			updated.CertificateContent = created.CertificateContent
		}
		created = updated
	}

	state := certificateModelFromCreate(&plan, created)
	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
}

func (r *certificateResource) Read(ctx context.Context, req resource.ReadRequest, resp *resource.ReadResponse) {
	var state certificateResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	cert, err := r.client.GetCertificate(ctx, state.ID.ValueString())
	if errors.Is(err, ascrunner.ErrNotFound) {
		resp.State.RemoveResource(ctx)
		return
	}
	if err != nil {
		resp.Diagnostics.AddError("Failed to read certificate", err.Error())
		return
	}

	next := certificateModelFromPriorState(&state, cert)
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *certificateResource) Update(ctx context.Context, req resource.UpdateRequest, resp *resource.UpdateResponse) {
	var plan, state certificateResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	updated, err := r.client.UpdateCertificate(ctx, state.ID.ValueString(), plan.Activated.ValueBool())
	if err != nil {
		resp.Diagnostics.AddError("Failed to update certificate", err.Error())
		return
	}

	next := certificateModelFromPriorState(&state, updated)
	if next.CertificateContent.IsNull() {
		next.CertificateContent = state.CertificateContent
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *certificateResource) Delete(ctx context.Context, req resource.DeleteRequest, resp *resource.DeleteResponse) {
	var state certificateResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	err := r.client.RevokeCertificate(ctx, state.ID.ValueString())
	if err != nil && !errors.Is(err, ascrunner.ErrNotFound) {
		resp.Diagnostics.AddError("Failed to revoke certificate", err.Error())
	}
}

func (r *certificateResource) ImportState(ctx context.Context, req resource.ImportStateRequest, resp *resource.ImportStateResponse) {
	resource.ImportStatePassthroughID(ctx, path.Root("id"), req, resp)
}

func shouldSyncActivated(plan *certificateResourceModel, cert *ascrunner.CertificateDetail) bool {
	if plan.Activated.IsNull() || plan.Activated.IsUnknown() {
		return false
	}
	return cert.Activated == nil || *cert.Activated != plan.Activated.ValueBool()
}

func certificateActivatedValue(cert *ascrunner.CertificateDetail) types.Bool {
	if cert.Activated == nil {
		return types.BoolNull()
	}
	return types.BoolValue(*cert.Activated)
}

func certificateModelFromCreate(plan *certificateResourceModel, cert *ascrunner.CertificateDetail) certificateResourceModel {
	return certificateResourceModel{
		ID:                 types.StringValue(cert.ID),
		CertificateType:    types.StringValue(cert.CertificateType),
		CSRContent:         plan.CSRContent,
		CommonName:         plan.CommonName,
		PassTypeID:         plan.PassTypeID,
		MerchantID:         plan.MerchantID,
		P12Password:        plan.P12Password,
		P12Encoding:        plan.P12Encoding,
		Activated:          certificateActivatedValue(cert),
		DisplayName:        providerutil.StringValueOrNull(cert.DisplayName),
		SerialNumber:       providerutil.StringValueOrNull(cert.SerialNumber),
		ExpirationDate:     providerutil.StringValueOrNull(cert.ExpirationDate),
		CertificateContent: providerutil.StringValueOrNull(cert.CertificateContent),
		PrivateKeyPEM:      providerutil.StringValueOrNull(cert.PrivateKeyPEM),
		P12Base64:          providerutil.StringValueOrNull(cert.P12Base64),
	}
}

func certificateModelFromPriorState(prior *certificateResourceModel, cert *ascrunner.CertificateDetail) certificateResourceModel {
	return certificateResourceModel{
		ID:                 types.StringValue(cert.ID),
		CertificateType:    types.StringValue(cert.CertificateType),
		CSRContent:         prior.CSRContent,
		CommonName:         prior.CommonName,
		PassTypeID:         prior.PassTypeID,
		MerchantID:         prior.MerchantID,
		P12Password:        prior.P12Password,
		P12Encoding:        prior.P12Encoding,
		Activated:          certificateActivatedValue(cert),
		DisplayName:        providerutil.StringValueOrNull(cert.DisplayName),
		SerialNumber:       providerutil.StringValueOrNull(cert.SerialNumber),
		ExpirationDate:     providerutil.StringValueOrNull(cert.ExpirationDate),
		CertificateContent: providerutil.StringValueOrNull(cert.CertificateContent),
		PrivateKeyPEM:      prior.PrivateKeyPEM,
		P12Base64:          prior.P12Base64,
	}
}
