package access

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"

	"github.com/hashicorp/terraform-plugin-framework-validators/setvalidator"
	"github.com/hashicorp/terraform-plugin-framework/diag"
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
	_ resource.Resource                = &userResource{}
	_ resource.ResourceWithConfigure   = &userResource{}
	_ resource.ResourceWithImportState = &userResource{}
)

type userResource struct {
	client *ascrunner.Client
}

type userResourceModel struct {
	ID                  types.String `tfsdk:"id"`
	Username            types.String `tfsdk:"username"`
	Roles               types.Set    `tfsdk:"roles"`
	AllAppsVisible      types.Bool   `tfsdk:"all_apps_visible"`
	ProvisioningAllowed types.Bool   `tfsdk:"provisioning_allowed"`
	VisibleAppIDs       types.Set    `tfsdk:"visible_app_ids"`
	FirstName           types.String `tfsdk:"first_name"`
	LastName            types.String `tfsdk:"last_name"`
}

// NewUserResource returns a resource managing an accepted App Store Connect team member.
func NewUserResource() resource.Resource {
	return &userResource{}
}

func (r *userResource) Metadata(_ context.Context, req resource.MetadataRequest, resp *resource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_user"
}

func (r *userResource) Schema(_ context.Context, _ resource.SchemaRequest, resp *resource.SchemaResponse) {
	resp.Schema = schema.Schema{
		Description: "Manages roles and app access for an accepted App Store Connect team member via the official REST API.",
		Attributes: map[string]schema.Attribute{
			"id": schema.StringAttribute{
				Description: "App Store Connect user UUID.",
				Computed:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.UseStateForUnknown(),
				},
			},
			"username": schema.StringAttribute{
				Description: "Apple ID email address of the accepted App Store Connect team member.",
				Required:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.RequiresReplace(),
				},
			},
			"roles": schema.SetAttribute{
				Description: "Set of App Store Connect UserRole values assigned to this user (for example, ADMIN or DEVELOPER).",
				Required:    true,
				ElementType: types.StringType,
				Validators: []validator.Set{
					setvalidator.SizeAtLeast(1),
				},
			},
			"all_apps_visible": schema.BoolAttribute{
				Description: "Whether the user has access to all apps on the team.",
				Optional:    true,
				Computed:    true,
			},
			"provisioning_allowed": schema.BoolAttribute{
				Description: "Whether the user is allowed to manage provisioning certificates and profiles.",
				Optional:    true,
				Computed:    true,
			},
			"visible_app_ids": schema.SetAttribute{
				Description: "Set of App Store Connect application IDs visible to this user when access is scoped.",
				Optional:    true,
				ElementType: types.StringType,
			},
			"first_name": schema.StringAttribute{
				Description: "First name of the App Store Connect team member.",
				Computed:    true,
			},
			"last_name": schema.StringAttribute{
				Description: "Last name of the App Store Connect team member.",
				Computed:    true,
			},
		},
	}
}

func (r *userResource) Configure(_ context.Context, req resource.ConfigureRequest, resp *resource.ConfigureResponse) {
	r.client = providerutil.ExtractClient(req.ProviderData, &resp.Diagnostics)
}

func (r *userResource) Create(ctx context.Context, req resource.CreateRequest, resp *resource.CreateResponse) {
	var plan userResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}

	username := plan.Username.ValueString()
	found, err := r.client.FindUserByEmail(ctx, username)
	if errors.Is(err, ascrunner.ErrNotFound) {
		resp.Diagnostics.AddError(
			"App Store Connect user not found",
			fmt.Sprintf(
				"No accepted App Store Connect team member found for username %q. Create an apple_user_invitation resource first and wait for the user to accept the invitation before managing them with apple_user.",
				username,
			),
		)
		return
	}
	if err != nil {
		resp.Diagnostics.AddError("Failed to look up App Store Connect user", err.Error())
		return
	}

	next, ok := r.applyUserUpdate(ctx, found.ID, &plan, &resp.Diagnostics)
	if !ok {
		return
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *userResource) Read(ctx context.Context, req resource.ReadRequest, resp *resource.ReadResponse) {
	var state userResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	user, err := r.client.GetUser(ctx, state.ID.ValueString())
	if errors.Is(err, ascrunner.ErrNotFound) {
		resp.State.RemoveResource(ctx)
		return
	}
	if err != nil {
		resp.Diagnostics.AddError("Failed to read App Store Connect user", err.Error())
		return
	}

	next, diags := userModelFromAPI(ctx, state.VisibleAppIDs, user)
	resp.Diagnostics.Append(diags...)
	if resp.Diagnostics.HasError() {
		return
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *userResource) Update(ctx context.Context, req resource.UpdateRequest, resp *resource.UpdateResponse) {
	var plan, state userResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	next, ok := r.applyUserUpdate(ctx, state.ID.ValueString(), &plan, &resp.Diagnostics)
	if !ok {
		return
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *userResource) Delete(ctx context.Context, req resource.DeleteRequest, resp *resource.DeleteResponse) {
	var state userResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	err := r.client.DeleteUser(ctx, state.ID.ValueString())
	if err != nil && !errors.Is(err, ascrunner.ErrNotFound) {
		resp.Diagnostics.AddError("Failed to delete App Store Connect user", err.Error())
	}
}

func (r *userResource) ImportState(ctx context.Context, req resource.ImportStateRequest, resp *resource.ImportStateResponse) {
	id := strings.TrimSpace(req.ID)
	if id == "" {
		resp.Diagnostics.AddError(
			"Invalid App Store Connect user import ID",
			"Expected import ID format: <user_id>.",
		)
		return
	}

	resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root("id"), id)...)
}

