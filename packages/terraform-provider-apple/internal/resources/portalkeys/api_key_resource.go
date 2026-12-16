package portalkeys

import (
	"context"
	"errors"

	"github.com/hashicorp/terraform-plugin-framework/path"
	"github.com/hashicorp/terraform-plugin-framework/resource"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/planmodifier"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/stringdefault"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/stringplanmodifier"
	"github.com/hashicorp/terraform-plugin-framework/types"

	"github.com/shepherdjerred/monorepo/packages/terraform-provider-apple/internal/ascrunner"
	"github.com/shepherdjerred/monorepo/packages/terraform-provider-apple/internal/providerutil"
)

var (
	_ resource.Resource                = &apiKeyResource{}
	_ resource.ResourceWithConfigure   = &apiKeyResource{}
	_ resource.ResourceWithImportState = &apiKeyResource{}
)

type apiKeyResource struct {
	client *ascrunner.Client
}

type apiKeyResourceModel struct {
	ID            types.String `tfsdk:"id"`
	Name          types.String `tfsdk:"name"`
	Role          types.String `tfsdk:"role"`
	PrivateKeyPEM types.String `tfsdk:"private_key_pem"`
}

// NewAPIKeyResource returns a resource managing an App Store Connect team API key via web session.
func NewAPIKeyResource() resource.Resource {
	return &apiKeyResource{}
}

func (r *apiKeyResource) Metadata(_ context.Context, req resource.MetadataRequest, resp *resource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_api_key"
}

func (r *apiKeyResource) Schema(_ context.Context, _ resource.SchemaRequest, resp *resource.SchemaResponse) {
	resp.Schema = schema.Schema{
		Description: "Manages an all-apps App Store Connect team API (.p8) key via web_session authentication.",
		Attributes: map[string]schema.Attribute{
			"id": schema.StringAttribute{
				Description: "App Store Connect API key ID.",
				Computed:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.UseStateForUnknown(),
				},
			},
			"name": schema.StringAttribute{
				Description: "Human-readable name for the App Store Connect team API key.",
				Required:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.RequiresReplace(),
				},
			},
			"role": schema.StringAttribute{
				Description: "App Store Connect team role assigned to the API key (for example, ADMIN or APP_MANAGER).",
				Optional:    true,
				Computed:    true,
				Default:     stringdefault.StaticString("ADMIN"),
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
		},
	}
}

func (r *apiKeyResource) Configure(_ context.Context, req resource.ConfigureRequest, resp *resource.ConfigureResponse) {
	r.client = providerutil.ExtractClient(req.ProviderData, &resp.Diagnostics)
}

func (r *apiKeyResource) Create(ctx context.Context, req resource.CreateRequest, resp *resource.CreateResponse) {
	var plan apiKeyResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}

	created, err := r.client.CreateWebAPIKey(ctx, plan.Name.ValueString(), plan.Role.ValueString())
	if err != nil {
		resp.Diagnostics.AddError("Failed to create App Store Connect API key", err.Error())
		return
	}

	name := plan.Name
	if created.Name != "" {
		name = types.StringValue(created.Name)
	}
	role := plan.Role
	if created.Role != "" {
		role = types.StringValue(created.Role)
	}
	state := apiKeyResourceModel{
		ID:            types.StringValue(created.ID),
		Name:          name,
		Role:          role,
		PrivateKeyPEM: providerutil.StringValueOrNull(created.PrivateKeyPEM),
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
}

func (r *apiKeyResource) Read(ctx context.Context, req resource.ReadRequest, resp *resource.ReadResponse) {
	var state apiKeyResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	key, err := r.client.GetWebAPIKey(ctx, state.ID.ValueString())
	if errors.Is(err, ascrunner.ErrNotFound) {
		resp.State.RemoveResource(ctx)
		return
	}
	if err != nil {
		resp.Diagnostics.AddError("Failed to read App Store Connect API key", err.Error())
		return
	}
	if isWebAPIKeyInactive(key) {
		resp.State.RemoveResource(ctx)
		return
	}

	name := state.Name
	if key.Name != "" {
		name = types.StringValue(key.Name)
	}
	role := state.Role
	if key.Role != "" {
		role = types.StringValue(key.Role)
	}
	next := apiKeyResourceModel{
		ID:            types.StringValue(key.ID),
		Name:          name,
		Role:          role,
		PrivateKeyPEM: state.PrivateKeyPEM,
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *apiKeyResource) Update(_ context.Context, _ resource.UpdateRequest, resp *resource.UpdateResponse) {
	resp.Diagnostics.AddError(
		"App Store Connect API key does not support in-place updates",
		"App Store Connect team API keys are immutable and require replacement when modified.",
	)
}

func (r *apiKeyResource) Delete(ctx context.Context, req resource.DeleteRequest, resp *resource.DeleteResponse) {
	var state apiKeyResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	err := r.client.RevokeWebAPIKey(ctx, state.ID.ValueString())
	if err != nil && !errors.Is(err, ascrunner.ErrNotFound) {
		resp.Diagnostics.AddError("Failed to revoke App Store Connect API key", err.Error())
	}
}

func (r *apiKeyResource) ImportState(ctx context.Context, req resource.ImportStateRequest, resp *resource.ImportStateResponse) {
	resource.ImportStatePassthroughID(ctx, path.Root("id"), req, resp)
}

func isWebAPIKeyInactive(key *ascrunner.WebAPIKey) bool {
	return key.Revoked || (key.Active != nil && !*key.Active)
}
