package portalkeys

import (
	"context"
	"errors"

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
	_ resource.Resource                = &websitePushIDResource{}
	_ resource.ResourceWithConfigure   = &websitePushIDResource{}
	_ resource.ResourceWithImportState = &websitePushIDResource{}
)

type websitePushIDResource struct {
	client *ascrunner.Client
}

type websitePushIDResourceModel struct {
	ID         types.String `tfsdk:"id"`
	Identifier types.String `tfsdk:"identifier"`
	Name       types.String `tfsdk:"name"`
}

// NewWebsitePushIDResource returns a resource managing an Apple Developer Portal Website Push ID.
func NewWebsitePushIDResource() resource.Resource {
	return &websitePushIDResource{}
}

func (r *websitePushIDResource) Metadata(_ context.Context, req resource.MetadataRequest, resp *resource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_website_push_id"
}

func (r *websitePushIDResource) Schema(_ context.Context, _ resource.SchemaRequest, resp *resource.SchemaResponse) {
	resp.Schema = schema.Schema{
		Description: "Manages an Apple Developer Portal Website Push ID via web_session authentication.",
		Attributes: map[string]schema.Attribute{
			"id": schema.StringAttribute{
				Description: "Opaque Apple Developer Portal Website Push ID resource identifier.",
				Computed:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.UseStateForUnknown(),
				},
			},
			"identifier": schema.StringAttribute{
				Description: "Website Push ID identifier (for example, web.com.example).",
				Required:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.RequiresReplace(),
				},
			},
			"name": schema.StringAttribute{
				Description: "Human-readable name for the Website Push ID.",
				Required:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.RequiresReplace(),
				},
			},
		},
	}
}

func (r *websitePushIDResource) Configure(_ context.Context, req resource.ConfigureRequest, resp *resource.ConfigureResponse) {
	r.client = providerutil.ExtractClient(req.ProviderData, &resp.Diagnostics)
}

func (r *websitePushIDResource) Create(ctx context.Context, req resource.CreateRequest, resp *resource.CreateResponse) {
	var plan websitePushIDResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}

	created, err := r.client.CreateWebsitePushID(ctx, plan.Identifier.ValueString(), plan.Name.ValueString())
	if err != nil {
		resp.Diagnostics.AddError("Failed to create Website Push ID", err.Error())
		return
	}

	identifier := plan.Identifier
	if created.Identifier != "" {
		identifier = types.StringValue(created.Identifier)
	}
	name := plan.Name
	if created.Name != "" {
		name = types.StringValue(created.Name)
	}
	state := websitePushIDResourceModel{
		ID:         types.StringValue(created.ID),
		Identifier: identifier,
		Name:       name,
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
}

func (r *websitePushIDResource) Read(ctx context.Context, req resource.ReadRequest, resp *resource.ReadResponse) {
	var state websitePushIDResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	item, err := r.client.GetWebsitePushID(ctx, state.ID.ValueString())
	if errors.Is(err, ascrunner.ErrNotFound) {
		resp.State.RemoveResource(ctx)
		return
	}
	if err != nil {
		resp.Diagnostics.AddError("Failed to read Website Push ID", err.Error())
		return
	}

	identifier := state.Identifier
	if item.Identifier != "" {
		identifier = types.StringValue(item.Identifier)
	}
	name := state.Name
	if item.Name != "" {
		name = types.StringValue(item.Name)
	}
	next := websitePushIDResourceModel{
		ID:         types.StringValue(item.ID),
		Identifier: identifier,
		Name:       name,
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *websitePushIDResource) Update(_ context.Context, _ resource.UpdateRequest, resp *resource.UpdateResponse) {
	resp.Diagnostics.AddError(
		"Website Push ID does not support in-place updates",
		"Apple Developer Portal Website Push IDs are immutable and require replacement when modified.",
	)
}

func (r *websitePushIDResource) Delete(ctx context.Context, req resource.DeleteRequest, resp *resource.DeleteResponse) {
	var state websitePushIDResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	err := r.client.DeleteWebsitePushID(ctx, state.ID.ValueString())
	if err != nil && !errors.Is(err, ascrunner.ErrNotFound) {
		resp.Diagnostics.AddError("Failed to delete Website Push ID", err.Error())
	}
}

func (r *websitePushIDResource) ImportState(ctx context.Context, req resource.ImportStateRequest, resp *resource.ImportStateResponse) {
	resource.ImportStatePassthroughID(ctx, path.Root("id"), req, resp)
}
