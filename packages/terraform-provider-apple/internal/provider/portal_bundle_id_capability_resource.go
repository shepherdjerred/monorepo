package provider

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	"github.com/hashicorp/terraform-plugin-framework/diag"
	"github.com/hashicorp/terraform-plugin-framework/path"
	"github.com/hashicorp/terraform-plugin-framework/resource"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/planmodifier"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/stringplanmodifier"
	"github.com/hashicorp/terraform-plugin-framework/types"

	"github.com/shepherdjerred/monorepo/packages/terraform-provider-apple/internal/ascrunner"
)

var (
	_ resource.Resource                = &portalBundleIDCapabilityResource{}
	_ resource.ResourceWithConfigure   = &portalBundleIDCapabilityResource{}
	_ resource.ResourceWithImportState = &portalBundleIDCapabilityResource{}
)

type portalBundleIDCapabilityResource struct {
	client *ascrunner.Client
}

type portalBundleIDCapabilityResourceModel struct {
	ID               types.String `tfsdk:"id"`
	BundleIdentifier types.String `tfsdk:"bundle_identifier"`
	BundleResourceID types.String `tfsdk:"bundle_resource_id"`
	CapabilityID     types.String `tfsdk:"capability_id"`
	AssociationsJSON types.String `tfsdk:"associations_json"`
	SettingsJSON     types.String `tfsdk:"settings_json"`
	ParentBundleID   types.String `tfsdk:"parent_bundle_id"`
}

// NewPortalBundleIDCapabilityResource returns a resource managing a Developer Portal-only capability on a Bundle ID.
func NewPortalBundleIDCapabilityResource() resource.Resource {
	return &portalBundleIDCapabilityResource{}
}

func (r *portalBundleIDCapabilityResource) Metadata(_ context.Context, req resource.MetadataRequest, resp *resource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_portal_bundle_id_capability"
}

func (r *portalBundleIDCapabilityResource) Schema(_ context.Context, _ resource.SchemaRequest, resp *resource.SchemaResponse) {
	resp.Schema = schema.Schema{
		Description: "Manages a Developer Portal-only Bundle ID capability not exposed by the official App Store Connect API.",
		Attributes: map[string]schema.Attribute{
			"id": schema.StringAttribute{
				Description: "Composite resource identifier in the format <bundle_identifier>/<capability_id>.",
				Computed:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.UseStateForUnknown(),
				},
			},
			"bundle_identifier": schema.StringAttribute{
				Description: "Reverse-DNS bundle identifier receiving this Developer Portal capability.",
				Required:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.RequiresReplace(),
				},
			},
			"bundle_resource_id": schema.StringAttribute{
				Description: "Opaque Apple Developer Portal resource identifier for the Bundle ID.",
				Computed:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.UseStateForUnknown(),
				},
			},
			"capability_id": schema.StringAttribute{
				Description: "Developer Portal capability identifier.",
				Required:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.RequiresReplace(),
				},
			},
			"associations_json": schema.StringAttribute{
				Description: "Optional JSON-encoded capability associations payload.",
				Optional:    true,
			},
			"settings_json": schema.StringAttribute{
				Description: "Optional JSON-encoded capability settings array.",
				Optional:    true,
			},
			"parent_bundle_id": schema.StringAttribute{
				Description: "Optional opaque parent app Bundle ID resource ID. When set, syncs this App Clip Bundle ID capability with its parentBundleId relationship via sync-app-clip.",
				Optional:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.RequiresReplace(),
				},
			},
		},
	}
}

func (r *portalBundleIDCapabilityResource) Configure(_ context.Context, req resource.ConfigureRequest, resp *resource.ConfigureResponse) {
	r.client = extractClient(req.ProviderData, &resp.Diagnostics)
}

