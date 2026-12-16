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
	_ resource.Resource                = &bundleIDICloudContainersResource{}
	_ resource.ResourceWithConfigure   = &bundleIDICloudContainersResource{}
	_ resource.ResourceWithImportState = &bundleIDICloudContainersResource{}
)

type bundleIDICloudContainersResource struct {
	client *ascrunner.Client
}

type bundleIDICloudContainersResourceModel struct {
	ID                   types.String `tfsdk:"id"`
	BundleIdentifier     types.String `tfsdk:"bundle_identifier"`
	BundleResourceID     types.String `tfsdk:"bundle_resource_id"`
	ContainerIdentifiers types.Set    `tfsdk:"container_identifiers"`
}

// NewBundleIDICloudContainersResource returns a resource managing authoritative iCloud container bindings on a Bundle ID.
func NewBundleIDICloudContainersResource() resource.Resource {
	return &bundleIDICloudContainersResource{}
}

func (r *bundleIDICloudContainersResource) Metadata(_ context.Context, req resource.MetadataRequest, resp *resource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_bundle_id_icloud_containers"
}

func (r *bundleIDICloudContainersResource) Schema(_ context.Context, _ resource.SchemaRequest, resp *resource.SchemaResponse) {
	resp.Schema = schema.Schema{
		Description: "Manages the authoritative set of Apple Developer Portal iCloud containers bound to a Bundle ID.",
		Attributes: map[string]schema.Attribute{
			"id": schema.StringAttribute{
				Description: "Resource identifier, equal to bundle_identifier.",
				Computed:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.UseStateForUnknown(),
				},
			},
			"bundle_identifier": schema.StringAttribute{
				Description: "Reverse-DNS bundle identifier whose iCloud container bindings are managed.",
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
			"container_identifiers": schema.SetAttribute{
				Description: "Authoritative set of iCloud container identifiers (iCloud.*) bound to the Bundle ID.",
				Required:    true,
				ElementType: types.StringType,
			},
		},
	}
}

func (r *bundleIDICloudContainersResource) Configure(_ context.Context, req resource.ConfigureRequest, resp *resource.ConfigureResponse) {
	r.client = extractClient(req.ProviderData, &resp.Diagnostics)
}

func (r *bundleIDICloudContainersResource) Create(ctx context.Context, req resource.CreateRequest, resp *resource.CreateResponse) {
	var plan bundleIDICloudContainersResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}

	next, ok := r.reconcileICloudContainers(ctx, &plan, &resp.Diagnostics)
	if !ok {
		return
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *bundleIDICloudContainersResource) Read(ctx context.Context, req resource.ReadRequest, resp *resource.ReadResponse) {
	var state bundleIDICloudContainersResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	next, err := r.readICloudContainers(ctx, state.BundleIdentifier.ValueString(), &resp.Diagnostics)
	if errors.Is(err, ascrunner.ErrNotFound) {
		resp.State.RemoveResource(ctx)
		return
	}
	if err != nil {
		resp.Diagnostics.AddError("Failed to read Bundle ID iCloud containers", err.Error())
		return
	}
	if resp.Diagnostics.HasError() {
		return
	}

	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *bundleIDICloudContainersResource) Update(ctx context.Context, req resource.UpdateRequest, resp *resource.UpdateResponse) {
	var plan bundleIDICloudContainersResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}

	next, ok := r.reconcileICloudContainers(ctx, &plan, &resp.Diagnostics)
	if !ok {
		return
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *bundleIDICloudContainersResource) Delete(ctx context.Context, req resource.DeleteRequest, resp *resource.DeleteResponse) {
	var state bundleIDICloudContainersResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	bundleResourceID, err := r.resolveBundleResourceID(ctx, state.BundleResourceID.ValueString(), state.BundleIdentifier.ValueString())
	if errors.Is(err, ascrunner.ErrNotFound) {
		return
	}
	if err != nil {
		resp.Diagnostics.AddError("Failed to resolve Bundle ID for iCloud container cleanup", err.Error())
		return
	}

	if err := r.client.SetBundleIDICloudContainers(ctx, bundleResourceID, []string{}); err != nil && !errors.Is(err, ascrunner.ErrNotFound) {
		resp.Diagnostics.AddError("Failed to clear Bundle ID iCloud containers", err.Error())
	}
}

func (r *bundleIDICloudContainersResource) ImportState(ctx context.Context, req resource.ImportStateRequest, resp *resource.ImportStateResponse) {
	bundleIdentifier := strings.TrimSpace(req.ID)
	if bundleIdentifier == "" {
		resp.Diagnostics.AddError(
			"Invalid Bundle ID iCloud containers import identifier",
			"Expected import ID format: <bundle_identifier> (for example, com.example.app).",
		)
		return
	}

	state, err := r.readICloudContainers(ctx, bundleIdentifier, &resp.Diagnostics)
	if err != nil {
		resp.Diagnostics.AddError("Failed to import Bundle ID iCloud containers", err.Error())
		return
	}
	if resp.Diagnostics.HasError() {
		return
	}

	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
}

