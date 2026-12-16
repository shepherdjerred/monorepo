package store

import (
	"context"
	"errors"
	"strings"

	"github.com/hashicorp/terraform-plugin-framework-validators/stringvalidator"
	"github.com/hashicorp/terraform-plugin-framework/path"
	"github.com/hashicorp/terraform-plugin-framework/resource"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/planmodifier"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/stringplanmodifier"
	"github.com/hashicorp/terraform-plugin-framework/schema/validator"
	"github.com/hashicorp/terraform-plugin-framework/types"

	"github.com/shepherdjerred/monorepo/packages/terraform-provider-apple/internal/ascrunner"
	"github.com/shepherdjerred/monorepo/packages/terraform-provider-apple/internal/providerutil"
)

var (
	_ resource.Resource                = &subscriptionResource{}
	_ resource.ResourceWithConfigure   = &subscriptionResource{}
	_ resource.ResourceWithImportState = &subscriptionResource{}
)

type subscriptionResource struct {
	client *ascrunner.Client
}

type subscriptionResourceModel struct {
	ID                 types.String `tfsdk:"id"`
	GroupID            types.String `tfsdk:"group_id"`
	ProductID          types.String `tfsdk:"product_id"`
	ReferenceName      types.String `tfsdk:"reference_name"`
	SubscriptionPeriod types.String `tfsdk:"subscription_period"`
	GroupLevel         types.Int64  `tfsdk:"group_level"`
	FamilySharable     types.Bool   `tfsdk:"family_sharable"`
	ReviewNote         types.String `tfsdk:"review_note"`
	State              types.String `tfsdk:"state"`
}

// NewSubscriptionResource returns a resource managing an App Store Connect auto-renewable subscription.
func NewSubscriptionResource() resource.Resource {
	return &subscriptionResource{}
}

func (r *subscriptionResource) Metadata(_ context.Context, req resource.MetadataRequest, resp *resource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_subscription"
}

func (r *subscriptionResource) Schema(_ context.Context, _ resource.SchemaRequest, resp *resource.SchemaResponse) {
	resp.Schema = schema.Schema{
		Description: "Manages an App Store Connect auto-renewable subscription inside a subscription group.",
		Attributes: map[string]schema.Attribute{
			"id": schema.StringAttribute{
				Description: "Opaque App Store Connect subscription identifier.",
				Computed:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.UseStateForUnknown(),
				},
			},
			"group_id": schema.StringAttribute{
				Description: "Opaque App Store Connect subscription group identifier.",
				Required:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.RequiresReplace(),
				},
			},
			"product_id": schema.StringAttribute{
				Description: "Unique subscription product identifier (for example, com.example.pro.monthly).",
				Required:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.RequiresReplace(),
				},
			},
			"reference_name": schema.StringAttribute{
				Description: "Internal reference name for the subscription in App Store Connect.",
				Required:    true,
			},
			"subscription_period": schema.StringAttribute{
				Description: "Billing cycle duration: ONE_WEEK, ONE_MONTH, TWO_MONTHS, THREE_MONTHS, SIX_MONTHS, or ONE_YEAR.",
				Required:    true,
				Validators: []validator.String{
					stringvalidator.OneOf(
						"ONE_WEEK",
						"ONE_MONTH",
						"TWO_MONTHS",
						"THREE_MONTHS",
						"SIX_MONTHS",
						"ONE_YEAR",
					),
				},
			},
			"group_level": schema.Int64Attribute{
				Description: "Positive integer ordering level within the subscription group.",
				Optional:    true,
				Computed:    true,
			},
			"family_sharable": schema.BoolAttribute{
				Description: "Whether Family Sharing is enabled for this subscription (cannot be disabled once enabled).",
				Optional:    true,
				Computed:    true,
			},
			"review_note": schema.StringAttribute{
				Description: "Optional review notes for App Review.",
				Optional:    true,
				Computed:    true,
			},
			"state": schema.StringAttribute{
				Description: "Current App Store review/publication state of the subscription.",
				Computed:    true,
			},
		},
	}
}

func (r *subscriptionResource) Configure(_ context.Context, req resource.ConfigureRequest, resp *resource.ConfigureResponse) {
	r.client = providerutil.ExtractClient(req.ProviderData, &resp.Diagnostics)
}

