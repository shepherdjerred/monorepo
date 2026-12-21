package provider

import (
	"context"
	"errors"
	"strings"

	"github.com/hashicorp/terraform-plugin-framework/diag"
	"github.com/hashicorp/terraform-plugin-framework/path"
	"github.com/hashicorp/terraform-plugin-framework/resource"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/booldefault"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/planmodifier"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/stringplanmodifier"
	"github.com/hashicorp/terraform-plugin-framework/types"

	"github.com/shepherdjerred/monorepo/packages/terraform-provider-apple/internal/ascrunner"
	"github.com/shepherdjerred/monorepo/packages/terraform-provider-apple/internal/xcwebhook"
)

var (
	_ resource.Resource                = &xcodeCloudWebhookResource{}
	_ resource.ResourceWithConfigure   = &xcodeCloudWebhookResource{}
	_ resource.ResourceWithImportState = &xcodeCloudWebhookResource{}
)

type xcodeCloudWebhookResource struct {
	client *ascrunner.Client
}

type xcodeCloudWebhookResourceModel struct {
	ID        types.String `tfsdk:"id"`
	ProductID types.String `tfsdk:"product_id"`
	Name      types.String `tfsdk:"name"`
	URL       types.String `tfsdk:"url"`
	Enabled   types.Bool   `tfsdk:"enabled"`
}

// NewXcodeCloudWebhookResource returns a resource managing a private /ci/api Xcode Cloud build webhook.
func NewXcodeCloudWebhookResource() resource.Resource {
	return &xcodeCloudWebhookResource{}
}

func (r *xcodeCloudWebhookResource) Metadata(_ context.Context, req resource.MetadataRequest, resp *resource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_xcode_cloud_webhook"
}

func (r *xcodeCloudWebhookResource) Schema(_ context.Context, _ resource.SchemaRequest, resp *resource.SchemaResponse) {
	resp.Schema = schema.Schema{
		Description: "Manages an Xcode Cloud build webhook via Apple's private /ci/api endpoints using cached asc web-session cookies.",
		Attributes: map[string]schema.Attribute{
			"id": schema.StringAttribute{
				Description: "Opaque Xcode Cloud webhook identifier.",
				Computed:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.UseStateForUnknown(),
				},
			},
			"product_id": schema.StringAttribute{
				Description: "Xcode Cloud product identifier owning this webhook.",
				Required:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.RequiresReplace(),
				},
			},
			"name": schema.StringAttribute{
				Description: "Human-readable name for the Xcode Cloud webhook.",
				Required:    true,
			},
			"url": schema.StringAttribute{
				Description: "Webhook delivery URL (marked sensitive because it contains an unguessable webhook token path).",
				Required:    true,
				Sensitive:   true,
			},
			"enabled": schema.BoolAttribute{
				Description: "Whether Xcode Cloud build webhook delivery is enabled.",
				Optional:    true,
				Computed:    true,
				Default:     booldefault.StaticBool(true),
			},
		},
	}
}

func (r *xcodeCloudWebhookResource) Configure(_ context.Context, req resource.ConfigureRequest, resp *resource.ConfigureResponse) {
	r.client = extractClient(req.ProviderData, &resp.Diagnostics)
}

func (r *xcodeCloudWebhookResource) webhookClient(ctx context.Context, diags *diag.Diagnostics) *xcwebhook.Client {
	if err := r.client.RequireAuthMode(ascrunner.AuthModeWebSession); err != nil {
		diags.AddError("Unsupported provider authentication mode", err.Error())
		return nil
	}
	providerID, err := r.client.WebPublicProviderID(ctx)
	if err != nil {
		diags.AddError("Failed to resolve Xcode Cloud provider", err.Error())
		return nil
	}
	return xcwebhook.New(r.client.XcodeCloudAPIBaseURL(), providerID, r.client)
}

