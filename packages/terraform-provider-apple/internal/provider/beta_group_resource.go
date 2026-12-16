package provider

import (
	"context"
	"errors"
	"strings"

	"github.com/hashicorp/terraform-plugin-framework/path"
	"github.com/hashicorp/terraform-plugin-framework/resource"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/booldefault"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/boolplanmodifier"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/int64default"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/planmodifier"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/stringplanmodifier"
	"github.com/hashicorp/terraform-plugin-framework/types"

	"github.com/shepherdjerred/monorepo/packages/terraform-provider-apple/internal/ascrunner"
)

var (
	_ resource.Resource                = &betaGroupResource{}
	_ resource.ResourceWithConfigure   = &betaGroupResource{}
	_ resource.ResourceWithImportState = &betaGroupResource{}
)

type betaGroupResource struct {
	client *ascrunner.Client
}

type betaGroupResourceModel struct {
	ID                     types.String `tfsdk:"id"`
	AppID                  types.String `tfsdk:"app_id"`
	Name                   types.String `tfsdk:"name"`
	IsInternalGroup        types.Bool   `tfsdk:"is_internal_group"`
	HasAccessToAllBuilds   types.Bool   `tfsdk:"has_access_to_all_builds"`
	PublicLinkEnabled      types.Bool   `tfsdk:"public_link_enabled"`
	PublicLinkLimitEnabled types.Bool   `tfsdk:"public_link_limit_enabled"`
	PublicLinkLimit        types.Int64  `tfsdk:"public_link_limit"`
	FeedbackEnabled        types.Bool   `tfsdk:"feedback_enabled"`
	PublicLink             types.String `tfsdk:"public_link"`
}

// NewBetaGroupResource returns a resource managing a TestFlight beta group.
func NewBetaGroupResource() resource.Resource {
	return &betaGroupResource{}
}

func (r *betaGroupResource) Metadata(_ context.Context, req resource.MetadataRequest, resp *resource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_beta_group"
}

func (r *betaGroupResource) Schema(_ context.Context, _ resource.SchemaRequest, resp *resource.SchemaResponse) {
	resp.Schema = schema.Schema{
		Description: "Manages a TestFlight beta group via the official App Store Connect REST API.",
		Attributes: map[string]schema.Attribute{
			"id": schema.StringAttribute{
				Description: "Opaque TestFlight beta group identifier.",
				Computed:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.UseStateForUnknown(),
				},
			},
			"app_id": schema.StringAttribute{
				Description: "App Store Connect application identifier owning this beta group.",
				Required:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.RequiresReplace(),
				},
			},
			"name": schema.StringAttribute{
				Description: "Display name of the TestFlight beta group.",
				Required:    true,
			},
			"is_internal_group": schema.BoolAttribute{
				Description: "Whether this group is restricted to internal App Store Connect users.",
				Optional:    true,
				Computed:    true,
				Default:     booldefault.StaticBool(false),
				PlanModifiers: []planmodifier.Bool{
					boolplanmodifier.RequiresReplace(),
				},
			},
			"has_access_to_all_builds": schema.BoolAttribute{
				Description: "Whether internal testers automatically receive all uploaded builds.",
				Optional:    true,
				Computed:    true,
				Default:     booldefault.StaticBool(false),
				PlanModifiers: []planmodifier.Bool{
					boolplanmodifier.RequiresReplace(),
				},
			},
			"public_link_enabled": schema.BoolAttribute{
				Description: "Whether a public TestFlight invite link is enabled for external testers.",
				Optional:    true,
				Computed:    true,
				Default:     booldefault.StaticBool(false),
			},
			"public_link_limit_enabled": schema.BoolAttribute{
				Description: "Whether enrollment via the public link enforces a maximum tester count.",
				Optional:    true,
				Computed:    true,
				Default:     booldefault.StaticBool(false),
			},
			"public_link_limit": schema.Int64Attribute{
				Description: "Maximum number of testers allowed to join via the public link (0 if unset).",
				Optional:    true,
				Computed:    true,
				Default:     int64default.StaticInt64(0),
			},
			"feedback_enabled": schema.BoolAttribute{
				Description: "Whether testers in this group can submit TestFlight feedback.",
				Optional:    true,
				Computed:    true,
				Default:     booldefault.StaticBool(false),
			},
			"public_link": schema.StringAttribute{
				Description: "Generated public TestFlight enrollment URL when public links are enabled.",
				Computed:    true,
			},
		},
	}
}

