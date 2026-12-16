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
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/stringdefault"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/stringplanmodifier"
	"github.com/hashicorp/terraform-plugin-framework/types"

	"github.com/shepherdjerred/monorepo/packages/terraform-provider-apple/internal/ascrunner"
	"github.com/shepherdjerred/monorepo/packages/terraform-provider-apple/internal/providerutil"
)

var (
	_ resource.Resource                   = &appPriceScheduleResource{}
	_ resource.ResourceWithConfigure      = &appPriceScheduleResource{}
	_ resource.ResourceWithImportState    = &appPriceScheduleResource{}
	_ resource.ResourceWithValidateConfig = &appPriceScheduleResource{}
)

type appPriceScheduleResource struct {
	client *ascrunner.Client
}

type appPriceScheduleResourceModel struct {
	ID            types.String `tfsdk:"id"`
	AppID         types.String `tfsdk:"app_id"`
	BaseTerritory types.String `tfsdk:"base_territory"`
	Free          types.Bool   `tfsdk:"free"`
	Price         types.String `tfsdk:"price"`
	Tier          types.Int64  `tfsdk:"tier"`
	PricePointID  types.String `tfsdk:"price_point_id"`
	StartDate     types.String `tfsdk:"start_date"`
}

// NewAppPriceScheduleResource returns a resource managing an App Store Connect app price schedule.
func NewAppPriceScheduleResource() resource.Resource {
	return &appPriceScheduleResource{}
}

func (r *appPriceScheduleResource) Metadata(_ context.Context, req resource.MetadataRequest, resp *resource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_app_price_schedule"
}

func (r *appPriceScheduleResource) Schema(_ context.Context, _ resource.SchemaRequest, resp *resource.SchemaResponse) {
	resp.Schema = schema.Schema{
		Description: "Manages the base territory and pricing tier/price point schedule for an App Store Connect app.",
		Attributes: map[string]schema.Attribute{
			"id": schema.StringAttribute{
				Description: "Opaque App Store Connect app price schedule identifier.",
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
			"base_territory": schema.StringAttribute{
				Description: "Base territory code for automatic price equalization (default: USA).",
				Optional:    true,
				Computed:    true,
				Default:     stringdefault.StaticString("USA"),
			},
			"free": schema.BoolAttribute{
				Description: "Set app price to Free ($0). Mutually exclusive with price, tier, and price_point_id.",
				Optional:    true,
			},
			"price": schema.StringAttribute{
				Description: "Customer price string in the base territory (for example, 4.99). Mutually exclusive with free, tier, and price_point_id.",
				Optional:    true,
			},
			"tier": schema.Int64Attribute{
				Description: "1-based App Store pricing tier number. Mutually exclusive with free, price, and price_point_id.",
				Optional:    true,
			},
			"price_point_id": schema.StringAttribute{
				Description: "Explicit App Store Connect appPricePoint ID. Mutually exclusive with free, price, and tier.",
				Optional:    true,
			},
			"start_date": schema.StringAttribute{
				Description: "Optional effective start date in YYYY-MM-DD format (US Pacific time). Preserved in state when Apple normalizes today's date to null.",
				Optional:    true,
			},
		},
	}
}

func (r *appPriceScheduleResource) Configure(_ context.Context, req resource.ConfigureRequest, resp *resource.ConfigureResponse) {
	r.client = providerutil.ExtractClient(req.ProviderData, &resp.Diagnostics)
}

func (r *appPriceScheduleResource) ValidateConfig(ctx context.Context, req resource.ValidateConfigRequest, resp *resource.ValidateConfigResponse) {
	var cfg appPriceScheduleResourceModel
	resp.Diagnostics.Append(req.Config.Get(ctx, &cfg)...)
	if resp.Diagnostics.HasError() {
		return
	}
	if cfg.Free.IsUnknown() || cfg.Price.IsUnknown() || cfg.Tier.IsUnknown() || cfg.PricePointID.IsUnknown() {
		return
	}

	selected := countPriceSelectors(&cfg)
	if selected != 1 {
		resp.Diagnostics.AddError(
			"Invalid price schedule selector",
			"Exactly one of free = true, price, tier, or price_point_id must be specified.",
		)
	}
}

func (r *appPriceScheduleResource) Create(ctx context.Context, req resource.CreateRequest, resp *resource.CreateResponse) {
	var plan appPriceScheduleResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}

	next, ok := r.applyPriceSchedule(ctx, &plan, &resp.Diagnostics)
	if !ok {
		return
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *appPriceScheduleResource) Read(ctx context.Context, req resource.ReadRequest, resp *resource.ReadResponse) {
	var state appPriceScheduleResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	sched, err := r.client.GetAppPriceSchedule(ctx, state.AppID.ValueString())
	if errors.Is(err, ascrunner.ErrNotFound) {
		resp.State.RemoveResource(ctx)
		return
	}
	if err != nil {
		resp.Diagnostics.AddError("Failed to read app price schedule", err.Error())
		return
	}

	next := mergePriceScheduleState(&state, sched)
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *appPriceScheduleResource) Update(ctx context.Context, req resource.UpdateRequest, resp *resource.UpdateResponse) {
	var plan appPriceScheduleResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}

	next, ok := r.applyPriceSchedule(ctx, &plan, &resp.Diagnostics)
	if !ok {
		return
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *appPriceScheduleResource) Delete(ctx context.Context, req resource.DeleteRequest, resp *resource.DeleteResponse) {
	var state appPriceScheduleResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	resp.Diagnostics.AddWarning(
		"App price schedule not deleted",
		fmt.Sprintf(
			"App Store Connect does not support deleting app price schedules; removing apple_app_price_schedule for app %q from Terraform state only.",
			state.AppID.ValueString(),
		),
	)
}

func (r *appPriceScheduleResource) ImportState(ctx context.Context, req resource.ImportStateRequest, resp *resource.ImportStateResponse) {
	appID := strings.TrimSpace(req.ID)
	if appID == "" {
		resp.Diagnostics.AddError(
			"Invalid app price schedule import ID",
			"Expected import ID format: <app_id>.",
		)
		return
	}

	resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root("app_id"), appID)...)
}

