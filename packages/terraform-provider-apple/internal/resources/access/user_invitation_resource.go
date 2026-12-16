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
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/boolplanmodifier"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/planmodifier"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/setplanmodifier"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/stringplanmodifier"
	"github.com/hashicorp/terraform-plugin-framework/schema/validator"
	"github.com/hashicorp/terraform-plugin-framework/types"

	"github.com/shepherdjerred/monorepo/packages/terraform-provider-apple/internal/ascrunner"
	"github.com/shepherdjerred/monorepo/packages/terraform-provider-apple/internal/providerutil"
)

var (
	_ resource.Resource                = &userInvitationResource{}
	_ resource.ResourceWithConfigure   = &userInvitationResource{}
	_ resource.ResourceWithImportState = &userInvitationResource{}
)

type userInvitationResource struct {
	client *ascrunner.Client
}

type userInvitationResourceModel struct {
	ID                  types.String `tfsdk:"id"`
	Email               types.String `tfsdk:"email"`
	FirstName           types.String `tfsdk:"first_name"`
	LastName            types.String `tfsdk:"last_name"`
	Roles               types.Set    `tfsdk:"roles"`
	AllAppsVisible      types.Bool   `tfsdk:"all_apps_visible"`
	ProvisioningAllowed types.Bool   `tfsdk:"provisioning_allowed"`
	VisibleAppIDs       types.Set    `tfsdk:"visible_app_ids"`
	ExpirationDate      types.String `tfsdk:"expiration_date"`
}

// NewUserInvitationResource returns a resource managing a pending App Store Connect team invitation.
func NewUserInvitationResource() resource.Resource {
	return &userInvitationResource{}
}

func (r *userInvitationResource) Metadata(_ context.Context, req resource.MetadataRequest, resp *resource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_user_invitation"
}

func (r *userInvitationResource) Schema(_ context.Context, _ resource.SchemaRequest, resp *resource.SchemaResponse) {
	resp.Schema = schema.Schema{
		Description: "Manages a pending App Store Connect team invitation via the official REST API. Invitations are immutable in Apple's API.",
		Attributes: map[string]schema.Attribute{
			"id": schema.StringAttribute{
				Description: "Opaque App Store Connect user invitation identifier.",
				Computed:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.UseStateForUnknown(),
				},
			},
			"email": schema.StringAttribute{
				Description: "Email address of the person invited to join the App Store Connect team.",
				Required:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.RequiresReplace(),
				},
			},
			"first_name": schema.StringAttribute{
				Description: "First name of the invitee.",
				Required:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.RequiresReplace(),
				},
			},
			"last_name": schema.StringAttribute{
				Description: "Last name of the invitee.",
				Required:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.RequiresReplace(),
				},
			},
			"roles": schema.SetAttribute{
				Description: "Set of App Store Connect UserRole values granted upon accepting the invitation.",
				Required:    true,
				ElementType: types.StringType,
				Validators: []validator.Set{
					setvalidator.SizeAtLeast(1),
				},
				PlanModifiers: []planmodifier.Set{
					setplanmodifier.RequiresReplace(),
				},
			},
			"all_apps_visible": schema.BoolAttribute{
				Description: "Whether the invited user is granted access to all apps on the team.",
				Optional:    true,
				Computed:    true,
				PlanModifiers: []planmodifier.Bool{
					boolplanmodifier.UseStateForUnknown(),
					boolplanmodifier.RequiresReplaceIfConfigured(),
				},
			},
			"provisioning_allowed": schema.BoolAttribute{
				Description: "Whether the invited user is allowed to manage provisioning certificates and profiles.",
				Optional:    true,
				Computed:    true,
				PlanModifiers: []planmodifier.Bool{
					boolplanmodifier.UseStateForUnknown(),
					boolplanmodifier.RequiresReplaceIfConfigured(),
				},
			},
			"visible_app_ids": schema.SetAttribute{
				Description: "Set of App Store Connect application IDs visible to the invitee when all_apps_visible is false.",
				Optional:    true,
				ElementType: types.StringType,
				PlanModifiers: []planmodifier.Set{
					setplanmodifier.RequiresReplace(),
				},
			},
			"expiration_date": schema.StringAttribute{
				Description: "ISO-8601 timestamp when the pending invitation expires.",
				Computed:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.UseStateForUnknown(),
				},
			},
		},
	}
}

func (r *userInvitationResource) Configure(_ context.Context, req resource.ConfigureRequest, resp *resource.ConfigureResponse) {
	r.client = providerutil.ExtractClient(req.ProviderData, &resp.Diagnostics)
}

func (r *userInvitationResource) Create(ctx context.Context, req resource.CreateRequest, resp *resource.CreateResponse) {
	var plan userInvitationResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}

	input, ok := buildUserInvitationInput(ctx, &plan, &resp.Diagnostics)
	if !ok {
		return
	}

	created, err := r.client.CreateUserInvitation(ctx, &input)
	if err != nil {
		resp.Diagnostics.AddError("Failed to create App Store Connect user invitation", err.Error())
		return
	}

	state, diags := userInvitationModelFromAPI(ctx, plan.VisibleAppIDs, created)
	resp.Diagnostics.Append(diags...)
	if resp.Diagnostics.HasError() {
		return
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
}

