package access

import (
	"context"
	"errors"
	"slices"
	"strings"

	"github.com/hashicorp/terraform-plugin-framework-validators/setvalidator"
	"github.com/hashicorp/terraform-plugin-framework/diag"
	"github.com/hashicorp/terraform-plugin-framework/path"
	"github.com/hashicorp/terraform-plugin-framework/resource"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/booldefault"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/planmodifier"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/stringplanmodifier"
	"github.com/hashicorp/terraform-plugin-framework/schema/validator"
	"github.com/hashicorp/terraform-plugin-framework/types"

	"github.com/shepherdjerred/monorepo/packages/terraform-provider-apple/internal/ascrunner"
	"github.com/shepherdjerred/monorepo/packages/terraform-provider-apple/internal/providerutil"
)

var (
	_ resource.Resource                = &betaTesterResource{}
	_ resource.ResourceWithConfigure   = &betaTesterResource{}
	_ resource.ResourceWithImportState = &betaTesterResource{}
)

type betaTesterResource struct {
	client *ascrunner.Client
}

type betaTesterResourceModel struct {
	ID           types.String `tfsdk:"id"`
	AppID        types.String `tfsdk:"app_id"`
	Email        types.String `tfsdk:"email"`
	FirstName    types.String `tfsdk:"first_name"`
	LastName     types.String `tfsdk:"last_name"`
	GroupIDs     types.Set    `tfsdk:"group_ids"`
	GlobalDelete types.Bool   `tfsdk:"global_delete"`
	InviteType   types.String `tfsdk:"invite_type"`
	State        types.String `tfsdk:"state"`
}

// NewBetaTesterResource returns a resource managing a TestFlight beta tester and group memberships.
func NewBetaTesterResource() resource.Resource {
	return &betaTesterResource{}
}

func (r *betaTesterResource) Metadata(_ context.Context, req resource.MetadataRequest, resp *resource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_beta_tester"
}

func (r *betaTesterResource) Schema(_ context.Context, _ resource.SchemaRequest, resp *resource.SchemaResponse) {
	resp.Schema = schema.Schema{
		Description: "Manages a TestFlight beta tester and their beta group memberships via the official App Store Connect REST API.",
		Attributes: map[string]schema.Attribute{
			"id": schema.StringAttribute{
				Description: "Opaque TestFlight beta tester identifier.",
				Computed:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.UseStateForUnknown(),
				},
			},
			"app_id": schema.StringAttribute{
				Description: "App Store Connect application identifier scoping the tester's beta groups.",
				Required:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.RequiresReplace(),
				},
			},
			"email": schema.StringAttribute{
				Description: "Email address of the TestFlight beta tester.",
				Required:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.RequiresReplace(),
				},
			},
			"first_name": schema.StringAttribute{
				Description: "First name of the TestFlight beta tester (applied on creation).",
				Optional:    true,
				Computed:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.UseStateForUnknown(),
					stringplanmodifier.RequiresReplaceIfConfigured(),
				},
			},
			"last_name": schema.StringAttribute{
				Description: "Last name of the TestFlight beta tester (applied on creation).",
				Optional:    true,
				Computed:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.UseStateForUnknown(),
					stringplanmodifier.RequiresReplaceIfConfigured(),
				},
			},
			"group_ids": schema.SetAttribute{
				Description: "Set of TestFlight beta group IDs assigned to this tester for app_id. Memberships in other apps are preserved.",
				Required:    true,
				ElementType: types.StringType,
				Validators: []validator.Set{
					setvalidator.SizeAtLeast(1),
				},
			},
			"global_delete": schema.BoolAttribute{
				Description: "When false (default), destroy detaches the tester from group_ids without removing them team-wide. When true, destroy deletes the tester across all apps on the team.",
				Optional:    true,
				Computed:    true,
				Default:     booldefault.StaticBool(false),
			},
			"invite_type": schema.StringAttribute{
				Description: "How the tester was invited to TestFlight (for example, EMAIL or PUBLIC_LINK).",
				Computed:    true,
			},
			"state": schema.StringAttribute{
				Description: "Current TestFlight enrollment state of the tester.",
				Computed:    true,
			},
		},
	}
}

func (r *betaTesterResource) Configure(_ context.Context, req resource.ConfigureRequest, resp *resource.ConfigureResponse) {
	r.client = providerutil.ExtractClient(req.ProviderData, &resp.Diagnostics)
}

