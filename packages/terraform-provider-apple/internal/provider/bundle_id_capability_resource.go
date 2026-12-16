package provider

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	"github.com/hashicorp/terraform-plugin-framework/path"
	"github.com/hashicorp/terraform-plugin-framework/resource"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/planmodifier"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/stringplanmodifier"
	"github.com/hashicorp/terraform-plugin-framework/types"

	"github.com/shepherdjerred/monorepo/packages/terraform-provider-apple/internal/ascrunner"
)

var (
	_ resource.Resource                = &bundleIDCapabilityResource{}
	_ resource.ResourceWithConfigure   = &bundleIDCapabilityResource{}
	_ resource.ResourceWithImportState = &bundleIDCapabilityResource{}
)

type bundleIDCapabilityResource struct {
	client *ascrunner.Client
}

type bundleIDCapabilityResourceModel struct {
	ID             types.String `tfsdk:"id"`
	BundleID       types.String `tfsdk:"bundle_id"`
	CapabilityType types.String `tfsdk:"capability_type"`
	SettingsJSON   types.String `tfsdk:"settings_json"`
}

// NewBundleIDCapabilityResource returns a resource managing an official Bundle ID capability.
func NewBundleIDCapabilityResource() resource.Resource {
	return &bundleIDCapabilityResource{}
}

func (r *bundleIDCapabilityResource) Metadata(_ context.Context, req resource.MetadataRequest, resp *resource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_bundle_id_capability"
}

func (r *bundleIDCapabilityResource) Schema(_ context.Context, _ resource.SchemaRequest, resp *resource.SchemaResponse) {
	resp.Schema = schema.Schema{
		Description: "Manages an official App Store Connect capability enabled on a Bundle ID.",
		Attributes: map[string]schema.Attribute{
			"id": schema.StringAttribute{
				Description: "Opaque App Store Connect capability resource identifier.",
				Computed:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.UseStateForUnknown(),
				},
			},
			"bundle_id": schema.StringAttribute{
				Description: "Opaque App Store Connect Bundle ID resource identifier.",
				Required:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.RequiresReplace(),
				},
			},
			"capability_type": schema.StringAttribute{
				Description: "App Store Connect capability type identifier (for example, ICLOUD or PUSH_NOTIFICATIONS).",
				Required:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.RequiresReplace(),
				},
			},
			"settings_json": schema.StringAttribute{
				Description: "Optional JSON-encoded capability settings array.",
				Optional:    true,
			},
		},
	}
}

func (r *bundleIDCapabilityResource) Configure(_ context.Context, req resource.ConfigureRequest, resp *resource.ConfigureResponse) {
	r.client = extractClient(req.ProviderData, &resp.Diagnostics)
}

func (r *bundleIDCapabilityResource) Create(ctx context.Context, req resource.CreateRequest, resp *resource.CreateResponse) {
	var plan bundleIDCapabilityResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}

	settings, err := canonicalPlanSettings(plan.SettingsJSON)
	if err != nil {
		resp.Diagnostics.AddAttributeError(path.Root("settings_json"), "Invalid capability settings JSON", err.Error())
		return
	}

	created, err := r.client.AddBundleIDCapability(
		ctx,
		plan.BundleID.ValueString(),
		plan.CapabilityType.ValueString(),
		settings,
	)
	if err != nil {
		resp.Diagnostics.AddError("Failed to enable Bundle ID capability", err.Error())
		return
	}

	state := bundleIDCapabilityResourceModel{
		ID:             types.StringValue(created.ID),
		BundleID:       plan.BundleID,
		CapabilityType: types.StringValue(created.CapabilityType),
		SettingsJSON:   plan.SettingsJSON,
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
}