func (r *appPriceScheduleResource) applyPriceSchedule(
	ctx context.Context,
	plan *appPriceScheduleResourceModel,
	diags *diag.Diagnostics,
) (appPriceScheduleResourceModel, bool) {
	input := ascrunner.AppPriceScheduleInput{
		AppID:         plan.AppID.ValueString(),
		BaseTerritory: plan.BaseTerritory.ValueString(),
		Free:          !plan.Free.IsNull() && !plan.Free.IsUnknown() && plan.Free.ValueBool(),
		Price:         plan.Price.ValueString(),
		Tier:          plan.Tier.ValueInt64(),
		PricePointID:  plan.PricePointID.ValueString(),
		StartDate:     plan.StartDate.ValueString(),
	}

	created, err := r.client.CreateAppPriceSchedule(ctx, &input)
	if err != nil {
		diags.AddError("Failed to create app price schedule", err.Error())
		return appPriceScheduleResourceModel{}, false
	}

	return mergePriceScheduleState(plan, created), true
}

func mergePriceScheduleState(prior *appPriceScheduleResourceModel, api *ascrunner.AppPriceSchedule) appPriceScheduleResourceModel {
	baseTerritory := prior.BaseTerritory
	if api.BaseTerritory != "" {
		baseTerritory = types.StringValue(api.BaseTerritory)
	} else if baseTerritory.IsNull() || baseTerritory.IsUnknown() {
		baseTerritory = types.StringValue("USA")
	}

	return appPriceScheduleResourceModel{
		ID:            types.StringValue(api.ID),
		AppID:         prior.AppID,
		BaseTerritory: baseTerritory,
		Free:          prior.Free,
		Price:         prior.Price,
		Tier:          prior.Tier,
		PricePointID:  prior.PricePointID,
		StartDate:     prior.StartDate,
	}
}

func countPriceSelectors(m *appPriceScheduleResourceModel) int {
	count := 0
	if !m.Free.IsNull() && m.Free.ValueBool() {
		count++
	}
	if !m.Price.IsNull() && m.Price.ValueString() != "" {
		count++
	}
	if !m.Tier.IsNull() && m.Tier.ValueInt64() > 0 {
		count++
	}
	if !m.PricePointID.IsNull() && m.PricePointID.ValueString() != "" {
		count++
	}
	return count
}
