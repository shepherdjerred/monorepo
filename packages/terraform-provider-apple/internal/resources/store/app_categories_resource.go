package store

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
	_ resource.Resource                = &appCategoriesResource{}
	_ resource.ResourceWithConfigure   = &appCategoriesResource{}
	_ resource.ResourceWithImportState = &appCategoriesResource{}
)

type appCategoriesResource struct {
	client *ascrunner.Client
}

type appCategoriesResourceModel struct {
	ID                      types.String `tfsdk:"id"`
	AppID                   types.String `tfsdk:"app_id"`
	PrimaryCategory         types.String `tfsdk:"primary_category"`
	PrimarySubcategoryOne   types.String `tfsdk:"primary_subcategory_one"`
	PrimarySubcategoryTwo   types.String `tfsdk:"primary_subcategory_two"`
	SecondaryCategory       types.String `tfsdk:"secondary_category"`
	SecondarySubcategoryOne types.String `tfsdk:"secondary_subcategory_one"`
	SecondarySubcategoryTwo types.String `tfsdk:"secondary_subcategory_two"`
}

// NewAppCategoriesResource returns a resource managing an app's App Store categories.
func NewAppCategoriesResource() resource.Resource {
	return &appCategoriesResource{}
}

func (r *appCategoriesResource) Metadata(_ context.Context, req resource.MetadataRequest, resp *resource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_app_categories"
}

func (r *appCategoriesResource) Schema(_ context.Context, _ resource.SchemaRequest, resp *resource.SchemaResponse) {
	resp.Schema = schema.Schema{
		Description: "Manages primary and secondary App Store categories on an app's editable appInfo record.",
		Attributes: map[string]schema.Attribute{
			"id": schema.StringAttribute{
				Description: "Opaque App Store Connect appInfo resource identifier.",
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
			"primary_category": schema.StringAttribute{
				Description: "Primary App Store category identifier (for example, PRODUCTIVITY or GAMES).",
				Required:    true,
			},
			"primary_subcategory_one": schema.StringAttribute{
				Description: "Optional first subcategory identifier for the primary category.",
				Optional:    true,
			},
			"primary_subcategory_two": schema.StringAttribute{
				Description: "Optional second subcategory identifier for the primary category.",
				Optional:    true,
			},
			"secondary_category": schema.StringAttribute{
				Description: "Optional secondary App Store category identifier.",
				Optional:    true,
			},
			"secondary_subcategory_one": schema.StringAttribute{
				Description: "Optional first subcategory identifier for the secondary category.",
				Optional:    true,
			},
			"secondary_subcategory_two": schema.StringAttribute{
				Description: "Optional second subcategory identifier for the secondary category.",
				Optional:    true,
			},
		},
	}
}

func (r *appCategoriesResource) Configure(_ context.Context, req resource.ConfigureRequest, resp *resource.ConfigureResponse) {
	r.client = providerutil.ExtractClient(req.ProviderData, &resp.Diagnostics)
}

func (r *appCategoriesResource) Create(ctx context.Context, req resource.CreateRequest, resp *resource.CreateResponse) {
	var plan appCategoriesResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}

	next, ok := r.applyCategories(ctx, &plan, &resp.Diagnostics)
	if !ok {
		return
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *appCategoriesResource) Read(ctx context.Context, req resource.ReadRequest, resp *resource.ReadResponse) {
	var state appCategoriesResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	cat, err := r.client.GetAppCategories(ctx, state.AppID.ValueString())
	if errors.Is(err, ascrunner.ErrNotFound) {
		resp.State.RemoveResource(ctx)
		return
	}
	if err != nil {
		resp.Diagnostics.AddError("Failed to read app categories", err.Error())
		return
	}

	next := mergeAppCategoriesState(&state, cat)
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *appCategoriesResource) Update(ctx context.Context, req resource.UpdateRequest, resp *resource.UpdateResponse) {
	var plan appCategoriesResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}

	next, ok := r.applyCategories(ctx, &plan, &resp.Diagnostics)
	if !ok {
		return
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *appCategoriesResource) Delete(ctx context.Context, req resource.DeleteRequest, resp *resource.DeleteResponse) {
	var state appCategoriesResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	resp.Diagnostics.AddWarning(
		"App categories not deleted",
		fmt.Sprintf(
			"App Store Connect app categories belong to the singleton appInfo record and cannot be deleted; removing apple_app_categories for app %q from Terraform state only.",
			state.AppID.ValueString(),
		),
	)
}

func (r *appCategoriesResource) ImportState(ctx context.Context, req resource.ImportStateRequest, resp *resource.ImportStateResponse) {
	appID := strings.TrimSpace(req.ID)
	if appID == "" {
		resp.Diagnostics.AddError(
			"Invalid app categories import ID",
			"Expected import ID format: <app_id>.",
		)
		return
	}

	resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root("app_id"), appID)...)
}

