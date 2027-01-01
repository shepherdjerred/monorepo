package provider

import (
	"context"
	"errors"
	"fmt"
	"sort"

	"github.com/hashicorp/terraform-plugin-framework-validators/int64validator"
	"github.com/hashicorp/terraform-plugin-framework-validators/stringvalidator"
	"github.com/hashicorp/terraform-plugin-framework/attr"
	"github.com/hashicorp/terraform-plugin-framework/diag"
	"github.com/hashicorp/terraform-plugin-framework/path"
	"github.com/hashicorp/terraform-plugin-framework/resource"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/planmodifier"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/stringplanmodifier"
	"github.com/hashicorp/terraform-plugin-framework/schema/validator"
	"github.com/hashicorp/terraform-plugin-framework/types"

	"github.com/shepherdjerred/monorepo/packages/terraform-provider-apple/internal/ascrunner"
)

var (
	_ resource.Resource                = &xcodeCloudSettingsResource{}
	_ resource.ResourceWithConfigure   = &xcodeCloudSettingsResource{}
	_ resource.ResourceWithImportState = &xcodeCloudSettingsResource{}

	versionAliasAttrTypes = map[string]attr.Type{
		"id":    types.StringType,
		"type":  types.StringType,
		"name":  types.StringType,
		"build": types.StringType,
	}
)

type xcodeCloudSettingsResource struct {
	client *ascrunner.Client
}

type xcodeCloudVersionAliasModel struct {
	ID    types.String `tfsdk:"id"`
	Type  types.String `tfsdk:"type"`
	Name  types.String `tfsdk:"name"`
	Build types.String `tfsdk:"build"`
}

type xcodeCloudSettingsResourceModel struct {
	ID                     types.String `tfsdk:"id"`
	ProductID              types.String `tfsdk:"product_id"`
	MinNextBuildNumber     types.Int64  `tfsdk:"min_next_build_number"`
	CurrentNextBuildNumber types.Int64  `tfsdk:"current_next_build_number"`
	VersionAliases         types.List   `tfsdk:"version_aliases"`
}

// NewXcodeCloudSettingsResource returns a resource managing product-level Xcode Cloud settings.
func NewXcodeCloudSettingsResource() resource.Resource {
	return &xcodeCloudSettingsResource{}
}

func (r *xcodeCloudSettingsResource) Metadata(_ context.Context, req resource.MetadataRequest, resp *resource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_xcode_cloud_settings"
}

func (r *xcodeCloudSettingsResource) Schema(_ context.Context, _ resource.SchemaRequest, resp *resource.SchemaResponse) {
	resp.Schema = schema.Schema{
		Description: "Manages product-level Xcode Cloud settings including a monotonic next-build-number floor and custom Xcode/macOS version aliases.",
		Attributes: map[string]schema.Attribute{
			"id": schema.StringAttribute{
				Description: "Xcode Cloud product identifier (equals product_id).",
				Computed:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.UseStateForUnknown(),
				},
			},
			"product_id": schema.StringAttribute{
				Description: "Xcode Cloud product identifier.",
				Required:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.RequiresReplace(),
				},
			},
			"min_next_build_number": schema.Int64Attribute{
				Description: "Optional monotonic floor for the product's next build number. Never lowers an existing higher build number.",
				Optional:    true,
				Validators: []validator.Int64{
					int64validator.AtLeast(1),
				},
			},
			"current_next_build_number": schema.Int64Attribute{
				Description: "Current next build number reported by Xcode Cloud.",
				Computed:    true,
			},
			"version_aliases": schema.ListNestedAttribute{
				Description: "Custom Xcode and macOS version aliases configured on this product.",
				Optional:    true,
				NestedObject: schema.NestedAttributeObject{
					Attributes: map[string]schema.Attribute{
						"id": schema.StringAttribute{
							Description: "Opaque Xcode Cloud version alias identifier.",
							Computed:    true,
						},
						"type": schema.StringAttribute{
							Description: "Alias target type: xcode_version or macos_version.",
							Required:    true,
							Validators: []validator.String{
								stringvalidator.OneOf("xcode_version", "macos_version"),
							},
						},
						"name": schema.StringAttribute{
							Description: "Human-readable alias name.",
							Required:    true,
						},
						"build": schema.StringAttribute{
							Description: "Target Xcode or macOS build identifier.",
							Required:    true,
						},
					},
				},
			},
		},
	}
}