func (r *xcodeCloudWebhookResource) Create(ctx context.Context, req resource.CreateRequest, resp *resource.CreateResponse) {
	var plan xcodeCloudWebhookResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}

	client := r.webhookClient(ctx, &resp.Diagnostics)
	if client == nil {
		return
	}

	created, err := client.Create(ctx, plan.ProductID.ValueString(), &xcwebhook.Webhook{
		Name:    plan.Name.ValueString(),
		URL:     plan.URL.ValueString(),
		Enabled: plan.Enabled.ValueBool(),
	})
	if err != nil {
		resp.Diagnostics.AddError("Failed to create Xcode Cloud webhook", err.Error())
		return
	}

	state := xcWebhookModelFromAPI(plan.ProductID.ValueString(), plan.URL, created)
	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
}

func (r *xcodeCloudWebhookResource) Read(ctx context.Context, req resource.ReadRequest, resp *resource.ReadResponse) {
	var state xcodeCloudWebhookResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	client := r.webhookClient(ctx, &resp.Diagnostics)
	if client == nil {
		return
	}

	hook, err := client.Get(ctx, state.ProductID.ValueString(), state.ID.ValueString())
	if errors.Is(err, xcwebhook.ErrNotFound) {
		resp.State.RemoveResource(ctx)
		return
	}
	if err != nil {
		resp.Diagnostics.AddError("Failed to read Xcode Cloud webhook", err.Error())
		return
	}

	next := xcWebhookModelFromAPI(state.ProductID.ValueString(), state.URL, hook)
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *xcodeCloudWebhookResource) Update(ctx context.Context, req resource.UpdateRequest, resp *resource.UpdateResponse) {
	var plan, state xcodeCloudWebhookResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	client := r.webhookClient(ctx, &resp.Diagnostics)
	if client == nil {
		return
	}

	updated, err := client.Update(ctx, plan.ProductID.ValueString(), state.ID.ValueString(), &xcwebhook.Webhook{
		Name:    plan.Name.ValueString(),
		URL:     plan.URL.ValueString(),
		Enabled: plan.Enabled.ValueBool(),
	})
	if err != nil {
		resp.Diagnostics.AddError("Failed to update Xcode Cloud webhook", err.Error())
		return
	}

	next := xcWebhookModelFromAPI(plan.ProductID.ValueString(), plan.URL, updated)
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *xcodeCloudWebhookResource) Delete(ctx context.Context, req resource.DeleteRequest, resp *resource.DeleteResponse) {
	var state xcodeCloudWebhookResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	client := r.webhookClient(ctx, &resp.Diagnostics)
	if client == nil {
		return
	}

	err := client.Delete(ctx, state.ProductID.ValueString(), state.ID.ValueString())
	if err != nil && !errors.Is(err, xcwebhook.ErrNotFound) {
		resp.Diagnostics.AddError("Failed to delete Xcode Cloud webhook", err.Error())
	}
}

func (r *xcodeCloudWebhookResource) ImportState(ctx context.Context, req resource.ImportStateRequest, resp *resource.ImportStateResponse) {
	productID, webhookID, ok := strings.Cut(req.ID, "/")
	if !ok || productID == "" || webhookID == "" {
		resp.Diagnostics.AddError(
			"Invalid Xcode Cloud webhook import ID",
			"Expected import ID format: <product_id>/<webhook_id>.",
		)
		return
	}

	resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root("product_id"), productID)...)
	resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root("id"), webhookID)...)
}

func xcWebhookModelFromAPI(productID string, priorURL types.String, hook *xcwebhook.Webhook) xcodeCloudWebhookResourceModel {
	urlAttr := types.StringValue(hook.URL)
	if hook.URL == "" {
		urlAttr = priorURL
	}
	return xcodeCloudWebhookResourceModel{
		ID:        types.StringValue(hook.ID),
		ProductID: types.StringValue(productID),
		Name:      types.StringValue(hook.Name),
		URL:       urlAttr,
		Enabled:   types.BoolValue(hook.Enabled),
	}
}
