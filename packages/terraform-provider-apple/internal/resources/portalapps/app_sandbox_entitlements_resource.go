package portalapps

import (
	"context"
	"errors"
	"slices"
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
	_ resource.Resource                = &appSandboxEntitlementsResource{}
	_ resource.ResourceWithConfigure   = &appSandboxEntitlementsResource{}
	_ resource.ResourceWithImportState = &appSandboxEntitlementsResource{}
)

type appSandboxEntitlementsResource struct {
	client *ascrunner.Client
}

type appSandboxEntitlementsResourceModel struct {
	ID           types.String `tfsdk:"id"`
	VersionID    types.String `tfsdk:"version_id"`
	Entitlements types.Map    `tfsdk:"entitlements"`
}

// NewAppSandboxEntitlementsResource returns a resource managing macOS App Sandbox Information rows for an App Store version.
func NewAppSandboxEntitlementsResource() resource.Resource {
	return &appSandboxEntitlementsResource{}
}

func (r *appSandboxEntitlementsResource) Metadata(_ context.Context, req resource.MetadataRequest, resp *resource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_app_sandbox_entitlements"
}

func (r *appSandboxEntitlementsResource) Schema(_ context.Context, _ resource.SchemaRequest, resp *resource.SchemaResponse) {
	resp.Schema = schema.Schema{
		Description: "Manages the authoritative set of macOS App Sandbox Information entitlement justifications for an App Store version via Apple web-session review endpoints.",
		Attributes: map[string]schema.Attribute{
			"id": schema.StringAttribute{
				Description: "macOS App Store version identifier (equals version_id).",
				Computed:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.UseStateForUnknown(),
				},
			},
			"version_id": schema.StringAttribute{
				Description: "macOS App Store version identifier owning the sandbox entitlement rows.",
				Required:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.RequiresReplace(),
				},
			},
			"entitlements": schema.MapAttribute{
				Description: "Map of macOS sandbox entitlement keys to App Review justification text.",
				Required:    true,
				ElementType: types.StringType,
			},
		},
	}
}

func (r *appSandboxEntitlementsResource) Configure(_ context.Context, req resource.ConfigureRequest, resp *resource.ConfigureResponse) {
	r.client = providerutil.ExtractClient(req.ProviderData, &resp.Diagnostics)
}

func (r *appSandboxEntitlementsResource) Create(ctx context.Context, req resource.CreateRequest, resp *resource.CreateResponse) {
	var plan appSandboxEntitlementsResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}

	next, ok := r.reconcileEntitlements(ctx, &plan, &resp.Diagnostics)
	if !ok {
		return
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *appSandboxEntitlementsResource) Read(ctx context.Context, req resource.ReadRequest, resp *resource.ReadResponse) {
	var state appSandboxEntitlementsResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	versionID := state.VersionID.ValueString()
	if versionID == "" {
		versionID = state.ID.ValueString()
	}

	current, err := r.client.ListAppSandboxEntitlements(ctx, versionID)
	if errors.Is(err, ascrunner.ErrNotFound) {
		resp.State.RemoveResource(ctx)
		return
	}
	if err != nil {
		resp.Diagnostics.AddError("Failed to read macOS sandbox entitlements", err.Error())
		return
	}

	if current == nil {
		current = map[string]string{}
	}
	mapVal, mapDiags := types.MapValueFrom(ctx, types.StringType, current)
	resp.Diagnostics.Append(mapDiags...)
	if resp.Diagnostics.HasError() {
		return
	}

	next := appSandboxEntitlementsResourceModel{
		ID:           types.StringValue(versionID),
		VersionID:    types.StringValue(versionID),
		Entitlements: mapVal,
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *appSandboxEntitlementsResource) Update(ctx context.Context, req resource.UpdateRequest, resp *resource.UpdateResponse) {
	var plan appSandboxEntitlementsResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}

	next, ok := r.reconcileEntitlements(ctx, &plan, &resp.Diagnostics)
	if !ok {
		return
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *appSandboxEntitlementsResource) Delete(ctx context.Context, req resource.DeleteRequest, resp *resource.DeleteResponse) {
	var state appSandboxEntitlementsResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	managed, ok := extractStringMap(ctx, state.Entitlements, &resp.Diagnostics)
	if !ok {
		return
	}

	keys := sortedMapKeys(managed)
	versionID := state.VersionID.ValueString()
	for _, key := range keys {
		err := r.client.DeleteAppSandboxEntitlement(ctx, versionID, key)
		if err != nil && !errors.Is(err, ascrunner.ErrNotFound) {
			resp.Diagnostics.AddError("Failed to delete macOS sandbox entitlement", err.Error())
			return
		}
	}
}

func (r *appSandboxEntitlementsResource) ImportState(ctx context.Context, req resource.ImportStateRequest, resp *resource.ImportStateResponse) {
	versionID := strings.TrimSpace(req.ID)
	if versionID == "" {
		resp.Diagnostics.AddError(
			"Invalid sandbox entitlements import ID",
			"Expected import ID format: <version_id>.",
		)
		return
	}

	resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root("id"), versionID)...)
	resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root("version_id"), versionID)...)
}

