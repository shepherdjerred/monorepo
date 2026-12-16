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
	_ resource.Resource                = &inAppPurchaseResource{}
	_ resource.ResourceWithConfigure   = &inAppPurchaseResource{}
	_ resource.ResourceWithImportState = &inAppPurchaseResource{}
)

type inAppPurchaseResource struct {
	client *ascrunner.Client
}

type inAppPurchaseResourceModel struct {
	ID             types.String `tfsdk:"id"`
	AppID          types.String `tfsdk:"app_id"`
	ProductID      types.String `tfsdk:"product_id"`
	Type           types.String `tfsdk:"type"`
	ReferenceName  types.String `tfsdk:"reference_name"`
	FamilySharable types.Bool   `tfsdk:"family_sharable"`
	ReviewNote     types.String `tfsdk:"review_note"`
	State          types.String `tfsdk:"state"`
}

// NewInAppPurchaseResource returns a resource managing an App Store Connect in-app purchase.
func NewInAppPurchaseResource() resource.Resource {
	return &inAppPurchaseResource{}
}

func (r *inAppPurchaseResource) Metadata(_ context.Context, req resource.MetadataRequest, resp *resource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_in_app_purchase"
}

func (r *inAppPurchaseResource) Schema(_ context.Context, _ resource.SchemaRequest, resp *resource.SchemaResponse) {
	resp.Schema = schema.Schema{
		Description: "Manages an App Store Connect in-app purchase (consumable, non-consumable, or non-renewing subscription).",
		Attributes: map[string]schema.Attribute{
			"id": schema.StringAttribute{
				Description: "Opaque App Store Connect in-app purchase identifier.",
				Computed:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.UseStateForUnknown(),
				},
			},
			"app_id": schema.StringAttribute{
				Description: "App Store Connect application identifier owning this in-app purchase.",
				Required:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.RequiresReplace(),
				},
			},
			"product_id": schema.StringAttribute{
				Description: "Unique in-app purchase product identifier (for example, com.example.pro.lifetime).",
				Required:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.RequiresReplace(),
				},
			},
			"type": schema.StringAttribute{
				Description: "In-app purchase type: CONSUMABLE, NON_CONSUMABLE, or NON_RENEWING_SUBSCRIPTION.",
				Required:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.RequiresReplace(),
				},
				Validators: []validator.String{
					stringvalidator.OneOf("CONSUMABLE", "NON_CONSUMABLE", "NON_RENEWING_SUBSCRIPTION"),
				},
			},
			"reference_name": schema.StringAttribute{
				Description: "Internal reference name for the in-app purchase in App Store Connect.",
				Required:    true,
			},
			"family_sharable": schema.BoolAttribute{
				Description: "Whether Family Sharing is enabled for this in-app purchase (cannot be disabled once enabled).",
				Optional:    true,
				Computed:    true,
			},
			"review_note": schema.StringAttribute{
				Description: "Optional review notes for App Review.",
				Optional:    true,
				Computed:    true,
			},
			"state": schema.StringAttribute{
				Description: "Current App Store review/publication state of the in-app purchase.",
				Computed:    true,
			},
		},
	}
}

func (r *inAppPurchaseResource) Configure(_ context.Context, req resource.ConfigureRequest, resp *resource.ConfigureResponse) {
	r.client = providerutil.ExtractClient(req.ProviderData, &resp.Diagnostics)
}

func (r *inAppPurchaseResource) Create(ctx context.Context, req resource.CreateRequest, resp *resource.CreateResponse) {
	var plan inAppPurchaseResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}

	input := iapInputFromModel(&plan)
	created, err := r.client.CreateInAppPurchase(ctx, &input)
	if err != nil {
		resp.Diagnostics.AddError("Failed to create in-app purchase", err.Error())
		return
	}

	state := iapModelFromAPI(plan.AppID, created)
	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
}

func (r *inAppPurchaseResource) Read(ctx context.Context, req resource.ReadRequest, resp *resource.ReadResponse) {
	var state inAppPurchaseResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	iap, err := r.client.GetInAppPurchase(ctx, state.ID.ValueString())
	if errors.Is(err, ascrunner.ErrNotFound) {
		resp.State.RemoveResource(ctx)
		return
	}
	if err != nil {
		resp.Diagnostics.AddError("Failed to read in-app purchase", err.Error())
		return
	}

	next := iapModelFromAPI(state.AppID, iap)
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *inAppPurchaseResource) Update(ctx context.Context, req resource.UpdateRequest, resp *resource.UpdateResponse) {
	var plan, state inAppPurchaseResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	input := iapInputFromModel(&plan)
	updated, err := r.client.UpdateInAppPurchase(ctx, state.ID.ValueString(), &input)
	if err != nil {
		resp.Diagnostics.AddError("Failed to update in-app purchase", err.Error())
		return
	}

	next := iapModelFromAPI(plan.AppID, updated)
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *inAppPurchaseResource) Delete(ctx context.Context, req resource.DeleteRequest, resp *resource.DeleteResponse) {
	var state inAppPurchaseResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	err := r.client.DeleteInAppPurchase(ctx, state.ID.ValueString())
	if err != nil && !errors.Is(err, ascrunner.ErrNotFound) {
		resp.Diagnostics.AddError("Failed to delete in-app purchase", err.Error())
	}
}

func (r *inAppPurchaseResource) ImportState(ctx context.Context, req resource.ImportStateRequest, resp *resource.ImportStateResponse) {
	appID, iapID, ok := strings.Cut(req.ID, "/")
	if !ok || appID == "" || iapID == "" {
		resp.Diagnostics.AddError(
			"Invalid in-app purchase import ID",
			"Expected import ID format: <app_id>/<id>.",
		)
		return
	}

	resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root("app_id"), appID)...)
	resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root("id"), iapID)...)
}

func iapInputFromModel(m *inAppPurchaseResourceModel) ascrunner.InAppPurchaseInput {
	return ascrunner.InAppPurchaseInput{
		AppID:          m.AppID.ValueString(),
		ProductID:      m.ProductID.ValueString(),
		Type:           m.Type.ValueString(),
		ReferenceName:  m.ReferenceName.ValueString(),
		FamilySharable: !m.FamilySharable.IsNull() && !m.FamilySharable.IsUnknown() && m.FamilySharable.ValueBool(),
		ReviewNote:     m.ReviewNote.ValueString(),
	}
}

func iapModelFromAPI(appID types.String, iap *ascrunner.InAppPurchase) inAppPurchaseResourceModel {
	return inAppPurchaseResourceModel{
		ID:             types.StringValue(iap.ID),
		AppID:          appID,
		ProductID:      types.StringValue(iap.ProductID),
		Type:           types.StringValue(iap.Type),
		ReferenceName:  types.StringValue(iap.ReferenceName),
		FamilySharable: types.BoolValue(iap.FamilySharable),
		ReviewNote:     providerutil.StringValueOrNull(iap.ReviewNote),
		State:          providerutil.StringValueOrNull(iap.State),
	}
}