func (r *xcodeCloudSettingsResource) Configure(_ context.Context, req resource.ConfigureRequest, resp *resource.ConfigureResponse) {
	r.client = extractClient(req.ProviderData, &resp.Diagnostics)
}

func (r *xcodeCloudSettingsResource) Create(ctx context.Context, req resource.CreateRequest, resp *resource.CreateResponse) {
	var plan xcodeCloudSettingsResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}

	state, ok := r.applySettings(ctx, plan, &resp.Diagnostics)
	if !ok {
		return
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
}

func (r *xcodeCloudSettingsResource) Read(ctx context.Context, req resource.ReadRequest, resp *resource.ReadResponse) {
	var state xcodeCloudSettingsResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	productID := state.ProductID.ValueString()
	current, err := r.client.GetCINextBuildNumber(ctx, productID)
	if errors.Is(err, ascrunner.ErrNotFound) {
		resp.State.RemoveResource(ctx)
		return
	}
	if err != nil {
		resp.Diagnostics.AddError("Failed to read Xcode Cloud next build number", err.Error())
		return
	}

	aliases, err := r.client.ListCIVersionAliases(ctx, productID)
	if errors.Is(err, ascrunner.ErrNotFound) {
		resp.State.RemoveResource(ctx)
		return
	}
	if err != nil {
		resp.Diagnostics.AddError("Failed to list Xcode Cloud version aliases", err.Error())
		return
	}

	priorAliases, ok := extractVersionAliases(ctx, state.VersionAliases, &resp.Diagnostics)
	if !ok {
		return
	}
	ordered := orderAliasesForRead(priorAliases, aliases)
	aliasList, listDiags := encodeVersionAliases(ctx, state.VersionAliases.IsNull(), ordered)
	resp.Diagnostics.Append(listDiags...)
	if resp.Diagnostics.HasError() {
		return
	}

	next := xcodeCloudSettingsResourceModel{
		ID:                     types.StringValue(productID),
		ProductID:              types.StringValue(productID),
		MinNextBuildNumber:     state.MinNextBuildNumber,
		CurrentNextBuildNumber: types.Int64Value(current),
		VersionAliases:         aliasList,
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *xcodeCloudSettingsResource) Update(ctx context.Context, req resource.UpdateRequest, resp *resource.UpdateResponse) {
	var plan xcodeCloudSettingsResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}

	state, ok := r.applySettings(ctx, plan, &resp.Diagnostics)
	if !ok {
		return
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
}

func (r *xcodeCloudSettingsResource) Delete(ctx context.Context, req resource.DeleteRequest, resp *resource.DeleteResponse) {
	var state xcodeCloudSettingsResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	managed, ok := extractVersionAliases(ctx, state.VersionAliases, &resp.Diagnostics)
	if !ok {
		return
	}
	productID := state.ProductID.ValueString()
	for _, alias := range managed {
		if alias.ID.IsNull() || alias.ID.ValueString() == "" {
			continue
		}
		err := r.client.DeleteCIVersionAlias(ctx, productID, alias.ID.ValueString())
		if err != nil && !errors.Is(err, ascrunner.ErrNotFound) {
			resp.Diagnostics.AddError("Failed to delete Xcode Cloud version alias", err.Error())
			return
		}
	}
}

func (r *xcodeCloudSettingsResource) ImportState(ctx context.Context, req resource.ImportStateRequest, resp *resource.ImportStateResponse) {
	if req.ID == "" {
		resp.Diagnostics.AddError(
			"Invalid Xcode Cloud settings import ID",
			"Expected import ID format: <product_id>.",
		)
		return
	}

	resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root("id"), req.ID)...)
	resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root("product_id"), req.ID)...)
}