func (r *appSandboxEntitlementsResource) reconcileEntitlements(
	ctx context.Context,
	plan *appSandboxEntitlementsResourceModel,
	diags *diag.Diagnostics,
) (appSandboxEntitlementsResourceModel, bool) {
	desired, ok := extractStringMap(ctx, plan.Entitlements, diags)
	if !ok {
		return appSandboxEntitlementsResourceModel{}, false
	}

	versionID := plan.VersionID.ValueString()
	current, err := r.client.ListAppSandboxEntitlements(ctx, versionID)
	if err != nil && !errors.Is(err, ascrunner.ErrNotFound) {
		diags.AddError("Failed to list current macOS sandbox entitlements", err.Error())
		return appSandboxEntitlementsResourceModel{}, false
	}

	if len(desired) > 0 {
		if err := r.client.ApplyAppSandboxEntitlements(ctx, versionID, desired); err != nil {
			diags.AddError("Failed to apply macOS sandbox entitlements", err.Error())
			return appSandboxEntitlementsResourceModel{}, false
		}
	}

	if !r.deleteStaleEntitlements(ctx, versionID, current, desired, diags) {
		return appSandboxEntitlementsResourceModel{}, false
	}

	return appSandboxEntitlementsResourceModel{
		ID:           types.StringValue(versionID),
		VersionID:    plan.VersionID,
		Entitlements: plan.Entitlements,
	}, true
}

func (r *appSandboxEntitlementsResource) deleteStaleEntitlements(
	ctx context.Context,
	versionID string,
	current map[string]string,
	desired map[string]string,
	diags *diag.Diagnostics,
) bool {
	toDelete := make([]string, 0, len(current))
	for key := range current {
		if _, keep := desired[key]; !keep {
			toDelete = append(toDelete, key)
		}
	}
	slices.Sort(toDelete)

	for _, key := range toDelete {
		delErr := r.client.DeleteAppSandboxEntitlement(ctx, versionID, key)
		if delErr != nil && !errors.Is(delErr, ascrunner.ErrNotFound) {
			diags.AddError("Failed to delete stale macOS sandbox entitlement", delErr.Error())
			return false
		}
	}
	return true
}

func extractStringMap(ctx context.Context, mapVal types.Map, diags *diag.Diagnostics) (map[string]string, bool) {
	if mapVal.IsNull() || mapVal.IsUnknown() {
		return map[string]string{}, true
	}
	var out map[string]string
	diags.Append(mapVal.ElementsAs(ctx, &out, false)...)
	if diags.HasError() {
		return nil, false
	}
	if out == nil {
		return map[string]string{}, true
	}
	return out, true
}

func sortedMapKeys(m map[string]string) []string {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	slices.Sort(keys)
	return keys
}
