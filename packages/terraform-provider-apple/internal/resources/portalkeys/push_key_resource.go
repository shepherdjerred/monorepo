// Package portalkeys implements Terraform resources for Apple Developer Portal
// authentication keys, Services IDs, Website Push IDs, App Store Connect web
// API keys, and sandbox testers.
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
	_ resource.Resource                = &pushKeyResource{}
	_ resource.ResourceWithConfigure   = &pushKeyResource{}
	_ resource.ResourceWithImportState = &pushKeyResource{}
)

type pushKeyResource struct {
	client *ascrunner.Client
}

type pushKeyResourceModel struct {
	ID            types.String `tfsdk:"id"`
	Name          types.String `tfsdk:"name"`
	PrivateKeyPEM types.String `tfsdk:"private_key_pem"`
	CanDownload   types.Bool   `tfsdk:"can_download"`
}

// NewPushKeyResource returns a resource managing an Apple Developer Portal APNs authentication key.
func NewPushKeyResource() resource.Resource {
	return &pushKeyResource{}
}

func (r *pushKeyResource) Metadata(_ context.Context, req resource.MetadataRequest, resp *resource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_push_key"
}

func (r *pushKeyResource) Schema(_ context.Context, _ resource.SchemaRequest, resp *resource.SchemaResponse) {
	resp.Schema = schema.Schema{
		Description: "Manages an Apple Developer Portal APNs (.p8) authentication key via web_session authentication.",
		Attributes: map[string]schema.Attribute{
			"id": schema.StringAttribute{
				Description: "Apple Developer Portal authentication key ID.",
				Computed:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.UseStateForUnknown(),
				},
			},
			"name": schema.StringAttribute{
				Description: "Human-readable display name for the APNs key.",
				Required:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.RequiresReplace(),
				},
			},
			"private_key_pem": schema.StringAttribute{
				Description: "One-time PEM-encoded .p8 private key captured on creation. Apple does not allow re-downloading after creation.",
				Computed:    true,
				Sensitive:   true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.UseStateForUnknown(),
				},
			},
			"can_download": schema.BoolAttribute{
				Description: "Whether Apple reports the key as still available for one-time download.",
				Computed:    true,
			},
		},
	}
}

func (r *pushKeyResource) Configure(_ context.Context, req resource.ConfigureRequest, resp *resource.ConfigureResponse) {
	r.client = providerutil.ExtractClient(req.ProviderData, &resp.Diagnostics)
}

func (r *pushKeyResource) Create(ctx context.Context, req resource.CreateRequest, resp *resource.CreateResponse) {
	var plan pushKeyResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}

	created, err := r.client.CreatePushKey(ctx, plan.Name.ValueString())
	if err != nil {
		resp.Diagnostics.AddError("Failed to create APNs push key", err.Error())
		return
	}

	name := plan.Name
	if created.Name != "" {
		name = types.StringValue(created.Name)
	}
	state := pushKeyResourceModel{
		ID:            types.StringValue(created.ID),
		Name:          name,
		PrivateKeyPEM: providerutil.StringValueOrNull(created.PrivateKeyPEM),
		CanDownload:   types.BoolValue(created.CanDownload),
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
}

func (r *pushKeyResource) Read(ctx context.Context, req resource.ReadRequest, resp *resource.ReadResponse) {
	var state pushKeyResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	key, err := r.client.GetPortalAuthKey(ctx, state.ID.ValueString())
	if errors.Is(err, ascrunner.ErrNotFound) {
		resp.State.RemoveResource(ctx)
		return
	}
	if err != nil {
		resp.Diagnostics.AddError("Failed to read APNs push key", err.Error())
		return
	}

	name := state.Name
	if key.Name != "" {
		name = types.StringValue(key.Name)
	}
	next := pushKeyResourceModel{
		ID:            types.StringValue(key.ID),
		Name:          name,
		PrivateKeyPEM: state.PrivateKeyPEM,
		CanDownload:   types.BoolValue(key.CanDownload),
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *pushKeyResource) Update(_ context.Context, _ resource.UpdateRequest, resp *resource.UpdateResponse) {
	resp.Diagnostics.AddError(
		"APNs push key does not support in-place updates",
		"Apple Developer Portal APNs keys are immutable and require replacement when modified.",
	)
}

func (r *pushKeyResource) Delete(ctx context.Context, req resource.DeleteRequest, resp *resource.DeleteResponse) {
	var state pushKeyResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	err := r.client.RevokePushKey(ctx, state.ID.ValueString())
	if err != nil && !errors.Is(err, ascrunner.ErrNotFound) {
		resp.Diagnostics.AddError("Failed to revoke APNs push key", err.Error())
	}
}

func (r *pushKeyResource) ImportState(ctx context.Context, req resource.ImportStateRequest, resp *resource.ImportStateResponse) {
	resource.ImportStatePassthroughID(ctx, path.Root("id"), req, resp)
}
