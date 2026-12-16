package store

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
	"github.com/shepherdjerred/monorepo/packages/terraform-provider-apple/internal/providerutil"
)

var (
	_ resource.Resource                = &subscriptionGroupResource{}
	_ resource.ResourceWithConfigure   = &subscriptionGroupResource{}
	_ resource.ResourceWithImportState = &subscriptionGroupResource{}
)

type subscriptionGroupResource struct {
	client *ascrunner.Client
}

type subscriptionGroupResourceModel struct {
	ID            types.String `tfsdk:"id"`
	AppID         types.String `tfsdk:"app_id"`
	ReferenceName types.String `tfsdk:"reference_name"`
}

// NewSubscriptionGroupResource returns a resource managing an App Store Connect subscription group.
func NewSubscriptionGroupResource() resource.Resource {
	return &subscriptionGroupResource{}
}

func (r *subscriptionGroupResource) Metadata(_ context.Context, req resource.MetadataRequest, resp *resource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_subscription_group"
}

func (r *subscriptionGroupResource) Schema(_ context.Context, _ resource.SchemaRequest, resp *resource.SchemaResponse) {
	resp.Schema = schema.Schema{
		Description: "Manages an App Store Connect auto-renewable subscription group.",
		Attributes: map[string]schema.Attribute{
			"id": schema.StringAttribute{
				Description: "Opaque App Store Connect subscription group identifier.",
				Computed:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.UseStateForUnknown(),
				},
			},
			"app_id": schema.StringAttribute{
				Description: "App Store Connect application identifier owning this subscription group.",
				Required:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.RequiresReplace(),
				},
			},
			"reference_name": schema.StringAttribute{
				Description: "Internal reference name for the subscription group in App Store Connect.",
				Required:    true,
			},
		},
	}
}

func (r *subscriptionGroupResource) Configure(_ context.Context, req resource.ConfigureRequest, resp *resource.ConfigureResponse) {
	r.client = providerutil.ExtractClient(req.ProviderData, &resp.Diagnostics)
}

func (r *subscriptionGroupResource) Create(ctx context.Context, req resource.CreateRequest, resp *resource.CreateResponse) {
	var plan subscriptionGroupResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}

	created, err := r.client.CreateSubscriptionGroup(ctx, plan.AppID.ValueString(), plan.ReferenceName.ValueString())
	if err != nil {
		resp.Diagnostics.AddError("Failed to create subscription group", err.Error())
		return
	}

	state := subscriptionGroupResourceModel{
		ID:            types.StringValue(created.ID),
		AppID:         plan.AppID,
		ReferenceName: types.StringValue(created.ReferenceName),
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
}

func (r *subscriptionGroupResource) Read(ctx context.Context, req resource.ReadRequest, resp *resource.ReadResponse) {
	var state subscriptionGroupResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	group, err := r.client.GetSubscriptionGroup(ctx, state.ID.ValueString())
	if errors.Is(err, ascrunner.ErrNotFound) {
		resp.State.RemoveResource(ctx)
		return
	}
	if err != nil {
		resp.Diagnostics.AddError("Failed to read subscription group", err.Error())
		return
	}

	next := subscriptionGroupResourceModel{
		ID:            types.StringValue(group.ID),
		AppID:         state.AppID,
		ReferenceName: types.StringValue(group.ReferenceName),
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *subscriptionGroupResource) Update(ctx context.Context, req resource.UpdateRequest, resp *resource.UpdateResponse) {
	var plan, state subscriptionGroupResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	updated, err := r.client.UpdateSubscriptionGroup(ctx, state.ID.ValueString(), plan.ReferenceName.ValueString())
	if err != nil {
		resp.Diagnostics.AddError("Failed to update subscription group", err.Error())
		return
	}

	next := subscriptionGroupResourceModel{
		ID:            types.StringValue(updated.ID),
		AppID:         plan.AppID,
		ReferenceName: types.StringValue(updated.ReferenceName),
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *subscriptionGroupResource) Delete(ctx context.Context, req resource.DeleteRequest, resp *resource.DeleteResponse) {
	var state subscriptionGroupResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	err := r.client.DeleteSubscriptionGroup(ctx, state.ID.ValueString())
	if err != nil && !errors.Is(err, ascrunner.ErrNotFound) {
		resp.Diagnostics.AddError("Failed to delete subscription group", err.Error())
	}
}

func (r *subscriptionGroupResource) ImportState(ctx context.Context, req resource.ImportStateRequest, resp *resource.ImportStateResponse) {
	appID, groupID, ok := strings.Cut(req.ID, "/")
	if !ok || appID == "" || groupID == "" {
		resp.Diagnostics.AddError(
			"Invalid subscription group import ID",
			"Expected import ID format: <app_id>/<id>.",
		)
		return
	}

	resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root("app_id"), appID)...)
	resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root("id"), groupID)...)
}