func (r *userResource) applyUserUpdate(
	ctx context.Context,
	userID string,
	plan *userResourceModel,
	diags *diag.Diagnostics,
) (userResourceModel, bool) {
	roles, ok := providerutil.ExtractStringSet(ctx, plan.Roles, diags)
	if !ok {
		return userResourceModel{}, false
	}
	visibleAppIDs, ok := providerutil.ExtractStringSet(ctx, plan.VisibleAppIDs, diags)
	if !ok {
		return userResourceModel{}, false
	}

	input := ascrunner.UserUpdateInput{
		Roles:         roles,
		VisibleAppIDs: visibleAppIDs,
	}
	if !plan.ProvisioningAllowed.IsNull() && !plan.ProvisioningAllowed.IsUnknown() {
		v := plan.ProvisioningAllowed.ValueBool()
		input.ProvisioningAllowed = &v
	}

	if _, err := r.client.UpdateUser(ctx, userID, &input); err != nil {
		diags.AddError("Failed to update App Store Connect user", err.Error())
		return userResourceModel{}, false
	}

	current, err := r.client.GetUser(ctx, userID)
	if err != nil {
		diags.AddError("Failed to read back App Store Connect user", err.Error())
		return userResourceModel{}, false
	}

	next, convDiags := userModelFromAPI(ctx, plan.VisibleAppIDs, current)
	diags.Append(convDiags...)
	if diags.HasError() {
		return userResourceModel{}, false
	}
	return next, true
}

func userModelFromAPI(
	ctx context.Context,
	priorVisibleApps types.Set,
	u *ascrunner.User,
) (userResourceModel, diag.Diagnostics) {
	var diags diag.Diagnostics

	roles := slices.Clone(u.Roles)
	if roles == nil {
		roles = []string{}
	}
	slices.Sort(roles)
	rolesSet, rolesDiags := types.SetValueFrom(ctx, types.StringType, roles)
	diags.Append(rolesDiags...)

	visibleAppsSet, appsDiags := optionalStringSetFromAPI(ctx, u.VisibleAppIDs, priorVisibleApps, false)
	diags.Append(appsDiags...)

	if diags.HasError() {
		return userResourceModel{}, diags
	}

	return userResourceModel{
		ID:                  types.StringValue(u.ID),
		Username:            types.StringValue(u.Username),
		Roles:               rolesSet,
		AllAppsVisible:      types.BoolValue(u.AllAppsVisible),
		ProvisioningAllowed: types.BoolValue(u.ProvisioningAllowed),
		VisibleAppIDs:       visibleAppsSet,
		FirstName:           providerutil.StringValueOrNull(u.FirstName),
		LastName:            providerutil.StringValueOrNull(u.LastName),
	}, diags
}

func optionalStringSetFromAPI(
	ctx context.Context,
	values []string,
	prior types.Set,
	preservePriorWhenEmpty bool,
) (types.Set, diag.Diagnostics) {
	if len(values) > 0 {
		sorted := slices.Clone(values)
		slices.Sort(sorted)
		return types.SetValueFrom(ctx, types.StringType, sorted)
	}
	if preservePriorWhenEmpty && !prior.IsNull() && !prior.IsUnknown() {
		return prior, nil
	}
	if !prior.IsNull() && !prior.IsUnknown() && len(prior.Elements()) == 0 {
		return types.SetValueFrom(ctx, types.StringType, []string{})
	}
	return types.SetNull(types.StringType), nil
}
