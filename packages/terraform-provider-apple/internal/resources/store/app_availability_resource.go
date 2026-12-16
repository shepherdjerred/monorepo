package store

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"github.com/hashicorp/terraform-plugin-framework/path"
	"github.com/hashicorp/terraform-plugin-framework/resource"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/booldefault"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/boolplanmodifier"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/planmodifier"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/stringplanmodifier"
	"github.com/hashicorp/terraform-plugin-framework/types"

	"github.com/shepherdjerred/monorepo/packages/terraform-provider-apple/internal/ascrunner"
	"github.com/shepherdjerred/monorepo/packages/terraform-provider-apple/internal/providerutil"
)

var (
	_ resource.Resource                = &appAvailabilityResource{}
	_ resource.ResourceWithConfigure   = &appAvailabilityResource{}
	_ resource.ResourceWithImportState = &appAvailabilityResource{}
)

type appAvailabilityResource struct {
	client *ascrunner.Client
}

type appAvailabilityResourceModel struct {
	ID                        types.String `tfsdk:"id"`
	AppID                     types.String `tfsdk:"app_id"`
	AvailableInNewTerritories types.Bool   `tfsdk:"available_in_new_territories"`
	Territories               types.Set    `tfsdk:"territories"`
	Available                 types.Bool   `tfsdk:"available"`
}

// NewAppAvailabilityResource returns a resource managing App Store Connect app availability.
func NewAppAvailabilityResource() resource.Resource {
	return &appAvailabilityResource{}
}

func (r *appAvailabilityResource) Metadata(_ context.Context, req resource.MetadataRequest, resp *resource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_app_availability"
}

func (r *appAvailabilityResource) Schema(_ context.Context, _ resource.SchemaRequest, resp *resource.SchemaResponse) {
	resp.Schema = schema.Schema{
		Description: "Manages territory availability for an App Store Connect app.",
		Attributes: map[string]schema.Attribute{
			"id": schema.StringAttribute{
				Description: "Opaque App Store Connect app availability resource identifier.",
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
			"available_in_new_territories": schema.BoolAttribute{
				Description: "Whether the app is automatically made available in new App Store territories (immutable in the public API).",
				Required:    true,
				PlanModifiers: []planmodifier.Bool{
					boolplanmodifier.RequiresReplace(),
				},
			},
			"territories": schema.SetAttribute{
				Description: "Optional set of territory codes. When omitted or empty, --all-territories is applied.",
				Optional:    true,
				ElementType: types.StringType,
			},
			"available": schema.BoolAttribute{
				Description: "Whether the app is available in the selected territories (default: true).",
				Optional:    true,
				Computed:    true,
				Default:     booldefault.StaticBool(true),
			},
		},
	}
}

func (r *appAvailabilityResource) Configure(_ context.Context, req resource.ConfigureRequest, resp *resource.ConfigureResponse) {
	r.client = providerutil.ExtractClient(req.ProviderData, &resp.Diagnostics)
}

func (r *appAvailabilityResource) Create(ctx context.Context, req resource.CreateRequest, resp *resource.CreateResponse) {
	var plan appAvailabilityResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}

	territories, ok := providerutil.ExtractStringSet(ctx, plan.Territories, &resp.Diagnostics)
	if !ok {
		return
	}

	input := ascrunner.AppAvailabilityInput{
		AppID:                     plan.AppID.ValueString(),
		AvailableInNewTerritories: plan.AvailableInNewTerritories.ValueBool(),
		Available:                 plan.Available.ValueBool(),
		Territories:               territories,
	}
	created, err := r.client.CreateAppAvailability(ctx, &input)
	if err != nil {
		resp.Diagnostics.AddError("Failed to create app availability", err.Error())
		return
	}

	state := appAvailabilityResourceModel{
		ID:                        types.StringValue(created.ID),
		AppID:                     plan.AppID,
		AvailableInNewTerritories: types.BoolValue(created.AvailableInNewTerritories),
		Territories:               plan.Territories,
		Available:                 plan.Available,
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
}

func (r *appAvailabilityResource) Read(ctx context.Context, req resource.ReadRequest, resp *resource.ReadResponse) {
	var state appAvailabilityResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	avail, err := r.client.GetAppAvailability(ctx, state.AppID.ValueString())
	if errors.Is(err, ascrunner.ErrNotFound) {
		resp.State.RemoveResource(ctx)
		return
	}
	if err != nil {
		resp.Diagnostics.AddError("Failed to read app availability", err.Error())
		return
	}

	available := state.Available
	if available.IsNull() || available.IsUnknown() {
		available = types.BoolValue(true)
	}

	next := appAvailabilityResourceModel{
		ID:                        types.StringValue(avail.ID),
		AppID:                     state.AppID,
		AvailableInNewTerritories: types.BoolValue(avail.AvailableInNewTerritories),
		Territories:               state.Territories,
		Available:                 available,
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *appAvailabilityResource) Update(ctx context.Context, req resource.UpdateRequest, resp *resource.UpdateResponse) {
	var plan appAvailabilityResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}

	territories, ok := providerutil.ExtractStringSet(ctx, plan.Territories, &resp.Diagnostics)
	if !ok {
		return
	}

	input := ascrunner.AppAvailabilityInput{
		AppID:                     plan.AppID.ValueString(),
		AvailableInNewTerritories: plan.AvailableInNewTerritories.ValueBool(),
		Available:                 plan.Available.ValueBool(),
		Territories:               territories,
	}
	updated, err := r.client.EditAppAvailability(ctx, &input)
	if err != nil {
		resp.Diagnostics.AddError("Failed to update app availability", err.Error())
		return
	}

	next := appAvailabilityResourceModel{
		ID:                        types.StringValue(updated.ID),
		AppID:                     plan.AppID,
		AvailableInNewTerritories: types.BoolValue(updated.AvailableInNewTerritories),
		Territories:               plan.Territories,
		Available:                 plan.Available,
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *appAvailabilityResource) Delete(ctx context.Context, req resource.DeleteRequest, resp *resource.DeleteResponse) {
	var state appAvailabilityResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	resp.Diagnostics.AddWarning(
		"App availability not deleted",
		fmt.Sprintf(
			"App Store Connect does not support deleting app availability records; removing apple_app_availability for app %q from Terraform state only.",
			state.AppID.ValueString(),
		),
	)
}

func (r *appAvailabilityResource) ImportState(ctx context.Context, req resource.ImportStateRequest, resp *resource.ImportStateResponse) {
	appID := strings.TrimSpace(req.ID)
	if appID == "" {
		resp.Diagnostics.AddError(
			"Invalid app availability import ID",
			"Expected import ID format: <app_id>.",
		)
		return
	}

	resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root("app_id"), appID)...)
}
