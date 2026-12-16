package provider

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"

	"github.com/hashicorp/terraform-plugin-framework/diag"
	"github.com/hashicorp/terraform-plugin-framework/resource"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/planmodifier"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/stringplanmodifier"
	"github.com/hashicorp/terraform-plugin-framework/types"

	"github.com/shepherdjerred/monorepo/packages/terraform-provider-apple/internal/ascrunner"
)

var (
	_ resource.Resource                = &bundleIDAppGroupsResource{}
	_ resource.ResourceWithConfigure   = &bundleIDAppGroupsResource{}
	_ resource.ResourceWithImportState = &bundleIDAppGroupsResource{}
)

type bundleIDAppGroupsResource struct {
	client *ascrunner.Client
}

type bundleIDAppGroupsResourceModel struct {
	ID                  types.String `tfsdk:"id"`
	BundleIdentifier    types.String `tfsdk:"bundle_identifier"`
	BundleResourceID    types.String `tfsdk:"bundle_resource_id"`
	AppGroupIdentifiers types.Set    `tfsdk:"app_group_identifiers"`
}

// NewBundleIDAppGroupsResource returns a resource managing authoritative App Group bindings on a Bundle ID.
func NewBundleIDAppGroupsResource() resource.Resource {
	return &bundleIDAppGroupsResource{}
}

func (r *bundleIDAppGroupsResource) Metadata(_ context.Context, req resource.MetadataRequest, resp *resource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_bundle_id_app_groups"
}

func (r *bundleIDAppGroupsResource) Schema(_ context.Context, _ resource.SchemaRequest, resp *resource.SchemaResponse) {
	resp.Schema = schema.Schema{
		Description: "Manages the authoritative set of Apple Developer Portal App Groups bound to a Bundle ID.",
		Attributes: map[string]schema.Attribute{
			"id": schema.StringAttribute{
				Description: "Resource identifier, equal to bundle_identifier.",
				Computed:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.UseStateForUnknown(),
				},
			},
			"bundle_identifier": schema.StringAttribute{
				Description: "Reverse-DNS bundle identifier whose App Group bindings are managed.",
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
			"app_group_identifiers": schema.SetAttribute{
				Description: "Authoritative set of App Group identifiers (group.*) bound to the Bundle ID.",
				Required:    true,
				ElementType: types.StringType,
			},
		},
	}
}

func (r *bundleIDAppGroupsResource) Configure(_ context.Context, req resource.ConfigureRequest, resp *resource.ConfigureResponse) {
	r.client = extractClient(req.ProviderData, &resp.Diagnostics)
}

func (r *bundleIDAppGroupsResource) Create(ctx context.Context, req resource.CreateRequest, resp *resource.CreateResponse) {
	var plan bundleIDAppGroupsResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}

	next, ok := r.reconcileAppGroups(ctx, &plan, &resp.Diagnostics)
	if !ok {
		return
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *bundleIDAppGroupsResource) Read(ctx context.Context, req resource.ReadRequest, resp *resource.ReadResponse) {
	var state bundleIDAppGroupsResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	next, err := r.readAppGroups(ctx, state.BundleIdentifier.ValueString(), &resp.Diagnostics)
	if errors.Is(err, ascrunner.ErrNotFound) {
		resp.State.RemoveResource(ctx)
		return
	}
	if err != nil {
		resp.Diagnostics.AddError("Failed to read Bundle ID App Groups", err.Error())
		return
	}
	if resp.Diagnostics.HasError() {
		return
	}

	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *bundleIDAppGroupsResource) Update(ctx context.Context, req resource.UpdateRequest, resp *resource.UpdateResponse) {
	var plan bundleIDAppGroupsResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}

	next, ok := r.reconcileAppGroups(ctx, &plan, &resp.Diagnostics)
	if !ok {
		return
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *bundleIDAppGroupsResource) Delete(ctx context.Context, req resource.DeleteRequest, resp *resource.DeleteResponse) {
	var state bundleIDAppGroupsResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	bundleResourceID, err := r.resolveBundleResourceID(ctx, state.BundleResourceID.ValueString(), state.BundleIdentifier.ValueString())
	if errors.Is(err, ascrunner.ErrNotFound) {
		return
	}
	if err != nil {
		resp.Diagnostics.AddError("Failed to resolve Bundle ID for App Group cleanup", err.Error())
		return
	}

	if err := r.client.SetBundleIDAppGroups(ctx, bundleResourceID, nil); err != nil && !errors.Is(err, ascrunner.ErrNotFound) {
		resp.Diagnostics.AddError("Failed to clear Bundle ID App Groups", err.Error())
	}
}

func (r *bundleIDAppGroupsResource) ImportState(ctx context.Context, req resource.ImportStateRequest, resp *resource.ImportStateResponse) {
	bundleIdentifier := strings.TrimSpace(req.ID)
	if bundleIdentifier == "" {
		resp.Diagnostics.AddError(
			"Invalid Bundle ID App Groups import identifier",
			"Expected import ID format: <bundle_identifier> (for example, com.example.app).",
		)
		return
	}

	state, err := r.readAppGroups(ctx, bundleIdentifier, &resp.Diagnostics)
	if err != nil {
		resp.Diagnostics.AddError("Failed to import Bundle ID App Groups", err.Error())
		return
	}
	if resp.Diagnostics.HasError() {
		return
	}

	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
}

