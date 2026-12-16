package signing

import (
	"context"
	"errors"

	"github.com/hashicorp/terraform-plugin-framework-validators/setvalidator"
	"github.com/hashicorp/terraform-plugin-framework/diag"
	"github.com/hashicorp/terraform-plugin-framework/path"
	"github.com/hashicorp/terraform-plugin-framework/resource"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/planmodifier"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/setplanmodifier"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/stringplanmodifier"
	"github.com/hashicorp/terraform-plugin-framework/schema/validator"
	"github.com/hashicorp/terraform-plugin-framework/types"

	"github.com/shepherdjerred/monorepo/packages/terraform-provider-apple/internal/ascrunner"
	"github.com/shepherdjerred/monorepo/packages/terraform-provider-apple/internal/providerutil"
)

var (
	_ resource.Resource                = &profileResource{}
	_ resource.ResourceWithConfigure   = &profileResource{}
	_ resource.ResourceWithImportState = &profileResource{}
)

type profileResource struct {
	client *ascrunner.Client
}

type profileResourceModel struct {
	ID             types.String `tfsdk:"id"`
	Name           types.String `tfsdk:"name"`
	ProfileType    types.String `tfsdk:"profile_type"`
	BundleID       types.String `tfsdk:"bundle_id"`
	CertificateIDs types.Set    `tfsdk:"certificate_ids"`
	DeviceIDs      types.Set    `tfsdk:"device_ids"`
	UUID           types.String `tfsdk:"uuid"`
	ProfileState   types.String `tfsdk:"profile_state"`
	ExpirationDate types.String `tfsdk:"expiration_date"`
	ProfileContent types.String `tfsdk:"profile_content"`
}

// NewProfileResource returns a resource managing an App Store Connect provisioning profile.
func NewProfileResource() resource.Resource {
	return &profileResource{}
}

func (r *profileResource) Metadata(_ context.Context, req resource.MetadataRequest, resp *resource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_profile"
}

func (r *profileResource) Schema(_ context.Context, _ resource.SchemaRequest, resp *resource.SchemaResponse) {
	resp.Schema = schema.Schema{
		Description: "Manages an App Store Connect provisioning profile via the official REST API.",
		Attributes: map[string]schema.Attribute{
			"id": schema.StringAttribute{
				Description: "Opaque App Store Connect provisioning profile resource identifier.",
				Computed:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.UseStateForUnknown(),
				},
			},
			"name": schema.StringAttribute{
				Description: "Human-readable name for the provisioning profile.",
				Required:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.RequiresReplace(),
				},
			},
			"profile_type": schema.StringAttribute{
				Description: "Provisioning profile type (for example, IOS_APP_DEVELOPMENT, IOS_APP_STORE).",
				Required:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.RequiresReplace(),
				},
			},
			"bundle_id": schema.StringAttribute{
				Description: "Opaque App Store Connect Bundle ID resource identifier.",
				Required:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.RequiresReplace(),
				},
			},
			"certificate_ids": schema.SetAttribute{
				Description: "Set of signing certificate resource identifiers included in the profile.",
				Required:    true,
				ElementType: types.StringType,
				PlanModifiers: []planmodifier.Set{
					setplanmodifier.RequiresReplace(),
				},
				Validators: []validator.Set{
					setvalidator.SizeAtLeast(1),
				},
			},
			"device_ids": schema.SetAttribute{
				Description: "Optional set of registered device resource identifiers included in the profile.",
				Optional:    true,
				ElementType: types.StringType,
				PlanModifiers: []planmodifier.Set{
					setplanmodifier.RequiresReplace(),
				},
			},
			"uuid": schema.StringAttribute{
				Description: "Provisioning profile UUID assigned by Apple.",
				Computed:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.UseStateForUnknown(),
				},
			},
			"profile_state": schema.StringAttribute{
				Description: "Current provisioning profile state reported by Apple (for example, ACTIVE, INVALID).",
				Computed:    true,
			},
			"expiration_date": schema.StringAttribute{
				Description: "ISO-8601 expiration timestamp of the provisioning profile.",
				Computed:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.UseStateForUnknown(),
				},
			},
			"profile_content": schema.StringAttribute{
				Description: "Base64-encoded .mobileprovision payload issued by Apple.",
				Computed:    true,
				Sensitive:   true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.UseStateForUnknown(),
				},
			},
		},
	}
}

func (r *profileResource) Configure(_ context.Context, req resource.ConfigureRequest, resp *resource.ConfigureResponse) {
	r.client = providerutil.ExtractClient(req.ProviderData, &resp.Diagnostics)
}