func (r *betaTesterResource) Create(ctx context.Context, req resource.CreateRequest, resp *resource.CreateResponse) {
	var plan betaTesterResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}

	groupIDs, ok := providerutil.ExtractStringSet(ctx, plan.GroupIDs, &resp.Diagnostics)
	if !ok {
		return
	}
	slices.Sort(groupIDs)
	if !r.validateAppGroups(ctx, plan.AppID.ValueString(), groupIDs, &resp.Diagnostics) {
		return
	}

	input := ascrunner.BetaTesterCreateInput{
		AppID:     plan.AppID.ValueString(),
		Email:     plan.Email.ValueString(),
		FirstName: plan.FirstName.ValueString(),
		LastName:  plan.LastName.ValueString(),
		GroupIDs:  groupIDs,
	}
	created, err := r.client.AddBetaTester(ctx, &input)
	if err != nil {
		resp.Diagnostics.AddError("Failed to add TestFlight beta tester", err.Error())
		return
	}

	state, diags := betaTesterModelFromAPI(ctx, plan.AppID.ValueString(), plan.GlobalDelete, created, groupIDs)
	resp.Diagnostics.Append(diags...)
	if resp.Diagnostics.HasError() {
		return
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
}

func (r *betaTesterResource) Read(ctx context.Context, req resource.ReadRequest, resp *resource.ReadResponse) {
	var state betaTesterResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	tester, err := r.client.GetBetaTester(ctx, state.ID.ValueString())
	if errors.Is(err, ascrunner.ErrNotFound) {
		resp.State.RemoveResource(ctx)
		return
	}
	if err != nil {
		resp.Diagnostics.AddError("Failed to read TestFlight beta tester", err.Error())
		return
	}

	groupIDs, err := r.client.ListBetaTesterGroups(ctx, state.AppID.ValueString(), state.ID.ValueString())
	if errors.Is(err, ascrunner.ErrNotFound) {
		resp.State.RemoveResource(ctx)
		return
	}
	if err != nil {
		resp.Diagnostics.AddError("Failed to read TestFlight beta tester groups", err.Error())
		return
	}

	next, diags := betaTesterModelFromAPI(ctx, state.AppID.ValueString(), state.GlobalDelete, tester, groupIDs)
	resp.Diagnostics.Append(diags...)
	if resp.Diagnostics.HasError() {
		return
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *betaTesterResource) Update(ctx context.Context, req resource.UpdateRequest, resp *resource.UpdateResponse) {
	var plan, state betaTesterResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	testerID := state.ID.ValueString()
	if !r.syncBetaTesterGroups(ctx, state.AppID.ValueString(), testerID, state.GroupIDs, plan.GroupIDs, &resp.Diagnostics) {
		return
	}

	tester, err := r.client.GetBetaTester(ctx, testerID)
	if err != nil {
		resp.Diagnostics.AddError("Failed to read updated TestFlight beta tester", err.Error())
		return
	}
	groupIDs, err := r.client.ListBetaTesterGroups(ctx, plan.AppID.ValueString(), testerID)
	if err != nil {
		resp.Diagnostics.AddError("Failed to read updated TestFlight beta tester groups", err.Error())
		return
	}

	next, diags := betaTesterModelFromAPI(ctx, plan.AppID.ValueString(), plan.GlobalDelete, tester, groupIDs)
	resp.Diagnostics.Append(diags...)
	if resp.Diagnostics.HasError() {
		return
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *betaTesterResource) validateAppGroups(ctx context.Context, appID string, groups []string, diags *diag.Diagnostics) bool {
	scoped, err := r.client.BetaGroupsForApp(ctx, appID, groups)
	if err != nil {
		diags.AddError("Failed to list TestFlight groups for the app", err.Error())
		return false
	}
	if len(scoped) != len(groups) {
		diags.AddAttributeError(path.Root("group_ids"), "Invalid TestFlight group membership", "Every group being changed must belong to app_id. Refresh state and check group_ids.")
		return false
	}
	return true
}

func (r *betaTesterResource) syncBetaTesterGroups(
	ctx context.Context,
	appID, testerID string,
	oldSet, newSet types.Set,
	diags *diag.Diagnostics,
) bool {
	oldGroups, ok := providerutil.ExtractStringSet(ctx, oldSet, diags)
	if !ok {
		return false
	}
	newGroups, ok := providerutil.ExtractStringSet(ctx, newSet, diags)
	if !ok {
		return false
	}

	added, removed := diffStringSets(oldGroups, newGroups)
	if !r.validateAppGroups(ctx, appID, slices.Concat(added, removed), diags) {
		return false
	}
	if len(added) > 0 {
		if err := r.client.AddBetaTesterGroups(ctx, testerID, added); err != nil {
			diags.AddError("Failed to add TestFlight beta tester to groups", err.Error())
			return false
		}
	}
	if len(removed) > 0 {
		if err := r.client.RemoveBetaTesterGroups(ctx, testerID, removed); err != nil {
			diags.AddError("Failed to remove TestFlight beta tester from groups", err.Error())
			return false
		}
	}
	return true
}

func (r *betaTesterResource) Delete(ctx context.Context, req resource.DeleteRequest, resp *resource.DeleteResponse) {
	var state betaTesterResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	if state.GlobalDelete.ValueBool() {
		err := r.client.RemoveBetaTester(ctx, state.AppID.ValueString(), state.Email.ValueString())
		if err != nil && !errors.Is(err, ascrunner.ErrNotFound) {
			resp.Diagnostics.AddError("Failed to remove TestFlight beta tester globally", err.Error())
		}
		return
	}

	groupIDs, ok := providerutil.ExtractStringSet(ctx, state.GroupIDs, &resp.Diagnostics)
	if !ok {
		return
	}
	groupIDs, err := r.client.BetaGroupsForApp(ctx, state.AppID.ValueString(), groupIDs)
	if err != nil {
		if !errors.Is(err, ascrunner.ErrNotFound) {
			resp.Diagnostics.AddError("Failed to list TestFlight groups for the app", err.Error())
		}
		return
	}
	err = r.client.RemoveBetaTesterGroups(ctx, state.ID.ValueString(), groupIDs)
	if err != nil && !errors.Is(err, ascrunner.ErrNotFound) {
		resp.Diagnostics.AddError("Failed to detach TestFlight beta tester from groups", err.Error())
	}
}

func (r *betaTesterResource) ImportState(ctx context.Context, req resource.ImportStateRequest, resp *resource.ImportStateResponse) {
	appID, testerID, ok := strings.Cut(req.ID, "/")
	if !ok || appID == "" || testerID == "" {
		resp.Diagnostics.AddError(
			"Invalid TestFlight beta tester import ID",
			"Expected import ID format: <app_id>/<tester_id>.",
		)
		return
	}

	resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root("app_id"), appID)...)
	resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root("id"), testerID)...)
	resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root("global_delete"), false)...)
}

