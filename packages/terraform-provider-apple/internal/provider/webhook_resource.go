package provider

import (
	"context"
	"errors"
	"strings"

	"github.com/hashicorp/terraform-plugin-framework-validators/listvalidator"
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
)

var (
	_ resource.Resource                = &webhookResource{}
	_ resource.ResourceWithConfigure   = &webhookResource{}
	_ resource.ResourceWithImportState = &webhookResource{}
)

type webhookResource struct {
	client *ascrunner.Client
}

type webhookResourceModel struct {
	ID      types.String `tfsdk:"id"`
	AppID   types.String `tfsdk:"app_id"`
	Name    types.String `tfsdk:"name"`
	URL     types.String `tfsdk:"url"`
	Secret  types.String `tfsdk:"secret"`
	Events  types.List   `tfsdk:"events"`
	Enabled types.Bool   `tfsdk:"enabled"`
}

// NewWebhookResource returns a resource managing an official App Store Connect webhook.
func NewWebhookResource() resource.Resource {
	return &webhookResource{}
}

func (r *webhookResource) Metadata(_ context.Context, req resource.MetadataRequest, resp *resource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_webhook"
}

func (r *webhookResource) Schema(_ context.Context, _ resource.SchemaRequest, resp *resource.SchemaResponse) {
	resp.Schema = schema.Schema{
		Description: "Manages an official App Store Connect webhook subscription.",
		Attributes: map[string]schema.Attribute{
			"id": schema.StringAttribute{
				Description: "Opaque App Store Connect webhook identifier.",
				Computed:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.UseStateForUnknown(),
				},
			},
			"app_id": schema.StringAttribute{
				Description: "App Store Connect application identifier owning this webhook.",
				Required:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.RequiresReplace(),
				},
			},
			"name": schema.StringAttribute{
				Description: "Human-readable name for the webhook.",
				Required:    true,
			},
			"url": schema.StringAttribute{
				Description: "HTTPS endpoint URL receiving App Store Connect webhook deliveries.",
				Required:    true,
			},
			"secret": schema.StringAttribute{
				Description: "Write-only shared signing secret used by Apple to sign webhook payloads.",
				Required:    true,
				Sensitive:   true,
			},
			"events": schema.ListAttribute{
				Description: "List of App Store Connect event types subscribed by this webhook.",
				Required:    true,
				ElementType: types.StringType,
				Validators: []validator.List{
					listvalidator.SizeAtLeast(1),
				},
			},
			"enabled": schema.BoolAttribute{
				Description: "Whether webhook event delivery is active.",
				Optional:    true,
				Computed:    true,
				Default:     booldefault.StaticBool(true),
			},
		},
	}
}

func (r *webhookResource) Configure(_ context.Context, req resource.ConfigureRequest, resp *resource.ConfigureResponse) {
	r.client = extractClient(req.ProviderData, &resp.Diagnostics)
}

func (r *webhookResource) Create(ctx context.Context, req resource.CreateRequest, resp *resource.CreateResponse) {
	var plan webhookResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}

	var events []string
	resp.Diagnostics.Append(plan.Events.ElementsAs(ctx, &events, false)...)
	if resp.Diagnostics.HasError() {
		return
	}

	created, err := r.client.CreateWebhook(
		ctx,
		plan.AppID.ValueString(),
		plan.Name.ValueString(),
		plan.URL.ValueString(),
		plan.Secret.ValueString(),
		events,
		plan.Enabled.ValueBool(),
	)
	if err != nil {
		resp.Diagnostics.AddError("Failed to create App Store Connect webhook", err.Error())
		return
	}

	state, diags := webhookModelFromAPI(ctx, plan.AppID.ValueString(), plan.Secret, created)
	resp.Diagnostics.Append(diags...)
	if resp.Diagnostics.HasError() {
		return
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
}

func (r *webhookResource) Read(ctx context.Context, req resource.ReadRequest, resp *resource.ReadResponse) {
	var state webhookResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	hook, err := r.client.GetWebhook(ctx, state.ID.ValueString())
	if errors.Is(err, ascrunner.ErrNotFound) {
		resp.State.RemoveResource(ctx)
		return
	}
	if err != nil {
		resp.Diagnostics.AddError("Failed to read App Store Connect webhook", err.Error())
		return
	}

	next, diags := webhookModelFromAPI(ctx, state.AppID.ValueString(), state.Secret, hook)
	resp.Diagnostics.Append(diags...)
	if resp.Diagnostics.HasError() {
		return
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *webhookResource) Update(ctx context.Context, req resource.UpdateRequest, resp *resource.UpdateResponse) {
	var plan, state webhookResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	var events []string
	resp.Diagnostics.Append(plan.Events.ElementsAs(ctx, &events, false)...)
	if resp.Diagnostics.HasError() {
		return
	}

	updated, err := r.client.UpdateWebhook(
		ctx,
		state.ID.ValueString(),
		plan.Name.ValueString(),
		plan.URL.ValueString(),
		plan.Secret.ValueString(),
		events,
		plan.Enabled.ValueBool(),
	)
	if err != nil {
		resp.Diagnostics.AddError("Failed to update App Store Connect webhook", err.Error())
		return
	}

	next, diags := webhookModelFromAPI(ctx, plan.AppID.ValueString(), plan.Secret, updated)
	resp.Diagnostics.Append(diags...)
	if resp.Diagnostics.HasError() {
		return
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *webhookResource) Delete(ctx context.Context, req resource.DeleteRequest, resp *resource.DeleteResponse) {
	var state webhookResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	err := r.client.DeleteWebhook(ctx, state.ID.ValueString())
	if err != nil && !errors.Is(err, ascrunner.ErrNotFound) {
		resp.Diagnostics.AddError("Failed to delete App Store Connect webhook", err.Error())
	}
}

func (r *webhookResource) ImportState(ctx context.Context, req resource.ImportStateRequest, resp *resource.ImportStateResponse) {
	appID, webhookID, ok := strings.Cut(req.ID, "/")
	if !ok || appID == "" || webhookID == "" {
		resp.Diagnostics.AddError(
			"Invalid App Store Connect webhook import ID",
			"Expected import ID format: <app_id>/<webhook_id>.",
		)
		return
	}

	resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root("app_id"), appID)...)
	resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root("id"), webhookID)...)
}

func webhookModelFromAPI(
	ctx context.Context,
	appID string,
	secret types.String,
	w *ascrunner.Webhook,
) (webhookResourceModel, diag.Diagnostics) {
	eventTypes := w.EventTypes
	if eventTypes == nil {
		eventTypes = []string{}
	}
	eventsList, diags := types.ListValueFrom(ctx, types.StringType, eventTypes)
	if diags.HasError() {
		return webhookResourceModel{}, diags
	}
	return webhookResourceModel{
		ID:      types.StringValue(w.ID),
		AppID:   types.StringValue(appID),
		Name:    types.StringValue(w.Name),
		URL:     types.StringValue(w.URL),
		Secret:  secret,
		Events:  eventsList,
		Enabled: types.BoolValue(w.Enabled),
	}, diags
}