func (r *profileResource) Create(ctx context.Context, req resource.CreateRequest, resp *resource.CreateResponse) {
	var plan profileResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}

	var certIDs []string
	resp.Diagnostics.Append(plan.CertificateIDs.ElementsAs(ctx, &certIDs, false)...)
	var deviceIDs []string
	if !plan.DeviceIDs.IsNull() && !plan.DeviceIDs.IsUnknown() {
		resp.Diagnostics.Append(plan.DeviceIDs.ElementsAs(ctx, &deviceIDs, false)...)
	}
	if resp.Diagnostics.HasError() {
		return
	}

	input := ascrunner.ProfileCreateInput{
		Name:           plan.Name.ValueString(),
		ProfileType:    plan.ProfileType.ValueString(),
		BundleID:       plan.BundleID.ValueString(),
		CertificateIDs: certIDs,
		DeviceIDs:      deviceIDs,
	}
	created, err := r.client.CreateProfile(ctx, &input)
	if err != nil {
		resp.Diagnostics.AddError("Failed to create provisioning profile", err.Error())
		return
	}

	state, diags := profileModelFromAPI(ctx, created, &plan)
	resp.Diagnostics.Append(diags...)
	if resp.Diagnostics.HasError() {
		return
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
}

func (r *profileResource) Read(ctx context.Context, req resource.ReadRequest, resp *resource.ReadResponse) {
	var state profileResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	profile, err := r.client.GetProfile(ctx, state.ID.ValueString())
	if errors.Is(err, ascrunner.ErrNotFound) {
		resp.State.RemoveResource(ctx)
		return
	}
	if err != nil {
		resp.Diagnostics.AddError("Failed to read provisioning profile", err.Error())
		return
	}

	next, diags := profileModelFromAPI(ctx, profile, &state)
	resp.Diagnostics.Append(diags...)
	if resp.Diagnostics.HasError() {
		return
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *profileResource) Update(_ context.Context, _ resource.UpdateRequest, resp *resource.UpdateResponse) {
	resp.Diagnostics.AddError(
		"Provisioning profile does not support in-place updates",
		"App Store Connect provisioning profiles are immutable and require replacement when modified.",
	)
}

func (r *profileResource) Delete(ctx context.Context, req resource.DeleteRequest, resp *resource.DeleteResponse) {
	var state profileResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	err := r.client.DeleteProfile(ctx, state.ID.ValueString())
	if err != nil && !errors.Is(err, ascrunner.ErrNotFound) {
		resp.Diagnostics.AddError("Failed to delete provisioning profile", err.Error())
	}
}

func (r *profileResource) ImportState(ctx context.Context, req resource.ImportStateRequest, resp *resource.ImportStateResponse) {
	resource.ImportStatePassthroughID(ctx, path.Root("id"), req, resp)
}

func profileModelFromAPI(
	ctx context.Context,
	p *ascrunner.ProfileDetail,
	prior *profileResourceModel,
) (profileResourceModel, diag.Diagnostics) {
	var diags diag.Diagnostics

	bundleID := prior.BundleID
	if p.BundleID != "" {
		bundleID = types.StringValue(p.BundleID)
	}

	certSet, certDiags := stringSetOrFallback(ctx, p.CertificateIDs, prior.CertificateIDs)
	diags.Append(certDiags...)

	deviceSet, deviceDiags := stringSetOrFallback(ctx, p.DeviceIDs, prior.DeviceIDs)
	diags.Append(deviceDiags...)

	if diags.HasError() {
		return profileResourceModel{}, diags
	}

	return profileResourceModel{
		ID:             types.StringValue(p.ID),
		Name:           types.StringValue(p.Name),
		ProfileType:    types.StringValue(p.ProfileType),
		BundleID:       bundleID,
		CertificateIDs: certSet,
		DeviceIDs:      deviceSet,
		UUID:           providerutil.StringValueOrNull(p.UUID),
		ProfileState:   providerutil.StringValueOrNull(p.ProfileState),
		ExpirationDate: providerutil.StringValueOrNull(p.ExpirationDate),
		ProfileContent: providerutil.StringValueOrNull(p.ProfileContent),
	}, diags
}

func stringSetOrFallback(ctx context.Context, values []string, fallback types.Set) (types.Set, diag.Diagnostics) {
	if len(values) > 0 {
		return types.SetValueFrom(ctx, types.StringType, values)
	}
	if !fallback.IsUnknown() {
		return fallback, nil
	}
	return types.SetNull(types.StringType), nil
}