func (r *bundleIDICloudContainersResource) reconcileICloudContainers(
	ctx context.Context,
	plan *bundleIDICloudContainersResourceModel,
	diags *diag.Diagnostics,
) (bundleIDICloudContainersResourceModel, bool) {
	var identifiers []string
	diags.Append(plan.ContainerIdentifiers.ElementsAs(ctx, &identifiers, false)...)
	if diags.HasError() {
		return bundleIDICloudContainersResourceModel{}, false
	}
	slices.Sort(identifiers)

	bundleIdentifier := plan.BundleIdentifier.ValueString()
	bundle, err := r.client.FindPortalBundleID(ctx, bundleIdentifier)
	if err != nil {
		diags.AddError("Failed to resolve Developer Portal Bundle ID", err.Error())
		return bundleIDICloudContainersResourceModel{}, false
	}

	containers, err := r.client.ListICloudContainers(ctx)
	if err != nil {
		diags.AddError("Failed to list Developer Portal iCloud containers", err.Error())
		return bundleIDICloudContainersResourceModel{}, false
	}

	containerIDs, err := resolveICloudContainerIDs(identifiers, containers)
	if err != nil {
		diags.AddError("Unknown iCloud container identifier", err.Error())
		return bundleIDICloudContainersResourceModel{}, false
	}

	if err := r.client.SetBundleIDICloudContainers(ctx, bundle.ID, containerIDs); err != nil {
		diags.AddError("Failed to bind iCloud containers to Bundle ID", err.Error())
		return bundleIDICloudContainersResourceModel{}, false
	}

	diags.AddWarning(
		"Provisioning profiles invalidated",
		fmt.Sprintf(
			"Updating iCloud container bindings for Bundle ID %q invalidates existing provisioning profiles containing this App ID until they are regenerated.",
			bundleIdentifier,
		),
	)

	setVal, setDiags := types.SetValueFrom(ctx, types.StringType, identifiers)
	diags.Append(setDiags...)
	if diags.HasError() {
		return bundleIDICloudContainersResourceModel{}, false
	}

	return bundleIDICloudContainersResourceModel{
		ID:                   types.StringValue(bundleIdentifier),
		BundleIdentifier:     types.StringValue(bundleIdentifier),
		BundleResourceID:     types.StringValue(bundle.ID),
		ContainerIdentifiers: setVal,
	}, true
}

func (r *bundleIDICloudContainersResource) readICloudContainers(
	ctx context.Context,
	bundleIdentifier string,
	diags *diag.Diagnostics,
) (bundleIDICloudContainersResourceModel, error) {
	bundle, err := r.client.FindPortalBundleID(ctx, bundleIdentifier)
	if err != nil {
		return bundleIDICloudContainersResourceModel{}, fmt.Errorf("find portal bundle id %q: %w", bundleIdentifier, err)
	}

	detailed, err := r.client.GetPortalBundleID(ctx, bundle.ID)
	if err != nil {
		return bundleIDICloudContainersResourceModel{}, fmt.Errorf("get portal bundle id %q: %w", bundle.ID, err)
	}

	containers, err := r.client.ListICloudContainers(ctx)
	if err != nil {
		return bundleIDICloudContainersResourceModel{}, fmt.Errorf("list icloud containers: %w", err)
	}

	identifiers, err := mapICloudContainerIDsToIdentifiers(detailed.CloudContainers, containers)
	if err != nil {
		return bundleIDICloudContainersResourceModel{}, err
	}

	setVal, setDiags := types.SetValueFrom(ctx, types.StringType, identifiers)
	diags.Append(setDiags...)
	if diags.HasError() {
		return bundleIDICloudContainersResourceModel{}, nil
	}

	return bundleIDICloudContainersResourceModel{
		ID:                   types.StringValue(bundleIdentifier),
		BundleIdentifier:     types.StringValue(bundleIdentifier),
		BundleResourceID:     types.StringValue(bundle.ID),
		ContainerIdentifiers: setVal,
	}, nil
}

func (r *bundleIDICloudContainersResource) resolveBundleResourceID(ctx context.Context, existingID, bundleIdentifier string) (string, error) {
	if existingID != "" {
		return existingID, nil
	}
	bundle, err := r.client.FindPortalBundleID(ctx, bundleIdentifier)
	if err != nil {
		return "", fmt.Errorf("find portal bundle id %q: %w", bundleIdentifier, err)
	}
	return bundle.ID, nil
}

func resolveICloudContainerIDs(identifiers []string, containers []ascrunner.ICloudContainer) ([]string, error) {
	byIdentifier := make(map[string]string, len(containers))
	for _, c := range containers {
		byIdentifier[c.Identifier] = c.ID
	}

	ids := make([]string, 0, len(identifiers))
	for _, ident := range identifiers {
		id, ok := byIdentifier[ident]
		if !ok {
			return nil, fmt.Errorf("icloud container %q does not exist in Apple Developer Portal", ident)
		}
		ids = append(ids, id)
	}
	return ids, nil
}

func mapICloudContainerIDsToIdentifiers(containerIDs []string, containers []ascrunner.ICloudContainer) ([]string, error) {
	byID := make(map[string]string, len(containers))
	for _, c := range containers {
		byID[c.ID] = c.Identifier
	}

	identifiers := make([]string, 0, len(containerIDs))
	for _, id := range containerIDs {
		ident, ok := byID[id]
		if !ok {
			return nil, fmt.Errorf("icloud container resource ID %q returned by Apple Developer Portal was not found in containers list", id)
		}
		identifiers = append(identifiers, ident)
	}
	slices.Sort(identifiers)
	return identifiers, nil
}