func (r *subscriptionResource) Create(ctx context.Context, req resource.CreateRequest, resp *resource.CreateResponse) {
	var plan subscriptionResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}

	input := subscriptionInputFromModel(&plan)
	created, err := r.client.CreateSubscription(ctx, &input)
	if err != nil {
		resp.Diagnostics.AddError("Failed to create subscription", err.Error())
		return
	}

	state := subscriptionModelFromAPI(&plan, created)
	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
}

func (r *subscriptionResource) Read(ctx context.Context, req resource.ReadRequest, resp *resource.ReadResponse) {
	var state subscriptionResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	sub, err := r.client.GetSubscription(ctx, state.ID.ValueString())
	if errors.Is(err, ascrunner.ErrNotFound) {
		resp.State.RemoveResource(ctx)
		return
	}
	if err != nil {
		resp.Diagnostics.AddError("Failed to read subscription", err.Error())
		return
	}

	next := subscriptionModelFromAPI(&state, sub)
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *subscriptionResource) Update(ctx context.Context, req resource.UpdateRequest, resp *resource.UpdateResponse) {
	var plan, state subscriptionResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	input := subscriptionInputFromModel(&plan)
	updated, err := r.client.UpdateSubscription(ctx, state.ID.ValueString(), &input)
	if err != nil {
		resp.Diagnostics.AddError("Failed to update subscription", err.Error())
		return
	}

	next := subscriptionModelFromAPI(&plan, updated)
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *subscriptionResource) Delete(ctx context.Context, req resource.DeleteRequest, resp *resource.DeleteResponse) {
	var state subscriptionResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	err := r.client.DeleteSubscription(ctx, state.ID.ValueString())
	if err != nil && !errors.Is(err, ascrunner.ErrNotFound) {
		resp.Diagnostics.AddError("Failed to delete subscription", err.Error())
	}
}

func (r *subscriptionResource) ImportState(ctx context.Context, req resource.ImportStateRequest, resp *resource.ImportStateResponse) {
	groupID, subID, ok := strings.Cut(req.ID, "/")
	if !ok || groupID == "" || subID == "" {
		resp.Diagnostics.AddError(
			"Invalid subscription import ID",
			"Expected import ID format: <group_id>/<id>.",
		)
		return
	}

	resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root("group_id"), groupID)...)
	resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root("id"), subID)...)
}

func subscriptionInputFromModel(m *subscriptionResourceModel) ascrunner.SubscriptionInput {
	var groupLevel *int64
	if !m.GroupLevel.IsNull() && !m.GroupLevel.IsUnknown() {
		v := m.GroupLevel.ValueInt64()
		groupLevel = &v
	}
	return ascrunner.SubscriptionInput{
		GroupID:            m.GroupID.ValueString(),
		ProductID:          m.ProductID.ValueString(),
		ReferenceName:      m.ReferenceName.ValueString(),
		SubscriptionPeriod: m.SubscriptionPeriod.ValueString(),
		GroupLevel:         groupLevel,
		FamilySharable:     !m.FamilySharable.IsNull() && !m.FamilySharable.IsUnknown() && m.FamilySharable.ValueBool(),
		ReviewNote:         m.ReviewNote.ValueString(),
	}
}

func subscriptionModelFromAPI(prior *subscriptionResourceModel, s *ascrunner.Subscription) subscriptionResourceModel {
	groupLevel := types.Int64Null()
	if s.GroupLevel > 0 {
		groupLevel = types.Int64Value(s.GroupLevel)
	} else if !prior.GroupLevel.IsNull() && !prior.GroupLevel.IsUnknown() {
		groupLevel = prior.GroupLevel
	}

	return subscriptionResourceModel{
		ID:                 types.StringValue(s.ID),
		GroupID:            prior.GroupID,
		ProductID:          types.StringValue(s.ProductID),
		ReferenceName:      types.StringValue(s.ReferenceName),
		SubscriptionPeriod: types.StringValue(s.SubscriptionPeriod),
		GroupLevel:         groupLevel,
		FamilySharable:     types.BoolValue(s.FamilySharable),
		ReviewNote:         providerutil.StringValueOrNull(s.ReviewNote),
		State:              providerutil.StringValueOrNull(s.State),
	}
}