func (r *xcodeCloudSettingsResource) applySettings(
	ctx context.Context,
	plan xcodeCloudSettingsResourceModel,
	diags *diag.Diagnostics,
) (xcodeCloudSettingsResourceModel, bool) {
	productID := plan.ProductID.ValueString()

	current, ok := r.reconcileBuildNumberFloor(ctx, productID, plan.MinNextBuildNumber, diags)
	if !ok {
		return xcodeCloudSettingsResourceModel{}, false
	}

	desired, ok := extractVersionAliases(ctx, plan.VersionAliases, diags)
	if !ok {
		return xcodeCloudSettingsResourceModel{}, false
	}

	if err := r.reconcileVersionAliases(ctx, productID, desired); err != nil {
		diags.AddError("Failed to reconcile Xcode Cloud version aliases", err.Error())
		return xcodeCloudSettingsResourceModel{}, false
	}

	refreshed, err := r.client.ListCIVersionAliases(ctx, productID)
	if err != nil {
		diags.AddError("Failed to read back Xcode Cloud version aliases", err.Error())
		return xcodeCloudSettingsResourceModel{}, false
	}

	ordered := orderAliasesByPlan(desired, refreshed)
	aliasList, listDiags := encodeVersionAliases(ctx, plan.VersionAliases.IsNull(), ordered)
	diags.Append(listDiags...)
	if diags.HasError() {
		return xcodeCloudSettingsResourceModel{}, false
	}

	return xcodeCloudSettingsResourceModel{
		ID:                     types.StringValue(productID),
		ProductID:              types.StringValue(productID),
		MinNextBuildNumber:     plan.MinNextBuildNumber,
		CurrentNextBuildNumber: types.Int64Value(current),
		VersionAliases:         aliasList,
	}, true
}

func (r *xcodeCloudSettingsResource) reconcileBuildNumberFloor(
	ctx context.Context,
	productID string,
	minAttr types.Int64,
	diags *diag.Diagnostics,
) (int64, bool) {
	current, err := r.client.GetCINextBuildNumber(ctx, productID)
	if err != nil {
		diags.AddError("Failed to read Xcode Cloud next build number", err.Error())
		return 0, false
	}
	if minAttr.IsNull() || minAttr.IsUnknown() || minAttr.ValueInt64() <= current {
		return current, true
	}

	target := minAttr.ValueInt64()
	if setErr := r.client.SetCINextBuildNumber(ctx, productID, target); setErr != nil {
		diags.AddError("Failed to set Xcode Cloud next build number", setErr.Error())
		return 0, false
	}

	updated, err := r.client.GetCINextBuildNumber(ctx, productID)
	if err != nil {
		diags.AddError("Failed to read back Xcode Cloud next build number", err.Error())
		return 0, false
	}
	return updated, true
}

func (r *xcodeCloudSettingsResource) reconcileVersionAliases(
	ctx context.Context,
	productID string,
	desired []xcodeCloudVersionAliasModel,
) error {
	existing, err := r.client.ListCIVersionAliases(ctx, productID)
	if err != nil {
		return fmt.Errorf("list version aliases: %w", err)
	}

	byKey := make(map[string]ascrunner.CIVersionAlias, len(existing))
	for _, a := range existing {
		byKey[versionAliasKey(a.AliasType, a.Name)] = a
	}

	desiredKeys := make(map[string]bool, len(desired))
	for _, d := range desired {
		key := versionAliasKey(d.Type.ValueString(), d.Name.ValueString())
		desiredKeys[key] = true
		if err := r.upsertVersionAlias(ctx, productID, d, byKey[key]); err != nil {
			return err
		}
	}

	for _, a := range existing {
		if !desiredKeys[versionAliasKey(a.AliasType, a.Name)] {
			if err := r.client.DeleteCIVersionAlias(ctx, productID, a.ID); err != nil {
				return fmt.Errorf("delete version alias %q: %w", a.ID, err)
			}
		}
	}
	return nil
}