func buildUserInvitationInput(
	ctx context.Context,
	plan *userInvitationResourceModel,
	diags *diag.Diagnostics,
) (ascrunner.UserInvitationInput, bool) {
	roles, ok := providerutil.ExtractStringSet(ctx, plan.Roles, diags)
	if !ok {
		return ascrunner.UserInvitationInput{}, false
	}
	visibleAppIDs, ok := providerutil.ExtractStringSet(ctx, plan.VisibleAppIDs, diags)
	if !ok {
		return ascrunner.UserInvitationInput{}, false
	}

	input := ascrunner.UserInvitationInput{
		Email:               plan.Email.ValueString(),
		FirstName:           plan.FirstName.ValueString(),
		LastName:            plan.LastName.ValueString(),
		Roles:               roles,
		AllAppsVisible:      optionalBoolPointer(plan.AllAppsVisible),
		ProvisioningAllowed: optionalBoolPointer(plan.ProvisioningAllowed),
		VisibleAppIDs:       visibleAppIDs,
	}
	if input.AllAppsVisible != nil && *input.AllAppsVisible && len(visibleAppIDs) > 0 {
		diags.AddError(
			"Conflicting app visibility settings",
			"all_apps_visible = true cannot be combined with visible_app_ids; set either all_apps_visible = true or visible_app_ids.",
		)
		return ascrunner.UserInvitationInput{}, false
	}
	return input, true
}

func optionalBoolPointer(attr types.Bool) *bool {
	if attr.IsNull() || attr.IsUnknown() {
		return nil
	}
	v := attr.ValueBool()
	return &v
}

func (r *userInvitationResource) Read(ctx context.Context, req resource.ReadRequest, resp *resource.ReadResponse) {
	var state userInvitationResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	inv, err := r.client.GetUserInvitation(ctx, state.ID.ValueString())
	if errors.Is(err, ascrunner.ErrNotFound) {
		resp.State.RemoveResource(ctx)
		return
	}
	if err != nil {
		resp.Diagnostics.AddError("Failed to read App Store Connect user invitation", err.Error())
		return
	}

	next, diags := userInvitationModelFromAPI(ctx, state.VisibleAppIDs, inv)
	resp.Diagnostics.Append(diags...)
	if resp.Diagnostics.HasError() {
		return
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *userInvitationResource) Update(_ context.Context, _ resource.UpdateRequest, resp *resource.UpdateResponse) {
	resp.Diagnostics.AddError(
		"User invitations are immutable",
		"App Store Connect user invitations cannot be updated in place; recreate the invitation instead.",
	)
}

func (r *userInvitationResource) Delete(ctx context.Context, req resource.DeleteRequest, resp *resource.DeleteResponse) {
	var state userInvitationResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	err := r.client.RevokeUserInvitation(ctx, state.ID.ValueString())
	if err != nil && !errors.Is(err, ascrunner.ErrNotFound) {
		resp.Diagnostics.AddError("Failed to revoke App Store Connect user invitation", err.Error())
	}
}

func (r *userInvitationResource) ImportState(ctx context.Context, req resource.ImportStateRequest, resp *resource.ImportStateResponse) {
	id := strings.TrimSpace(req.ID)
	if id == "" {
		resp.Diagnostics.AddError(
			"Invalid App Store Connect user invitation import ID",
			"Expected import ID format: <invitation_id>.",
		)
		return
	}

	resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root("id"), id)...)
}

func userInvitationModelFromAPI(
	ctx context.Context,
	priorVisibleApps types.Set,
	inv *ascrunner.UserInvitation,
) (userInvitationResourceModel, diag.Diagnostics) {
	var diags diag.Diagnostics

	roles := slices.Clone(inv.Roles)
	if roles == nil {
		roles = []string{}
	}
	slices.Sort(roles)
	rolesSet, rolesDiags := types.SetValueFrom(ctx, types.StringType, roles)
	diags.Append(rolesDiags...)

	visibleAppsSet, appsDiags := optionalStringSetFromAPI(ctx, inv.VisibleAppIDs, priorVisibleApps, !inv.AllAppsVisible)
	diags.Append(appsDiags...)

	if diags.HasError() {
		return userInvitationResourceModel{}, diags
	}

	return userInvitationResourceModel{
		ID:                  types.StringValue(inv.ID),
		Email:               types.StringValue(inv.Email),
		FirstName:           types.StringValue(inv.FirstName),
		LastName:            types.StringValue(inv.LastName),
		Roles:               rolesSet,
		AllAppsVisible:      types.BoolValue(inv.AllAppsVisible),
		ProvisioningAllowed: types.BoolValue(inv.ProvisioningAllowed),
		VisibleAppIDs:       visibleAppsSet,
		ExpirationDate:      providerutil.StringValueOrNull(inv.ExpirationDate),
	}, diags
}
