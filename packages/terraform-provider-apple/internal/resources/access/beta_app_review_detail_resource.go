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
	_ resource.Resource                = &betaAppReviewDetailResource{}
	_ resource.ResourceWithConfigure   = &betaAppReviewDetailResource{}
	_ resource.ResourceWithImportState = &betaAppReviewDetailResource{}
)

type betaAppReviewDetailResource struct {
	client *ascrunner.Client
}

type betaAppReviewDetailResourceModel struct {
	ID                  types.String `tfsdk:"id"`
	AppID               types.String `tfsdk:"app_id"`
	ContactFirstName    types.String `tfsdk:"contact_first_name"`
	ContactLastName     types.String `tfsdk:"contact_last_name"`
	ContactPhone        types.String `tfsdk:"contact_phone"`
	ContactEmail        types.String `tfsdk:"contact_email"`
	DemoAccountName     types.String `tfsdk:"demo_account_name"`
	DemoAccountPassword types.String `tfsdk:"demo_account_password"`
	DemoAccountRequired types.Bool   `tfsdk:"demo_account_required"`
	Notes               types.String `tfsdk:"notes"`
}

// NewBetaAppReviewDetailResource returns a resource managing an app's TestFlight beta app review detail singleton.
func NewBetaAppReviewDetailResource() resource.Resource {
	return &betaAppReviewDetailResource{}
}

func (r *betaAppReviewDetailResource) Metadata(_ context.Context, req resource.MetadataRequest, resp *resource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_beta_app_review_detail"
}

func (r *betaAppReviewDetailResource) Schema(_ context.Context, _ resource.SchemaRequest, resp *resource.SchemaResponse) {
	resp.Schema = schema.Schema{
		Description: "Manages the auto-provisioned 1:1 TestFlight beta app review detail singleton for an App Store Connect app.",
		Attributes: map[string]schema.Attribute{
			"id": schema.StringAttribute{
				Description: "Opaque App Store Connect beta app review detail identifier.",
				Computed:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.UseStateForUnknown(),
				},
			},
			"app_id": schema.StringAttribute{
				Description: "App Store Connect application identifier owning this beta app review detail.",
				Required:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.RequiresReplace(),
				},
			},
			"contact_first_name": schema.StringAttribute{
				Description: "First name of the TestFlight App Review contact person.",
				Optional:    true,
				Computed:    true,
			},
			"contact_last_name": schema.StringAttribute{
				Description: "Last name of the TestFlight App Review contact person.",
				Optional:    true,
				Computed:    true,
			},
			"contact_phone": schema.StringAttribute{
				Description: "Phone number for the TestFlight App Review contact person.",
				Optional:    true,
				Computed:    true,
			},
			"contact_email": schema.StringAttribute{
				Description: "Email address for the TestFlight App Review contact person.",
				Optional:    true,
				Computed:    true,
			},
			"demo_account_name": schema.StringAttribute{
				Description: "Username for a demo account used by App Review when sign-in is required.",
				Optional:    true,
				Computed:    true,
			},
			"demo_account_password": schema.StringAttribute{
				Description: "Password for the App Review demo account (write-only; preserved from state on read).",
				Optional:    true,
				Sensitive:   true,
			},
			"demo_account_required": schema.BoolAttribute{
				Description: "Whether App Review requires a demo account to sign in to the app.",
				Optional:    true,
				Computed:    true,
			},
			"notes": schema.StringAttribute{
				Description: "Additional notes for Apple's TestFlight App Review team.",
				Optional:    true,
				Computed:    true,
			},
		},
	}
}

func (r *betaAppReviewDetailResource) Configure(_ context.Context, req resource.ConfigureRequest, resp *resource.ConfigureResponse) {
	r.client = providerutil.ExtractClient(req.ProviderData, &resp.Diagnostics)
}

func (r *betaAppReviewDetailResource) Create(ctx context.Context, req resource.CreateRequest, resp *resource.CreateResponse) {
	var plan betaAppReviewDetailResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}

	next, ok := r.applyBetaAppReviewDetail(ctx, &plan, &resp.Diagnostics)
	if !ok {
		return
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *betaAppReviewDetailResource) Read(ctx context.Context, req resource.ReadRequest, resp *resource.ReadResponse) {
	var state betaAppReviewDetailResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	detail, err := r.client.GetBetaAppReviewDetail(ctx, state.AppID.ValueString())
	if errors.Is(err, ascrunner.ErrNotFound) {
		resp.State.RemoveResource(ctx)
		return
	}
	if err != nil {
		resp.Diagnostics.AddError("Failed to read TestFlight beta app review detail", err.Error())
		return
	}

	next := betaAppReviewDetailModelFromAPI(state.AppID.ValueString(), state.DemoAccountPassword, detail)
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *betaAppReviewDetailResource) Update(ctx context.Context, req resource.UpdateRequest, resp *resource.UpdateResponse) {
	var plan betaAppReviewDetailResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}

	next, ok := r.applyBetaAppReviewDetail(ctx, &plan, &resp.Diagnostics)
	if !ok {
		return
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *betaAppReviewDetailResource) Delete(ctx context.Context, req resource.DeleteRequest, resp *resource.DeleteResponse) {
	var state betaAppReviewDetailResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	resp.Diagnostics.AddWarning(
		"TestFlight beta app review detail not deleted",
		fmt.Sprintf(
			"Beta app review details are auto-provisioned 1:1 singletons owned by App Store Connect app %q and cannot be deleted via Apple's API; removing apple_beta_app_review_detail from Terraform state only.",
			state.AppID.ValueString(),
		),
	)
}