func diffStringSets(oldItems, newItems []string) (added, removed []string) {
	oldSet := make(map[string]struct{}, len(oldItems))
	for _, v := range oldItems {
		oldSet[v] = struct{}{}
	}
	newSet := make(map[string]struct{}, len(newItems))
	for _, v := range newItems {
		newSet[v] = struct{}{}
		if _, exists := oldSet[v]; !exists {
			added = append(added, v)
		}
	}
	for _, v := range oldItems {
		if _, exists := newSet[v]; !exists {
			removed = append(removed, v)
		}
	}
	slices.Sort(added)
	slices.Sort(removed)
	return added, removed
}

func betaTesterModelFromAPI(
	ctx context.Context,
	appID string,
	globalDelete types.Bool,
	tester *ascrunner.BetaTester,
	groupIDs []string,
) (betaTesterResourceModel, diag.Diagnostics) {
	sorted := slices.Clone(groupIDs)
	if sorted == nil {
		sorted = []string{}
	}
	slices.Sort(sorted)

	groupSet, diags := types.SetValueFrom(ctx, types.StringType, sorted)
	if diags.HasError() {
		return betaTesterResourceModel{}, diags
	}

	resolvedGlobalDelete := globalDelete
	if resolvedGlobalDelete.IsNull() || resolvedGlobalDelete.IsUnknown() {
		resolvedGlobalDelete = types.BoolValue(false)
	}

	return betaTesterResourceModel{
		ID:           types.StringValue(tester.ID),
		AppID:        types.StringValue(appID),
		Email:        types.StringValue(tester.Email),
		FirstName:    providerutil.StringValueOrNull(tester.FirstName),
		LastName:     providerutil.StringValueOrNull(tester.LastName),
		GroupIDs:     groupSet,
		GlobalDelete: resolvedGlobalDelete,
		InviteType:   providerutil.StringValueOrNull(tester.InviteType),
		State:        providerutil.StringValueOrNull(tester.State),
	}, diags
}
