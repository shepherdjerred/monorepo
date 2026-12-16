package provider

import (
	"context"
	"errors"
	"regexp"
	"strings"

	"github.com/hashicorp/terraform-plugin-framework-validators/stringvalidator"
	"github.com/hashicorp/terraform-plugin-framework/resource"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/planmodifier"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/stringplanmodifier"
	"github.com/hashicorp/terraform-plugin-framework/schema/validator"
	"github.com/hashicorp/terraform-plugin-framework/types"

	"github.com/shepherdjerred/monorepo/packages/terraform-provider-apple/internal/ascrunner"
)

var (
	_ resource.Resource                = &appGroupResource{}
	_ resource.ResourceWithConfigure   = &appGroupResource{}
	_ resource.ResourceWithImportState = &appGroupResource{}

	appGroupIdentifierRegexp = regexp.MustCompile(`^group\.[A-Za-z0-9.-]+$`)
)

type appGroupResource struct {
	client *ascrunner.Client
}

type appGroupResourceModel struct {
	ID         types.String `tfsdk:"id"`
	Identifier types.String `tfsdk:"identifier"`
	Name       types.String `tfsdk:"name"`
}

// NewAppGroupResource returns a resource managing an Apple Developer Portal App Group.
func NewAppGroupResource() resource.Resource {
	return &appGroupResource{}
}

func (r *appGroupResource) Metadata(_ context.Context, req resource.MetadataRequest, resp *resource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_app_group"
}

func (r *appGroupResource) Schema(_ context.Context, _ resource.SchemaRequest, resp *resource.SchemaResponse) {
	resp.Schema = schema.Schema{
		Description: "Manages an Apple Developer Portal App Group via web_session authentication.",
		Attributes: map[string]schema.Attribute{
			"id": schema.StringAttribute{
				Description: "Opaque Apple Developer Portal App Group resource identifier.",
				Computed:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.UseStateForUnknown(),
				},
			},
			"identifier": schema.StringAttribute{
				Description: "App Group identifier starting with 'group.' (for example, group.com.example.shared).",
				Required:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.RequiresReplace(),
				},
				Validators: []validator.String{
					stringvalidator.RegexMatches(
						appGroupIdentifierRegexp,
						"must start with 'group.' and contain only ASCII letters, digits, dots, and hyphens",
					),
				},
			},
			"name": schema.StringAttribute{
				Description: "Human-readable description for the App Group.",
				Required:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.RequiresReplace(),
				},
			},
		},
	}
}

func (r *appGroupResource) Configure(_ context.Context, req resource.ConfigureRequest, resp *resource.ConfigureResponse) {
	r.client = extractClient(req.ProviderData, &resp.Diagnostics)
}

func (r *appGroupResource) Create(ctx context.Context, req resource.CreateRequest, resp *resource.CreateResponse) {
	var plan appGroupResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}

	created, err := r.client.CreateAppGroup(ctx, plan.Identifier.ValueString(), plan.Name.ValueString())
	if err != nil {
		resp.Diagnostics.AddError("Failed to create App Group", err.Error())
		return
	}

	if created.Identifier == "" {
		created.Identifier = plan.Identifier.ValueString()
	}
	if created.Name == "" {
		created.Name = plan.Name.ValueString()
	}

	state := appGroupModelFromAPI(created)
	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
}

func (r *appGroupResource) Read(ctx context.Context, req resource.ReadRequest, resp *resource.ReadResponse) {
	var state appGroupResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	group, err := r.client.FindAppGroupByIdentifier(ctx, state.Identifier.ValueString())
	if errors.Is(err, ascrunner.ErrNotFound) {
		resp.State.RemoveResource(ctx)
		return
	}
	if err != nil {
		resp.Diagnostics.AddError("Failed to read App Group", err.Error())
		return
	}

	next := appGroupModelFromAPI(group)
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *appGroupResource) Update(_ context.Context, _ resource.UpdateRequest, resp *resource.UpdateResponse) {
	resp.Diagnostics.AddError(
		"App Group does not support in-place updates",
		"Apple Developer Portal App Group identifier and name are immutable and require replacement.",
	)
}

func (r *appGroupResource) Delete(ctx context.Context, req resource.DeleteRequest, resp *resource.DeleteResponse) {
	var state appGroupResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	err := r.client.DeleteAppGroup(ctx, state.ID.ValueString())
	if err != nil && !errors.Is(err, ascrunner.ErrNotFound) {
		resp.Diagnostics.AddError("Failed to delete App Group", err.Error())
	}
}

func (r *appGroupResource) ImportState(ctx context.Context, req resource.ImportStateRequest, resp *resource.ImportStateResponse) {
	identifier := strings.TrimSpace(req.ID)
	if identifier == "" {
		resp.Diagnostics.AddError(
			"Invalid App Group import identifier",
			"Expected import ID format: <group_identifier> (for example, group.com.example.shared).",
		)
		return
	}

	group, err := r.client.FindAppGroupByIdentifier(ctx, identifier)
	if err != nil {
		resp.Diagnostics.AddError("Failed to import App Group", err.Error())
		return
	}

	state := appGroupModelFromAPI(group)
	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
}

func appGroupModelFromAPI(g *ascrunner.AppGroup) appGroupResourceModel {
	return appGroupResourceModel{
		ID:         types.StringValue(g.ID),
		Identifier: types.StringValue(g.Identifier),
		Name:       types.StringValue(g.Name),
	}
}