func (r *appCategoriesResource) applyCategories(
	ctx context.Context,
	plan *appCategoriesResourceModel,
	diags *diag.Diagnostics,
) (appCategoriesResourceModel, bool) {
	appID := plan.AppID.ValueString()
	input := ascrunner.AppCategories{
		PrimaryCategory:         plan.PrimaryCategory.ValueString(),
		PrimarySubcategoryOne:   plan.PrimarySubcategoryOne.ValueString(),
		PrimarySubcategoryTwo:   plan.PrimarySubcategoryTwo.ValueString(),
		SecondaryCategory:       plan.SecondaryCategory.ValueString(),
		SecondarySubcategoryOne: plan.SecondarySubcategoryOne.ValueString(),
		SecondarySubcategoryTwo: plan.SecondarySubcategoryTwo.ValueString(),
	}

	updated, err := r.client.SetAppCategories(ctx, appID, &input)
	if err != nil {
		diags.AddError("Failed to set app categories", err.Error())
		return appCategoriesResourceModel{}, false
	}

	if updated.AppInfoID == "" {
		refreshed, readErr := r.client.GetAppCategories(ctx, appID)
		if readErr != nil {
			diags.AddError("Failed to resolve appInfo ID after setting categories", readErr.Error())
			return appCategoriesResourceModel{}, false
		}
		updated = refreshed
	}

	return mergeAppCategoriesState(plan, updated), true
}

func mergeAppCategoriesState(prior *appCategoriesResourceModel, api *ascrunner.AppCategories) appCategoriesResourceModel {
	id := prior.ID
	if api.AppInfoID != "" {
		id = types.StringValue(api.AppInfoID)
	}
	return appCategoriesResourceModel{
		ID:                      id,
		AppID:                   prior.AppID,
		PrimaryCategory:         preferAPIStringOrPrior(api.PrimaryCategory, prior.PrimaryCategory),
		PrimarySubcategoryOne:   preferAPIStringOrPrior(api.PrimarySubcategoryOne, prior.PrimarySubcategoryOne),
		PrimarySubcategoryTwo:   preferAPIStringOrPrior(api.PrimarySubcategoryTwo, prior.PrimarySubcategoryTwo),
		SecondaryCategory:       preferAPIStringOrPrior(api.SecondaryCategory, prior.SecondaryCategory),
		SecondarySubcategoryOne: preferAPIStringOrPrior(api.SecondarySubcategoryOne, prior.SecondarySubcategoryOne),
		SecondarySubcategoryTwo: preferAPIStringOrPrior(api.SecondarySubcategoryTwo, prior.SecondarySubcategoryTwo),
	}
}

func preferAPIStringOrPrior(apiVal string, prior types.String) types.String {
	if apiVal != "" {
		return types.StringValue(apiVal)
	}
	if !prior.IsNull() && !prior.IsUnknown() {
		return prior
	}
	return types.StringNull()
}