func (r *xcodeCloudSettingsResource) upsertVersionAlias(
	ctx context.Context,
	productID string,
	desired xcodeCloudVersionAliasModel,
	existing ascrunner.CIVersionAlias,
) error {
	if existing.ID == "" {
		if _, err := r.client.CreateCIVersionAlias(
			ctx,
			productID,
			desired.Type.ValueString(),
			desired.Name.ValueString(),
			desired.Build.ValueString(),
		); err != nil {
			return fmt.Errorf("create version alias %q: %w", desired.Name.ValueString(), err)
		}
		return nil
	}
	if existing.Build != desired.Build.ValueString() {
		if _, err := r.client.UpdateCIVersionAlias(
			ctx,
			productID,
			existing.ID,
			desired.Name.ValueString(),
			desired.Build.ValueString(),
		); err != nil {
			return fmt.Errorf("update version alias %q: %w", desired.Name.ValueString(), err)
		}
	}
	return nil
}

func versionAliasKey(aliasType, name string) string {
	return aliasType + "\x00" + name
}

func extractVersionAliases(
	ctx context.Context,
	listVal types.List,
	diags *diag.Diagnostics,
) ([]xcodeCloudVersionAliasModel, bool) {
	if listVal.IsNull() || listVal.IsUnknown() {
		return nil, true
	}
	var out []xcodeCloudVersionAliasModel
	diags.Append(listVal.ElementsAs(ctx, &out, false)...)
	if diags.HasError() {
		return nil, false
	}
	return out, true
}

func orderAliasesByPlan(
	planned []xcodeCloudVersionAliasModel,
	actual []ascrunner.CIVersionAlias,
) []xcodeCloudVersionAliasModel {
	byKey := make(map[string]ascrunner.CIVersionAlias, len(actual))
	for _, a := range actual {
		byKey[versionAliasKey(a.AliasType, a.Name)] = a
	}

	out := make([]xcodeCloudVersionAliasModel, 0, len(planned))
	for _, p := range planned {
		key := versionAliasKey(p.Type.ValueString(), p.Name.ValueString())
		if a, ok := byKey[key]; ok {
			out = append(out, versionAliasModelFromAPI(a))
		}
	}
	return out
}

func orderAliasesForRead(
	prior []xcodeCloudVersionAliasModel,
	actual []ascrunner.CIVersionAlias,
) []xcodeCloudVersionAliasModel {
	byKey := make(map[string]ascrunner.CIVersionAlias, len(actual))
	for _, a := range actual {
		byKey[versionAliasKey(a.AliasType, a.Name)] = a
	}

	out := make([]xcodeCloudVersionAliasModel, 0, len(actual))
	seen := make(map[string]bool, len(actual))
	for _, p := range prior {
		key := versionAliasKey(p.Type.ValueString(), p.Name.ValueString())
		if a, ok := byKey[key]; ok {
			out = append(out, versionAliasModelFromAPI(a))
			seen[key] = true
		}
	}

	extra := make([]ascrunner.CIVersionAlias, 0, len(actual)-len(out))
	for _, a := range actual {
		if !seen[versionAliasKey(a.AliasType, a.Name)] {
			extra = append(extra, a)
		}
	}
	sort.Slice(extra, func(i, j int) bool {
		if extra[i].AliasType != extra[j].AliasType {
			return extra[i].AliasType < extra[j].AliasType
		}
		return extra[i].Name < extra[j].Name
	})
	for _, a := range extra {
		out = append(out, versionAliasModelFromAPI(a))
	}
	return out
}

func versionAliasModelFromAPI(a ascrunner.CIVersionAlias) xcodeCloudVersionAliasModel {
	return xcodeCloudVersionAliasModel{
		ID:    types.StringValue(a.ID),
		Type:  types.StringValue(a.AliasType),
		Name:  types.StringValue(a.Name),
		Build: types.StringValue(a.Build),
	}
}

func encodeVersionAliases(
	ctx context.Context,
	wasNull bool,
	items []xcodeCloudVersionAliasModel,
) (types.List, diag.Diagnostics) {
	objType := types.ObjectType{AttrTypes: versionAliasAttrTypes}
	if len(items) == 0 && wasNull {
		return types.ListNull(objType), nil
	}
	return types.ListValueFrom(ctx, objType, items)
}