func (r *betaAppReviewDetailResource) ImportState(ctx context.Context, req resource.ImportStateRequest, resp *resource.ImportStateResponse) {
	appID := strings.TrimSpace(req.ID)
	if appID == "" {
		resp.Diagnostics.AddError(
			"Invalid TestFlight beta app review detail import ID",
			"Expected import ID format: <app_id>.",
		)
		return
	}

	resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root("app_id"), appID)...)
}

func (r *betaAppReviewDetailResource) applyBetaAppReviewDetail(
	ctx context.Context,
	plan *betaAppReviewDetailResourceModel,
	diags *diag.Diagnostics,
) (betaAppReviewDetailResourceModel, bool) {
	appID := plan.AppID.ValueString()
	existing, err := r.client.GetBetaAppReviewDetail(ctx, appID)
	if err != nil {
		diags.AddError("Failed to look up TestFlight beta app review detail", err.Error())
		return betaAppReviewDetailResourceModel{}, false
	}

	input := betaAppReviewDetailInputFromModel(plan)
	detail := existing
	if hasBetaAppReviewDetailInput(&input) {
		updated, updateErr := r.client.UpdateBetaAppReviewDetail(ctx, existing.ID, &input)
		if updateErr != nil {
			diags.AddError("Failed to update TestFlight beta app review detail", updateErr.Error())
			return betaAppReviewDetailResourceModel{}, false
		}
		detail = updated
	}

	return betaAppReviewDetailModelFromAPI(appID, plan.DemoAccountPassword, detail), true
}

func betaAppReviewDetailInputFromModel(m *betaAppReviewDetailResourceModel) ascrunner.BetaAppReviewDetailInput {
	input := ascrunner.BetaAppReviewDetailInput{
		ContactFirstName:    knownStringValue(m.ContactFirstName),
		ContactLastName:     knownStringValue(m.ContactLastName),
		ContactPhone:        knownStringValue(m.ContactPhone),
		ContactEmail:        knownStringValue(m.ContactEmail),
		DemoAccountName:     knownStringValue(m.DemoAccountName),
		DemoAccountPassword: knownStringValue(m.DemoAccountPassword),
		Notes:               knownStringValue(m.Notes),
	}
	if !m.DemoAccountRequired.IsNull() && !m.DemoAccountRequired.IsUnknown() {
		v := m.DemoAccountRequired.ValueBool()
		input.DemoAccountRequired = &v
	}
	return input
}

func hasBetaAppReviewDetailInput(in *ascrunner.BetaAppReviewDetailInput) bool {
	return in.ContactFirstName != "" ||
		in.ContactLastName != "" ||
		in.ContactPhone != "" ||
		in.ContactEmail != "" ||
		in.DemoAccountName != "" ||
		in.DemoAccountPassword != "" ||
		in.DemoAccountRequired != nil ||
		in.Notes != ""
}

func knownStringValue(attr types.String) string {
	if attr.IsNull() || attr.IsUnknown() {
		return ""
	}
	return attr.ValueString()
}

func betaAppReviewDetailModelFromAPI(
	appID string,
	priorPassword types.String,
	d *ascrunner.BetaAppReviewDetail,
) betaAppReviewDetailResourceModel {
	return betaAppReviewDetailResourceModel{
		ID:                  types.StringValue(d.ID),
		AppID:               types.StringValue(appID),
		ContactFirstName:    providerutil.StringValueOrNull(d.ContactFirstName),
		ContactLastName:     providerutil.StringValueOrNull(d.ContactLastName),
		ContactPhone:        providerutil.StringValueOrNull(d.ContactPhone),
		ContactEmail:        providerutil.StringValueOrNull(d.ContactEmail),
		DemoAccountName:     providerutil.StringValueOrNull(d.DemoAccountName),
		DemoAccountPassword: priorPassword,
		DemoAccountRequired: types.BoolValue(d.DemoAccountRequired),
		Notes:               providerutil.StringValueOrNull(d.Notes),
	}
}
