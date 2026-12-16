package signing

import (
	"context"
	"errors"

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
	_ resource.Resource                = &merchantIDResource{}
	_ resource.ResourceWithConfigure   = &merchantIDResource{}
	_ resource.ResourceWithImportState = &merchantIDResource{}
)

type merchantIDResource struct {
	client *ascrunner.Client
}

type merchantIDResourceModel struct {
	ID         types.String `tfsdk:"id"`
	Identifier types.String `tfsdk:"identifier"`
	Name       types.String `tfsdk:"name"`
}

// NewMerchantIDResource returns a resource managing an App Store Connect Apple Pay Merchant ID.
func NewMerchantIDResource() resource.Resource {
	return &merchantIDResource{}
}

func (r *merchantIDResource) Metadata(_ context.Context, req resource.MetadataRequest, resp *resource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_merchant_id"
}

func (r *merchantIDResource) Schema(_ context.Context, _ resource.SchemaRequest, resp *resource.SchemaResponse) {
	resp.Schema = schema.Schema{
		Description: "Manages an App Store Connect Apple Pay Merchant ID via the official REST API.",
		Attributes: map[string]schema.Attribute{
			"id": schema.StringAttribute{
				Description: "Opaque App Store Connect Merchant ID resource identifier.",
				Computed:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.UseStateForUnknown(),
				},
			},
			"identifier": schema.StringAttribute{
				Description: "Apple Pay merchant identifier string (for example, merchant.com.example).",
				Required:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.RequiresReplace(),
				},
			},
			"name": schema.StringAttribute{
				Description: "Human-readable name for the Merchant ID.",
				Required:    true,
			},
		},
	}
}

func (r *merchantIDResource) Configure(_ context.Context, req resource.ConfigureRequest, resp *resource.ConfigureResponse) {
	r.client = providerutil.ExtractClient(req.ProviderData, &resp.Diagnostics)
}

func (r *merchantIDResource) Create(ctx context.Context, req resource.CreateRequest, resp *resource.CreateResponse) {
	var plan merchantIDResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}

	created, err := r.client.CreateMerchantID(ctx, plan.Identifier.ValueString(), plan.Name.ValueString())
	if err != nil {
		resp.Diagnostics.AddError("Failed to create Merchant ID", err.Error())
		return
	}

	state := merchantIDModelFromAPI(created)
	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
}

func (r *merchantIDResource) Read(ctx context.Context, req resource.ReadRequest, resp *resource.ReadResponse) {
	var state merchantIDResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	merchant, err := r.client.GetMerchantID(ctx, state.ID.ValueString())
	if errors.Is(err, ascrunner.ErrNotFound) {
		resp.State.RemoveResource(ctx)
		return
	}
	if err != nil {
		resp.Diagnostics.AddError("Failed to read Merchant ID", err.Error())
		return
	}

	next := merchantIDModelFromAPI(merchant)
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *merchantIDResource) Update(ctx context.Context, req resource.UpdateRequest, resp *resource.UpdateResponse) {
	var plan, state merchantIDResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	updated, err := r.client.UpdateMerchantID(ctx, state.ID.ValueString(), plan.Name.ValueString())
	if err != nil {
		resp.Diagnostics.AddError("Failed to update Merchant ID", err.Error())
		return
	}

	next := merchantIDModelFromAPI(updated)
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *merchantIDResource) Delete(ctx context.Context, req resource.DeleteRequest, resp *resource.DeleteResponse) {
	var state merchantIDResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	err := r.client.DeleteMerchantID(ctx, state.ID.ValueString())
	if err != nil && !errors.Is(err, ascrunner.ErrNotFound) {
		resp.Diagnostics.AddError("Failed to delete Merchant ID", err.Error())
	}
}

func (r *merchantIDResource) ImportState(ctx context.Context, req resource.ImportStateRequest, resp *resource.ImportStateResponse) {
	resource.ImportStatePassthroughID(ctx, path.Root("id"), req, resp)
}

func merchantIDModelFromAPI(m *ascrunner.MerchantID) merchantIDResourceModel {
	return merchantIDResourceModel{
		ID:         types.StringValue(m.ID),
		Identifier: types.StringValue(m.Identifier),
		Name:       types.StringValue(m.Name),
	}
}