func (r *betaGroupResource) Configure(_ context.Context, req resource.ConfigureRequest, resp *resource.ConfigureResponse) {
	r.client = extractClient(req.ProviderData, &resp.Diagnostics)
}

func (r *betaGroupResource) Create(ctx context.Context, req resource.CreateRequest, resp *resource.CreateResponse) {
	var plan betaGroupResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}

	created, err := r.client.CreateBetaGroup(ctx, betaGroupInputFromModel(plan))
	if err != nil {
		resp.Diagnostics.AddError("Failed to create TestFlight beta group", err.Error())
		return
	}

	state := betaGroupModelFromAPI(plan.AppID.ValueString(), created)
	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
}

func (r *betaGroupResource) Read(ctx context.Context, req resource.ReadRequest, resp *resource.ReadResponse) {
	var state betaGroupResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	group, err := r.client.GetBetaGroup(ctx, state.ID.ValueString())
	if errors.Is(err, ascrunner.ErrNotFound) {
		resp.State.RemoveResource(ctx)
		return
	}
	if err != nil {
		resp.Diagnostics.AddError("Failed to read TestFlight beta group", err.Error())
		return
	}

	next := betaGroupModelFromAPI(state.AppID.ValueString(), group)
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *betaGroupResource) Update(ctx context.Context, req resource.UpdateRequest, resp *resource.UpdateResponse) {
	var plan, state betaGroupResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	updated, err := r.client.UpdateBetaGroup(ctx, state.ID.ValueString(), betaGroupInputFromModel(plan))
	if err != nil {
		resp.Diagnostics.AddError("Failed to update TestFlight beta group", err.Error())
		return
	}

	next := betaGroupModelFromAPI(plan.AppID.ValueString(), updated)
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *betaGroupResource) Delete(ctx context.Context, req resource.DeleteRequest, resp *resource.DeleteResponse) {
	var state betaGroupResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	err := r.client.DeleteBetaGroup(ctx, state.ID.ValueString())
	if err != nil && !errors.Is(err, ascrunner.ErrNotFound) {
		resp.Diagnostics.AddError("Failed to delete TestFlight beta group", err.Error())
	}
}

func (r *betaGroupResource) ImportState(ctx context.Context, req resource.ImportStateRequest, resp *resource.ImportStateResponse) {
	appID, groupID, ok := strings.Cut(req.ID, "/")
	if !ok || appID == "" || groupID == "" {
		resp.Diagnostics.AddError(
			"Invalid TestFlight beta group import ID",
			"Expected import ID format: <app_id>/<group_id>.",
		)
		return
	}

	resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root("app_id"), appID)...)
	resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root("id"), groupID)...)
}

func betaGroupInputFromModel(m betaGroupResourceModel) ascrunner.BetaGroupInput {
	return ascrunner.BetaGroupInput{
		AppID:                  m.AppID.ValueString(),
		Name:                   m.Name.ValueString(),
		IsInternalGroup:        m.IsInternalGroup.ValueBool(),
		HasAccessToAllBuilds:   m.HasAccessToAllBuilds.ValueBool(),
		PublicLinkEnabled:      m.PublicLinkEnabled.ValueBool(),
		PublicLinkLimitEnabled: m.PublicLinkLimitEnabled.ValueBool(),
		PublicLinkLimit:        m.PublicLinkLimit.ValueInt64(),
		FeedbackEnabled:        m.FeedbackEnabled.ValueBool(),
	}
}

func betaGroupModelFromAPI(appID string, g *ascrunner.BetaGroup) betaGroupResourceModel {
	return betaGroupResourceModel{
		ID:                     types.StringValue(g.ID),
		AppID:                  types.StringValue(appID),
		Name:                   types.StringValue(g.Name),
		IsInternalGroup:        types.BoolValue(g.IsInternalGroup),
		HasAccessToAllBuilds:   types.BoolValue(g.HasAccessToAllBuilds),
		PublicLinkEnabled:      types.BoolValue(g.PublicLinkEnabled),
		PublicLinkLimitEnabled: types.BoolValue(g.PublicLinkLimitEnabled),
		PublicLinkLimit:        types.Int64Value(g.PublicLinkLimit),
		FeedbackEnabled:        types.BoolValue(g.FeedbackEnabled),
		PublicLink:             stringValueOrNull(g.PublicLink),
	}
}
