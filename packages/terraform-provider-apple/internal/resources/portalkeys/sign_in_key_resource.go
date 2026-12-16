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
	_ resource.Resource                = &signInKeyResource{}
	_ resource.ResourceWithConfigure   = &signInKeyResource{}
	_ resource.ResourceWithImportState = &signInKeyResource{}
)

type signInKeyResource struct {
	client *ascrunner.Client
}

type signInKeyResourceModel struct {
	ID            types.String `tfsdk:"id"`
	Name          types.String `tfsdk:"name"`
	BundleID      types.String `tfsdk:"bundle_id"`
	PrivateKeyPEM types.String `tfsdk:"private_key_pem"`
	CanDownload   types.Bool   `tfsdk:"can_download"`
}

// NewSignInKeyResource returns a resource managing an Apple Developer Portal Sign in with Apple key.
func NewSignInKeyResource() resource.Resource {
	return &signInKeyResource{}
}

func (r *signInKeyResource) Metadata(_ context.Context, req resource.MetadataRequest, resp *resource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_sign_in_key"
}

func (r *signInKeyResource) Schema(_ context.Context, _ resource.SchemaRequest, resp *resource.SchemaResponse) {
	resp.Schema = schema.Schema{
		Description: "Manages an Apple Developer Portal Sign in with Apple (.p8) key via web_session authentication.",
		Attributes: map[string]schema.Attribute{
			"id": schema.StringAttribute{
				Description: "Apple Developer Portal authentication key ID.",
				Computed:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.UseStateForUnknown(),
				},
			},
			"name": schema.StringAttribute{
				Description: "Human-readable display name for the Sign in with Apple key.",
				Required:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.RequiresReplace(),
				},
			},
			"bundle_id": schema.StringAttribute{
				Description: "Opaque primary Sign in with Apple Bundle ID resource identifier.",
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

func (r *signInKeyResource) Configure(_ context.Context, req resource.ConfigureRequest, resp *resource.ConfigureResponse) {
	r.client = providerutil.ExtractClient(req.ProviderData, &resp.Diagnostics)
}

func (r *signInKeyResource) Create(ctx context.Context, req resource.CreateRequest, resp *resource.CreateResponse) {
	var plan signInKeyResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}

	created, err := r.client.CreateSignInKey(ctx, plan.Name.ValueString(), plan.BundleID.ValueString())
	if err != nil {
		resp.Diagnostics.AddError("Failed to create Sign in with Apple key", err.Error())
		return
	}

	name := plan.Name
	if created.Name != "" {
		name = types.StringValue(created.Name)
	}
	bundleID := plan.BundleID
	if created.BundleID != "" {
		bundleID = types.StringValue(created.BundleID)
	}
	state := signInKeyResourceModel{
		ID:            types.StringValue(created.ID),
		Name:          name,
		BundleID:      bundleID,
		PrivateKeyPEM: providerutil.StringValueOrNull(created.PrivateKeyPEM),
		CanDownload:   types.BoolValue(created.CanDownload),
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
}

func (r *signInKeyResource) Read(ctx context.Context, req resource.ReadRequest, resp *resource.ReadResponse) {
	var state signInKeyResourceModel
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
		resp.Diagnostics.AddError("Failed to read Sign in with Apple key", err.Error())
		return
	}

	name := state.Name
	if key.Name != "" {
		name = types.StringValue(key.Name)
	}
	bundleID := state.BundleID
	if key.BundleID != "" {
		bundleID = types.StringValue(key.BundleID)
	}
	next := signInKeyResourceModel{
		ID:            types.StringValue(key.ID),
		Name:          name,
		BundleID:      bundleID,
		PrivateKeyPEM: state.PrivateKeyPEM,
		CanDownload:   types.BoolValue(key.CanDownload),
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *signInKeyResource) Update(_ context.Context, _ resource.UpdateRequest, resp *resource.UpdateResponse) {
	resp.Diagnostics.AddError(
		"Sign in with Apple key does not support in-place updates",
		"Apple Developer Portal Sign in with Apple keys are immutable and require replacement when modified.",
	)
}

func (r *signInKeyResource) Delete(ctx context.Context, req resource.DeleteRequest, resp *resource.DeleteResponse) {
	var state signInKeyResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	err := r.client.RevokeSignInKey(ctx, state.ID.ValueString())
	if err != nil && !errors.Is(err, ascrunner.ErrNotFound) {
		resp.Diagnostics.AddError("Failed to revoke Sign in with Apple key", err.Error())
	}
}

func (r *signInKeyResource) ImportState(ctx context.Context, req resource.ImportStateRequest, resp *resource.ImportStateResponse) {
	resource.ImportStatePassthroughID(ctx, path.Root("id"), req, resp)
}