func (r *bundleIDCapabilityResource) Read(ctx context.Context, req resource.ReadRequest, resp *resource.ReadResponse) {
	var state bundleIDCapabilityResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	caps, err := r.client.ListBundleIDCapabilities(ctx, state.BundleID.ValueString())
	if errors.Is(err, ascrunner.ErrNotFound) {
		resp.State.RemoveResource(ctx)
		return
	}
	if err != nil {
		resp.Diagnostics.AddError("Failed to list Bundle ID capabilities", err.Error())
		return
	}

	found, ok := findBundleIDCapability(caps, state.ID.ValueString(), state.CapabilityType.ValueString())
	if !ok {
		resp.State.RemoveResource(ctx)
		return
	}

	resolvedSettings, err := resolveCapabilitySettings(state.SettingsJSON, found.SettingsJSON)
	if err != nil {
		resp.Diagnostics.AddError("Failed to normalize capability settings JSON", err.Error())
		return
	}

	next := bundleIDCapabilityResourceModel{
		ID:             types.StringValue(found.ID),
		BundleID:       state.BundleID,
		CapabilityType: types.StringValue(found.CapabilityType),
		SettingsJSON:   resolvedSettings,
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *bundleIDCapabilityResource) Update(ctx context.Context, req resource.UpdateRequest, resp *resource.UpdateResponse) {
	var plan, state bundleIDCapabilityResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	settings, err := canonicalPlanSettings(plan.SettingsJSON)
	if err != nil {
		resp.Diagnostics.AddAttributeError(path.Root("settings_json"), "Invalid capability settings JSON", err.Error())
		return
	}
	if settings == "" {
		settings = "[]"
	}

	updated, err := r.client.UpdateBundleIDCapability(ctx, state.ID.ValueString(), settings)
	if err != nil {
		resp.Diagnostics.AddError("Failed to update Bundle ID capability", err.Error())
		return
	}

	next := bundleIDCapabilityResourceModel{
		ID:             types.StringValue(updated.ID),
		BundleID:       plan.BundleID,
		CapabilityType: types.StringValue(updated.CapabilityType),
		SettingsJSON:   plan.SettingsJSON,
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *bundleIDCapabilityResource) Delete(ctx context.Context, req resource.DeleteRequest, resp *resource.DeleteResponse) {
	var state bundleIDCapabilityResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	err := r.client.RemoveBundleIDCapability(ctx, state.ID.ValueString())
	if err != nil && !errors.Is(err, ascrunner.ErrNotFound) {
		resp.Diagnostics.AddError("Failed to disable Bundle ID capability", err.Error())
	}
}

func (r *bundleIDCapabilityResource) ImportState(ctx context.Context, req resource.ImportStateRequest, resp *resource.ImportStateResponse) {
	bundleID, capType, ok := strings.Cut(req.ID, "/")
	if !ok || bundleID == "" || capType == "" {
		resp.Diagnostics.AddError(
			"Invalid Bundle ID capability import ID",
			"Expected import ID format: <bundle_resource_id>/<capability_type>.",
		)
		return
	}

	caps, err := r.client.ListBundleIDCapabilities(ctx, bundleID)
	if err != nil {
		resp.Diagnostics.AddError("Failed to list Bundle ID capabilities for import", err.Error())
		return
	}

	found, matched := findBundleIDCapability(caps, "", capType)
	if !matched {
		resp.Diagnostics.AddError(
			"Bundle ID capability not found",
			fmt.Sprintf("Capability %q is not enabled on Bundle ID %q.", capType, bundleID),
		)
		return
	}

	settings, err := resolveCapabilitySettings(types.StringNull(), found.SettingsJSON)
	if err != nil {
		resp.Diagnostics.AddError("Failed to normalize imported capability settings JSON", err.Error())
		return
	}

	state := bundleIDCapabilityResourceModel{
		ID:             types.StringValue(found.ID),
		BundleID:       types.StringValue(bundleID),
		CapabilityType: types.StringValue(found.CapabilityType),
		SettingsJSON:   settings,
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
}

func findBundleIDCapability(caps []ascrunner.BundleIDCapability, id, capType string) (*ascrunner.BundleIDCapability, bool) {
	if id != "" {
		for i := range caps {
			if caps[i].ID == id {
				return &caps[i], true
			}
		}
	}
	if capType != "" {
		for i := range caps {
			if caps[i].CapabilityType == capType {
				return &caps[i], true
			}
		}
	}
	return nil, false
}

func canonicalPlanSettings(attr types.String) (string, error) {
	if attr.IsNull() || attr.IsUnknown() {
		return "", nil
	}
	return canonicalJSON(attr.ValueString())
}

func canonicalAPISettings(raw json.RawMessage) (string, error) {
	trimmed := strings.TrimSpace(string(raw))
	if trimmed == "" || trimmed == "null" || trimmed == "[]" {
		return "", nil
	}
	return canonicalJSON(trimmed)
}

func resolveCapabilitySettings(prior types.String, raw json.RawMessage) (types.String, error) {
	apiCanon, err := canonicalAPISettings(raw)
	if err != nil {
		return types.StringNull(), err
	}
	if !prior.IsNull() && !prior.IsUnknown() {
		priorCanon, priorErr := canonicalJSON(prior.ValueString())
		if priorErr == nil && (priorCanon == apiCanon || (priorCanon == "[]" && apiCanon == "")) {
			return prior, nil
		}
	}
	return stringValueOrNull(apiCanon), nil
}
