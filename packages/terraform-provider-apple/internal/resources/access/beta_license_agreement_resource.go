package access

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"github.com/hashicorp/terraform-plugin-framework/diag"
	"github.com/hashicorp/terraform-plugin-framework/path"
	"github.com/hashicorp/terraform-plugin-framework/resource"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/planmodifier"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/stringplanmodifier"
	"github.com/hashicorp/terraform-plugin-framework/types"

	"github.com/shepherdjerred/monorepo/packages/terraform-provider-apple/internal/ascrunner"
	"github.com/shepherdjerred/monorepo/packages/terraform-provider-apple/internal/providerutil"
)

var (
	_ resource.Resource                = &betaLicenseAgreementResource{}
	_ resource.ResourceWithConfigure   = &betaLicenseAgreementResource{}
	_ resource.ResourceWithImportState = &betaLicenseAgreementResource{}
)

type betaLicenseAgreementResource struct {
	client *ascrunner.Client
}

type betaLicenseAgreementResourceModel struct {
	ID            types.String `tfsdk:"id"`
	AppID         types.String `tfsdk:"app_id"`
	AgreementText types.String `tfsdk:"agreement_text"`
}

// NewBetaLicenseAgreementResource returns a resource managing an app's TestFlight beta license agreement singleton.
func NewBetaLicenseAgreementResource() resource.Resource {
	return &betaLicenseAgreementResource{}
}

func (r *betaLicenseAgreementResource) Metadata(_ context.Context, req resource.MetadataRequest, resp *resource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_beta_license_agreement"
}

func (r *betaLicenseAgreementResource) Schema(_ context.Context, _ resource.SchemaRequest, resp *resource.SchemaResponse) {
	resp.Schema = schema.Schema{
		Description: "Manages the 1:1 TestFlight beta license agreement singleton for an App Store Connect app.",
		Attributes: map[string]schema.Attribute{
			"id": schema.StringAttribute{
				Description: "Opaque App Store Connect beta license agreement identifier.",
				Computed:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.UseStateForUnknown(),
				},
			},
			"app_id": schema.StringAttribute{
				Description: "App Store Connect application identifier owning this beta license agreement.",
				Required:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.RequiresReplace(),
				},
			},
			"agreement_text": schema.StringAttribute{
				Description: "License agreement text presented to TestFlight beta testers.",
				Required:    true,
			},
		},
	}
}

func (r *betaLicenseAgreementResource) Configure(_ context.Context, req resource.ConfigureRequest, resp *resource.ConfigureResponse) {
	r.client = providerutil.ExtractClient(req.ProviderData, &resp.Diagnostics)
}

func (r *betaLicenseAgreementResource) Create(ctx context.Context, req resource.CreateRequest, resp *resource.CreateResponse) {
	var plan betaLicenseAgreementResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}

	next, ok := r.applyBetaLicenseAgreement(ctx, &plan, &resp.Diagnostics)
	if !ok {
		return
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *betaLicenseAgreementResource) Read(ctx context.Context, req resource.ReadRequest, resp *resource.ReadResponse) {
	var state betaLicenseAgreementResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	agreement, err := r.client.GetBetaLicenseAgreement(ctx, state.AppID.ValueString())
	if errors.Is(err, ascrunner.ErrNotFound) {
		resp.State.RemoveResource(ctx)
		return
	}
	if err != nil {
		resp.Diagnostics.AddError("Failed to read TestFlight beta license agreement", err.Error())
		return
	}

	next := betaLicenseAgreementModelFromAPI(state.AppID.ValueString(), agreement)
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *betaLicenseAgreementResource) Update(ctx context.Context, req resource.UpdateRequest, resp *resource.UpdateResponse) {
	var plan betaLicenseAgreementResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}

	next, ok := r.applyBetaLicenseAgreement(ctx, &plan, &resp.Diagnostics)
	if !ok {
		return
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *betaLicenseAgreementResource) Delete(ctx context.Context, req resource.DeleteRequest, resp *resource.DeleteResponse) {
	var state betaLicenseAgreementResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	resp.Diagnostics.AddWarning(
		"TestFlight beta license agreement not deleted",
		fmt.Sprintf(
			"Beta license agreements are 1:1 singletons owned by App Store Connect app %q and cannot be deleted via Apple's API; removing apple_beta_license_agreement from Terraform state only.",
			state.AppID.ValueString(),
		),
	)
}

func (r *betaLicenseAgreementResource) ImportState(ctx context.Context, req resource.ImportStateRequest, resp *resource.ImportStateResponse) {
	appID := strings.TrimSpace(req.ID)
	if appID == "" {
		resp.Diagnostics.AddError(
			"Invalid TestFlight beta license agreement import ID",
			"Expected import ID format: <app_id>.",
		)
		return
	}

	resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root("app_id"), appID)...)
}

func (r *betaLicenseAgreementResource) applyBetaLicenseAgreement(
	ctx context.Context,
	plan *betaLicenseAgreementResourceModel,
	diags *diag.Diagnostics,
) (betaLicenseAgreementResourceModel, bool) {
	appID := plan.AppID.ValueString()
	existing, err := r.client.GetBetaLicenseAgreement(ctx, appID)
	if err != nil {
		diags.AddError("Failed to look up TestFlight beta license agreement", err.Error())
		return betaLicenseAgreementResourceModel{}, false
	}

	updated, err := r.client.UpdateBetaLicenseAgreement(ctx, existing.ID, plan.AgreementText.ValueString())
	if err != nil {
		diags.AddError("Failed to update TestFlight beta license agreement", err.Error())
		return betaLicenseAgreementResourceModel{}, false
	}

	return betaLicenseAgreementModelFromAPI(appID, updated), true
}

func betaLicenseAgreementModelFromAPI(appID string, a *ascrunner.BetaLicenseAgreement) betaLicenseAgreementResourceModel {
	return betaLicenseAgreementResourceModel{
		ID:            types.StringValue(a.ID),
		AppID:         types.StringValue(appID),
		AgreementText: types.StringValue(a.AgreementText),
	}
}