func (r *portalBundleIDCapabilityResource) Create(ctx context.Context, req resource.CreateRequest, resp *resource.CreateResponse) {
	var plan portalBundleIDCapabilityResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}

	next, ok := r.applyCapability(ctx, &plan, &resp.Diagnostics)
	if !ok {
		return
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *portalBundleIDCapabilityResource) Read(ctx context.Context, req resource.ReadRequest, resp *resource.ReadResponse) {
	var state portalBundleIDCapabilityResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	bundleIdentifier := state.BundleIdentifier.ValueString()
	capabilityID := state.CapabilityID.ValueString()

	bundle, found, err := r.lookupEnabledCapability(ctx, bundleIdentifier, capabilityID)
	if errors.Is(err, ascrunner.ErrNotFound) {
		resp.State.RemoveResource(ctx)
		return
	}
	if err != nil {
		resp.Diagnostics.AddError("Failed to read Developer Portal Bundle ID capability", err.Error())
		return
	}

	associations, err := resolvePortalAssociations(state.AssociationsJSON, found.AssociationsJSON)
	if err != nil {
		resp.Diagnostics.AddError("Failed to normalize capability associations JSON", err.Error())
		return
	}

	settings, err := resolvePortalSettings(state.SettingsJSON, found.SettingsJSON)
	if err != nil {
		resp.Diagnostics.AddError("Failed to normalize capability settings JSON", err.Error())
		return
	}

	next := portalBundleIDCapabilityResourceModel{
		ID:               types.StringValue(bundleIdentifier + "/" + capabilityID),
		BundleIdentifier: types.StringValue(bundleIdentifier),
		BundleResourceID: types.StringValue(bundle.ID),
		CapabilityID:     types.StringValue(capabilityID),
		AssociationsJSON: associations,
		SettingsJSON:     settings,
		ParentBundleID:   state.ParentBundleID,
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *portalBundleIDCapabilityResource) Update(ctx context.Context, req resource.UpdateRequest, resp *resource.UpdateResponse) {
	var plan portalBundleIDCapabilityResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}

	next, ok := r.applyCapability(ctx, &plan, &resp.Diagnostics)
	if !ok {
		return
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *portalBundleIDCapabilityResource) Delete(ctx context.Context, req resource.DeleteRequest, resp *resource.DeleteResponse) {
	var state portalBundleIDCapabilityResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	bundleResourceID := state.BundleResourceID.ValueString()
	if bundleResourceID == "" {
		bundle, err := r.client.FindPortalBundleID(ctx, state.BundleIdentifier.ValueString())
		if errors.Is(err, ascrunner.ErrNotFound) {
			return
		}
		if err != nil {
			resp.Diagnostics.AddError("Failed to resolve Bundle ID for capability disable", err.Error())
			return
		}
		bundleResourceID = bundle.ID
	}

	err := r.client.DisablePortalBundleIDCapability(ctx, bundleResourceID, state.CapabilityID.ValueString())
	if err != nil && !errors.Is(err, ascrunner.ErrNotFound) {
		resp.Diagnostics.AddError("Failed to disable Developer Portal Bundle ID capability", err.Error())
	}
}

func (r *portalBundleIDCapabilityResource) ImportState(ctx context.Context, req resource.ImportStateRequest, resp *resource.ImportStateResponse) {
	bundleIdentifier, capabilityID, ok := strings.Cut(strings.TrimSpace(req.ID), "/")
	if !ok || bundleIdentifier == "" || capabilityID == "" {
		resp.Diagnostics.AddError(
			"Invalid Developer Portal Bundle ID capability import ID",
			"Expected import ID format: <bundle_identifier>/<capability_id>.",
		)
		return
	}

	bundle, found, err := r.lookupEnabledCapability(ctx, bundleIdentifier, capabilityID)
	if err != nil {
		resp.Diagnostics.AddError("Failed to import Developer Portal Bundle ID capability", err.Error())
		return
	}

	associations, err := resolvePortalAssociations(types.StringNull(), found.AssociationsJSON)
	if err != nil {
		resp.Diagnostics.AddError("Failed to normalize imported capability associations JSON", err.Error())
		return
	}

	settings, err := resolvePortalSettings(types.StringNull(), found.SettingsJSON)
	if err != nil {
		resp.Diagnostics.AddError("Failed to normalize imported capability settings JSON", err.Error())
		return
	}

	state := portalBundleIDCapabilityResourceModel{
		ID:               types.StringValue(bundleIdentifier + "/" + capabilityID),
		BundleIdentifier: types.StringValue(bundleIdentifier),
		BundleResourceID: types.StringValue(bundle.ID),
		CapabilityID:     types.StringValue(capabilityID),
		AssociationsJSON: associations,
		SettingsJSON:     settings,
		ParentBundleID:   types.StringNull(),
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
}

func (r *portalBundleIDCapabilityResource) applyCapability(
	ctx context.Context,
	plan *portalBundleIDCapabilityResourceModel,
	diags *diag.Diagnostics,
) (portalBundleIDCapabilityResourceModel, bool) {
	associations, err := canonicalPlanAssociations(plan.AssociationsJSON)
	if err != nil {
		diags.AddAttributeError(path.Root("associations_json"), "Invalid capability associations JSON", err.Error())
		return portalBundleIDCapabilityResourceModel{}, false
	}

	settings, err := canonicalPlanPortalSettings(plan.SettingsJSON)
	if err != nil {
		diags.AddAttributeError(path.Root("settings_json"), "Invalid capability settings JSON", err.Error())
		return portalBundleIDCapabilityResourceModel{}, false
	}

	parentBundleID := strings.TrimSpace(plan.ParentBundleID.ValueString())
	if parentBundleID != "" && associations != "" {
		diags.AddAttributeError(
			path.Root("associations_json"),
			"Conflicting capability attributes",
			"associations_json cannot be set when parent_bundle_id is configured for App Clip sync-app-clip.",
		)
		return portalBundleIDCapabilityResourceModel{}, false
	}

	bundleIdentifier := plan.BundleIdentifier.ValueString()
	capabilityID := plan.CapabilityID.ValueString()

	bundle, err := r.client.FindPortalBundleID(ctx, bundleIdentifier)
	if err != nil {
		diags.AddError("Failed to resolve Developer Portal Bundle ID", err.Error())
		return portalBundleIDCapabilityResourceModel{}, false
	}

	if err := r.enableOrSyncCapability(ctx, bundle.ID, parentBundleID, capabilityID, associations, settings); err != nil {
		diags.AddError("Failed to enable Developer Portal Bundle ID capability", err.Error())
		return portalBundleIDCapabilityResourceModel{}, false
	}

	return portalBundleIDCapabilityResourceModel{
		ID:               types.StringValue(bundleIdentifier + "/" + capabilityID),
		BundleIdentifier: plan.BundleIdentifier,
		BundleResourceID: types.StringValue(bundle.ID),
		CapabilityID:     plan.CapabilityID,
		AssociationsJSON: plan.AssociationsJSON,
		SettingsJSON:     plan.SettingsJSON,
		ParentBundleID:   plan.ParentBundleID,
	}, true
}

func (r *portalBundleIDCapabilityResource) enableOrSyncCapability(
	ctx context.Context,
	bundleResourceID, parentBundleID, capabilityID, associations, settings string,
) error {
	if parentBundleID != "" {
		if err := r.client.SyncAppClipCapability(ctx, bundleResourceID, parentBundleID, capabilityID, settings); err != nil {
			return fmt.Errorf("sync app clip capability %q: %w", capabilityID, err)
		}
		return nil
	}
	if err := r.client.EnablePortalBundleIDCapability(ctx, bundleResourceID, capabilityID, associations, settings); err != nil {
		return fmt.Errorf("enable portal capability %q: %w", capabilityID, err)
	}
	return nil
}

func (r *portalBundleIDCapabilityResource) lookupEnabledCapability(
	ctx context.Context,
	bundleIdentifier, capabilityID string,
) (*ascrunner.PortalBundleID, *ascrunner.PortalCapability, error) {
	bundle, err := r.client.FindPortalBundleID(ctx, bundleIdentifier)
	if err != nil {
		return nil, nil, fmt.Errorf("find portal bundle id %q: %w", bundleIdentifier, err)
	}

	caps, err := r.client.ListPortalBundleIDCapabilities(ctx, bundle.ID)
	if err != nil {
		return nil, nil, fmt.Errorf("list portal capabilities for %q: %w", bundle.ID, err)
	}

	for i := range caps {
		if caps[i].CapabilityID == capabilityID && caps[i].Enabled {
			return bundle, &caps[i], nil
		}
	}
	return nil, nil, fmt.Errorf("%w: portal capability %q on %q", ascrunner.ErrNotFound, capabilityID, bundleIdentifier)
}

func canonicalPlanAssociations(attr types.String) (string, error) {
	if attr.IsNull() || attr.IsUnknown() {
		return "", nil
	}
	return canonicalJSON(attr.ValueString())
}

func canonicalAPIAssociations(raw json.RawMessage) (string, error) {
	trimmed := strings.TrimSpace(string(raw))
	if trimmed == "" || trimmed == "null" || trimmed == "{}" {
		return "", nil
	}
	return canonicalJSON(trimmed)
}

func resolvePortalAssociations(prior types.String, raw json.RawMessage) (types.String, error) {
	apiCanon, err := canonicalAPIAssociations(raw)
	if err != nil {
		return types.StringNull(), err
	}
	if !prior.IsNull() && !prior.IsUnknown() {
		priorCanon, priorErr := canonicalJSON(prior.ValueString())
		if priorErr == nil && (priorCanon == apiCanon || (priorCanon == "{}" && apiCanon == "")) {
			return prior, nil
		}
	}
	return stringValueOrNull(apiCanon), nil
}

func canonicalPlanPortalSettings(attr types.String) (string, error) {
	if attr.IsNull() || attr.IsUnknown() {
		return "", nil
	}
	return canonicalJSON(attr.ValueString())
}

func canonicalAPIPortalSettings(raw json.RawMessage) (string, error) {
	trimmed := strings.TrimSpace(string(raw))
	if trimmed == "" || trimmed == "null" || trimmed == "[]" {
		return "", nil
	}
	return canonicalJSON(trimmed)
}

func resolvePortalSettings(prior types.String, raw json.RawMessage) (types.String, error) {
	apiCanon, err := canonicalAPIPortalSettings(raw)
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
