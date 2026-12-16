package provider

import (
	"context"
	"errors"
	"strings"

	"github.com/hashicorp/terraform-plugin-framework-validators/stringvalidator"
	"github.com/hashicorp/terraform-plugin-framework/resource"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/planmodifier"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/stringplanmodifier"
	"github.com/hashicorp/terraform-plugin-framework/schema/validator"
	"github.com/hashicorp/terraform-plugin-framework/types"

	"github.com/shepherdjerred/monorepo/packages/terraform-provider-apple/internal/ascrunner"
)

var (
	_ resource.Resource                = &bundleIDResource{}
	_ resource.ResourceWithConfigure   = &bundleIDResource{}
	_ resource.ResourceWithImportState = &bundleIDResource{}
)

type bundleIDResource struct {
	client *ascrunner.Client
}

type bundleIDResourceModel struct {
	ID         types.String `tfsdk:"id"`
	Identifier types.String `tfsdk:"identifier"`
	Name       types.String `tfsdk:"name"`
	Platform   types.String `tfsdk:"platform"`
	SeedID     types.String `tfsdk:"seed_id"`
}

// NewBundleIDResource returns a resource managing an App Store Connect Bundle ID.
func NewBundleIDResource() resource.Resource {
	return &bundleIDResource{}
}

func (r *bundleIDResource) Metadata(_ context.Context, req resource.MetadataRequest, resp *resource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_bundle_id"
}

func (r *bundleIDResource) Schema(_ context.Context, _ resource.SchemaRequest, resp *resource.SchemaResponse) {
	resp.Schema = schema.Schema{
		Description: "Manages an App Store Connect Bundle ID via the official REST API.",
		Attributes: map[string]schema.Attribute{
			"id": schema.StringAttribute{
				Description: "Opaque App Store Connect Bundle ID resource identifier.",
				Computed:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.UseStateForUnknown(),
				},
			},
			"identifier": schema.StringAttribute{
				Description: "Reverse-DNS bundle identifier string (for example, com.example.app).",
				Required:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.RequiresReplace(),
				},
			},
			"name": schema.StringAttribute{
				Description: "Human-readable name for the Bundle ID.",
				Required:    true,
			},
			"platform": schema.StringAttribute{
				Description: "Target Apple platform: IOS, MAC_OS, or UNIVERSAL.",
				Required:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.RequiresReplace(),
				},
				Validators: []validator.String{
					stringvalidator.OneOf("IOS", "MAC_OS", "UNIVERSAL"),
				},
			},
			"seed_id": schema.StringAttribute{
				Description: "App ID prefix (Team ID or custom seed ID) assigned by Apple.",
				Computed:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.UseStateForUnknown(),
				},
			},
		},
	}
}

func (r *bundleIDResource) Configure(_ context.Context, req resource.ConfigureRequest, resp *resource.ConfigureResponse) {
	r.client = extractClient(req.ProviderData, &resp.Diagnostics)
}

func (r *bundleIDResource) Create(ctx context.Context, req resource.CreateRequest, resp *resource.CreateResponse) {
	var plan bundleIDResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}

	created, err := r.client.CreateBundleID(
		ctx,
		plan.Identifier.ValueString(),
		plan.Name.ValueString(),
		plan.Platform.ValueString(),
	)
	if err != nil {
		resp.Diagnostics.AddError("Failed to create Bundle ID", err.Error())
		return
	}

	state := bundleIDModelFromAPI(created)
	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
}

func (r *bundleIDResource) Read(ctx context.Context, req resource.ReadRequest, resp *resource.ReadResponse) {
	var state bundleIDResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	bundle, err := r.client.GetBundleID(ctx, state.ID.ValueString())
	if errors.Is(err, ascrunner.ErrNotFound) {
		resp.State.RemoveResource(ctx)
		return
	}
	if err != nil {
		resp.Diagnostics.AddError("Failed to read Bundle ID", err.Error())
		return
	}

	updated := bundleIDModelFromAPI(bundle)
	resp.Diagnostics.Append(resp.State.Set(ctx, &updated)...)
}

func (r *bundleIDResource) Update(ctx context.Context, req resource.UpdateRequest, resp *resource.UpdateResponse) {
	var plan, state bundleIDResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	updated, err := r.client.UpdateBundleID(ctx, state.ID.ValueString(), plan.Name.ValueString())
	if err != nil {
		resp.Diagnostics.AddError("Failed to update Bundle ID", err.Error())
		return
	}

	next := bundleIDModelFromAPI(updated)
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *bundleIDResource) Delete(ctx context.Context, req resource.DeleteRequest, resp *resource.DeleteResponse) {
	var state bundleIDResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	err := r.client.DeleteBundleID(ctx, state.ID.ValueString())
	if err != nil && !errors.Is(err, ascrunner.ErrNotFound) {
		resp.Diagnostics.AddError("Failed to delete Bundle ID", err.Error())
	}
}

func (r *bundleIDResource) ImportState(ctx context.Context, req resource.ImportStateRequest, resp *resource.ImportStateResponse) {
	rawID := strings.TrimSpace(req.ID)
	if rawID == "" {
		resp.Diagnostics.AddError(
			"Invalid Bundle ID import identifier",
			"Import ID must be either an opaque App Store Connect resource ID or a reverse-DNS bundle identifier.",
		)
		return
	}

	var (
		bundle *ascrunner.BundleID
		err    error
	)
	if strings.Contains(rawID, ".") {
		bundle, err = r.client.FindBundleIDByIdentifier(ctx, rawID)
	} else {
		bundle, err = r.client.GetBundleID(ctx, rawID)
	}
	if err != nil {
		resp.Diagnostics.AddError("Failed to import Bundle ID", err.Error())
		return
	}

	state := bundleIDModelFromAPI(bundle)
	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
}

func bundleIDModelFromAPI(b *ascrunner.BundleID) bundleIDResourceModel {
	return bundleIDResourceModel{
		ID:         types.StringValue(b.ID),
		Identifier: types.StringValue(b.Identifier),
		Name:       types.StringValue(b.Name),
		Platform:   types.StringValue(b.Platform),
		SeedID:     stringValueOrNull(b.SeedID),
	}
}
