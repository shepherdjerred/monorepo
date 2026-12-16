package provider

import (
	"context"
	"errors"
	"strings"

	"github.com/hashicorp/terraform-plugin-framework/path"
	"github.com/hashicorp/terraform-plugin-framework/resource"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/planmodifier"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/stringplanmodifier"
	"github.com/hashicorp/terraform-plugin-framework/types"

	"github.com/shepherdjerred/monorepo/packages/terraform-provider-apple/internal/ascrunner"
)

var (
	_ resource.Resource                = &betaAppLocalizationResource{}
	_ resource.ResourceWithConfigure   = &betaAppLocalizationResource{}
	_ resource.ResourceWithImportState = &betaAppLocalizationResource{}
)

type betaAppLocalizationResource struct {
	client *ascrunner.Client
}

type betaAppLocalizationResourceModel struct {
	ID               types.String `tfsdk:"id"`
	AppID            types.String `tfsdk:"app_id"`
	Locale           types.String `tfsdk:"locale"`
	Description      types.String `tfsdk:"description"`
	FeedbackEmail    types.String `tfsdk:"feedback_email"`
	MarketingURL     types.String `tfsdk:"marketing_url"`
	PrivacyPolicyURL types.String `tfsdk:"privacy_policy_url"`
}

// NewBetaAppLocalizationResource returns a resource managing TestFlight app localization metadata.
func NewBetaAppLocalizationResource() resource.Resource {
	return &betaAppLocalizationResource{}
}

func (r *betaAppLocalizationResource) Metadata(_ context.Context, req resource.MetadataRequest, resp *resource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_beta_app_localization"
}

func (r *betaAppLocalizationResource) Schema(_ context.Context, _ resource.SchemaRequest, resp *resource.SchemaResponse) {
	resp.Schema = schema.Schema{
		Description: "Manages TestFlight app localization metadata via the official App Store Connect REST API.",
		Attributes: map[string]schema.Attribute{
			"id": schema.StringAttribute{
				Description: "Opaque TestFlight app localization identifier.",
				Computed:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.UseStateForUnknown(),
				},
			},
			"app_id": schema.StringAttribute{
				Description: "App Store Connect application identifier.",
				Required:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.RequiresReplace(),
				},
			},
			"locale": schema.StringAttribute{
				Description: "BCP 47 locale identifier (for example, en-US).",
				Required:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.RequiresReplace(),
				},
			},
			"description": schema.StringAttribute{
				Description: "Localized TestFlight app description shown to beta testers.",
				Optional:    true,
			},
			"feedback_email": schema.StringAttribute{
				Description: "Contact email address for TestFlight beta feedback.",
				Optional:    true,
			},
			"marketing_url": schema.StringAttribute{
				Description: "Marketing URL displayed on the TestFlight app page.",
				Optional:    true,
			},
			"privacy_policy_url": schema.StringAttribute{
				Description: "Privacy policy URL displayed on the TestFlight app page.",
				Optional:    true,
			},
		},
	}
}

func (r *betaAppLocalizationResource) Configure(_ context.Context, req resource.ConfigureRequest, resp *resource.ConfigureResponse) {
	r.client = extractClient(req.ProviderData, &resp.Diagnostics)
}

func (r *betaAppLocalizationResource) Create(ctx context.Context, req resource.CreateRequest, resp *resource.CreateResponse) {
	var plan betaAppLocalizationResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}

	input := betaAppLocalizationFromModel(plan)
	created, err := r.client.CreateBetaAppLocalization(
		ctx,
		plan.AppID.ValueString(),
		&input,
	)
	if err != nil {
		resp.Diagnostics.AddError("Failed to create TestFlight app localization", err.Error())
		return
	}

	state := betaAppLocalizationModelFromAPI(plan.AppID.ValueString(), created)
	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
}

func (r *betaAppLocalizationResource) Read(ctx context.Context, req resource.ReadRequest, resp *resource.ReadResponse) {
	var state betaAppLocalizationResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	loc, err := r.client.GetBetaAppLocalization(ctx, state.ID.ValueString())
	if errors.Is(err, ascrunner.ErrNotFound) {
		resp.State.RemoveResource(ctx)
		return
	}
	if err != nil {
		resp.Diagnostics.AddError("Failed to read TestFlight app localization", err.Error())
		return
	}

	next := betaAppLocalizationModelFromAPI(state.AppID.ValueString(), loc)
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *betaAppLocalizationResource) Update(ctx context.Context, req resource.UpdateRequest, resp *resource.UpdateResponse) {
	var plan, state betaAppLocalizationResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	input := betaAppLocalizationFromModel(plan)
	updated, err := r.client.UpdateBetaAppLocalization(
		ctx,
		state.ID.ValueString(),
		&input,
	)
	if err != nil {
		resp.Diagnostics.AddError("Failed to update TestFlight app localization", err.Error())
		return
	}

	next := betaAppLocalizationModelFromAPI(plan.AppID.ValueString(), updated)
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *betaAppLocalizationResource) Delete(ctx context.Context, req resource.DeleteRequest, resp *resource.DeleteResponse) {
	var state betaAppLocalizationResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	err := r.client.DeleteBetaAppLocalization(ctx, state.ID.ValueString())
	if err != nil && !errors.Is(err, ascrunner.ErrNotFound) {
		resp.Diagnostics.AddError("Failed to delete TestFlight app localization", err.Error())
	}
}

func (r *betaAppLocalizationResource) ImportState(ctx context.Context, req resource.ImportStateRequest, resp *resource.ImportStateResponse) {
	appID, locID, ok := strings.Cut(req.ID, "/")
	if !ok || appID == "" || locID == "" {
		resp.Diagnostics.AddError(
			"Invalid TestFlight app localization import ID",
			"Expected import ID format: <app_id>/<localization_id>.",
		)
		return
	}

	resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root("app_id"), appID)...)
	resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root("id"), locID)...)
}

func betaAppLocalizationFromModel(m betaAppLocalizationResourceModel) ascrunner.BetaAppLocalization {
	return ascrunner.BetaAppLocalization{
		Locale:           m.Locale.ValueString(),
		Description:      m.Description.ValueString(),
		FeedbackEmail:    m.FeedbackEmail.ValueString(),
		MarketingURL:     m.MarketingURL.ValueString(),
		PrivacyPolicyURL: m.PrivacyPolicyURL.ValueString(),
	}
}

func betaAppLocalizationModelFromAPI(appID string, loc *ascrunner.BetaAppLocalization) betaAppLocalizationResourceModel {
	return betaAppLocalizationResourceModel{
		ID:               types.StringValue(loc.ID),
		AppID:            types.StringValue(appID),
		Locale:           types.StringValue(loc.Locale),
		Description:      stringValueOrNull(loc.Description),
		FeedbackEmail:    stringValueOrNull(loc.FeedbackEmail),
		MarketingURL:     stringValueOrNull(loc.MarketingURL),
		PrivacyPolicyURL: stringValueOrNull(loc.PrivacyPolicyURL),
	}
}