func (r *bundleIDAppGroupsResource) reconcileAppGroups(
	ctx context.Context,
	plan *bundleIDAppGroupsResourceModel,
	diags *diag.Diagnostics,
) (bundleIDAppGroupsResourceModel, bool) {
	var identifiers []string
	diags.Append(plan.AppGroupIdentifiers.ElementsAs(ctx, &identifiers, false)...)
	if diags.HasError() {
		return bundleIDAppGroupsResourceModel{}, false
	}
	slices.Sort(identifiers)

	bundleIdentifier := plan.BundleIdentifier.ValueString()
	bundle, err := r.client.FindPortalBundleID(ctx, bundleIdentifier)
	if err != nil {
		diags.AddError("Failed to resolve Developer Portal Bundle ID", err.Error())
		return bundleIDAppGroupsResourceModel{}, false
	}

	groups, err := r.client.ListAppGroups(ctx)
	if err != nil {
		diags.AddError("Failed to list Developer Portal App Groups", err.Error())
		return bundleIDAppGroupsResourceModel{}, false
	}

	groupIDs, err := resolveAppGroupIDs(identifiers, groups)
	if err != nil {
		diags.AddError("Unknown App Group identifier", err.Error())
		return bundleIDAppGroupsResourceModel{}, false
	}

	if err := r.client.SetBundleIDAppGroups(ctx, bundle.ID, groupIDs); err != nil {
		diags.AddError("Failed to bind App Groups to Bundle ID", err.Error())
		return bundleIDAppGroupsResourceModel{}, false
	}

	diags.AddWarning(
		"Provisioning profiles invalidated",
		fmt.Sprintf(
			"Updating App Group bindings for Bundle ID %q invalidates existing provisioning profiles containing this App ID until they are regenerated.",
			bundleIdentifier,
		),
	)

	setVal, setDiags := types.SetValueFrom(ctx, types.StringType, identifiers)
	diags.Append(setDiags...)
	if diags.HasError() {
		return bundleIDAppGroupsResourceModel{}, false
	}

	return bundleIDAppGroupsResourceModel{
		ID:                  types.StringValue(bundleIdentifier),
		BundleIdentifier:    types.StringValue(bundleIdentifier),
		BundleResourceID:    types.StringValue(bundle.ID),
		AppGroupIdentifiers: setVal,
	}, true
}

func (r *bundleIDAppGroupsResource) readAppGroups(
	ctx context.Context,
	bundleIdentifier string,
	diags *diag.Diagnostics,
) (bundleIDAppGroupsResourceModel, error) {
	bundle, err := r.client.FindPortalBundleID(ctx, bundleIdentifier)
	if err != nil {
		return bundleIDAppGroupsResourceModel{}, fmt.Errorf("find portal bundle id %q: %w", bundleIdentifier, err)
	}

	detailed, err := r.client.GetPortalBundleID(ctx, bundle.ID)
	if err != nil {
		return bundleIDAppGroupsResourceModel{}, fmt.Errorf("get portal bundle id %q: %w", bundle.ID, err)
	}

	groups, err := r.client.ListAppGroups(ctx)
	if err != nil {
		return bundleIDAppGroupsResourceModel{}, fmt.Errorf("list app groups: %w", err)
	}

	identifiers, err := mapAppGroupIDsToIdentifiers(detailed.AppGroupIDs, groups)
	if err != nil {
		return bundleIDAppGroupsResourceModel{}, err
	}

	setVal, setDiags := types.SetValueFrom(ctx, types.StringType, identifiers)
	diags.Append(setDiags...)
	if diags.HasError() {
		return bundleIDAppGroupsResourceModel{}, nil
	}

	return bundleIDAppGroupsResourceModel{
		ID:                  types.StringValue(bundleIdentifier),
		BundleIdentifier:    types.StringValue(bundleIdentifier),
		BundleResourceID:    types.StringValue(bundle.ID),
		AppGroupIdentifiers: setVal,
	}, nil
}

func (r *bundleIDAppGroupsResource) resolveBundleResourceID(ctx context.Context, existingID, bundleIdentifier string) (string, error) {
	if existingID != "" {
		return existingID, nil
	}
	bundle, err := r.client.FindPortalBundleID(ctx, bundleIdentifier)
	if err != nil {
		return "", fmt.Errorf("find portal bundle id %q: %w", bundleIdentifier, err)
	}
	return bundle.ID, nil
}

func resolveAppGroupIDs(identifiers []string, groups []ascrunner.AppGroup) ([]string, error) {
	byIdentifier := make(map[string]string, len(groups))
	for _, g := range groups {
		byIdentifier[g.Identifier] = g.ID
	}

	ids := make([]string, 0, len(identifiers))
	for _, ident := range identifiers {
		id, ok := byIdentifier[ident]
		if !ok {
			return nil, fmt.Errorf("app group %q does not exist in Apple Developer Portal", ident)
		}
		ids = append(ids, id)
	}
	return ids, nil
}

func mapAppGroupIDsToIdentifiers(groupIDs []string, groups []ascrunner.AppGroup) ([]string, error) {
	byID := make(map[string]string, len(groups))
	for _, g := range groups {
		byID[g.ID] = g.Identifier
	}

	identifiers := make([]string, 0, len(groupIDs))
	for _, id := range groupIDs {
		ident, ok := byID[id]
		if !ok {
			return nil, fmt.Errorf("app group resource ID %q returned by Apple Developer Portal was not found in app groups list", id)
		}
		identifiers = append(identifiers, ident)
	}
	slices.Sort(identifiers)
	return identifiers, nil
}
