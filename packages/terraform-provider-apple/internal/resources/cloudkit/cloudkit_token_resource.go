package cloudkit

import (
	"context"
	"errors"
	"slices"

	"github.com/hashicorp/terraform-plugin-framework-validators/stringvalidator"
	"github.com/hashicorp/terraform-plugin-framework/diag"
	"github.com/hashicorp/terraform-plugin-framework/path"
	"github.com/hashicorp/terraform-plugin-framework/resource"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/planmodifier"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/setplanmodifier"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/stringplanmodifier"
	"github.com/hashicorp/terraform-plugin-framework/schema/validator"
	"github.com/hashicorp/terraform-plugin-framework/types"

	"github.com/shepherdjerred/monorepo/packages/terraform-provider-apple/internal/ascrunner"
	"github.com/shepherdjerred/monorepo/packages/terraform-provider-apple/internal/providerutil"
)

var (
	_ resource.Resource                = &cloudKitTokenResource{}
	_ resource.ResourceWithConfigure   = &cloudKitTokenResource{}
	_ resource.ResourceWithImportState = &cloudKitTokenResource{}
)

type cloudKitTokenResource struct {
	client *ascrunner.Client
}

type cloudKitTokenResourceModel struct {
	ID                  types.String `tfsdk:"id"`
	ContainerIdentifier types.String `tfsdk:"container_identifier"`
	Environment         types.String `tfsdk:"environment"`
	Name                types.String `tfsdk:"name"`
	AllowedOrigins      types.Set    `tfsdk:"allowed_origins"`
	CallbackURL         types.String `tfsdk:"callback_url"`
	Token               types.String `tfsdk:"token"`
}

// NewCloudKitTokenResource returns a resource managing a CloudKit JS API token.
func NewCloudKitTokenResource() resource.Resource {
	return &cloudKitTokenResource{}
}

func (r *cloudKitTokenResource) Metadata(_ context.Context, req resource.MetadataRequest, resp *resource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_cloudkit_token"
}

func (r *cloudKitTokenResource) Schema(_ context.Context, _ resource.SchemaRequest, resp *resource.SchemaResponse) {
	resp.Schema = schema.Schema{
		Description: "Manages a CloudKit JS API token in a container environment via the CloudKit Console web session.",
		Attributes: map[string]schema.Attribute{
			"id": schema.StringAttribute{
				Description: "CloudKit JS API token ID.",
				Computed:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.UseStateForUnknown(),
				},
			},
			"container_identifier": schema.StringAttribute{
				Description: "CloudKit container identifier (for example, iCloud.com.example.app).",
				Required:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.RequiresReplace(),
				},
			},
			"environment": schema.StringAttribute{
				Description: "CloudKit environment: development or production.",
				Required:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.RequiresReplace(),
				},
				Validators: []validator.String{
					stringvalidator.OneOf("development", "production"),
				},
			},
			"name": schema.StringAttribute{
				Description: "Display name of the API token in CloudKit Console.",
				Required:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.RequiresReplace(),
				},
			},
			"allowed_origins": schema.SetAttribute{
				Description: "Optional set of web origins allowed to use this token (for example, https://example.com).",
				Optional:    true,
				ElementType: types.StringType,
				PlanModifiers: []planmodifier.Set{
					setplanmodifier.RequiresReplace(),
				},
			},
			"callback_url": schema.StringAttribute{
				Description: "Optional URL CloudKit JS returns to after Apple sign-in.",
				Optional:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.RequiresReplace(),
				},
			},
			"token": schema.StringAttribute{
				Description: "One-time CloudKit JS API token value captured on creation and preserved in state.",
				Computed:    true,
				Sensitive:   true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.UseStateForUnknown(),
				},
			},
		},
	}
}

func (r *cloudKitTokenResource) Configure(_ context.Context, req resource.ConfigureRequest, resp *resource.ConfigureResponse) {
	r.client = providerutil.ExtractClient(req.ProviderData, &resp.Diagnostics)
}

func (r *cloudKitTokenResource) Create(ctx context.Context, req resource.CreateRequest, resp *resource.CreateResponse) {
	var plan cloudKitTokenResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}

	origins, ok := providerutil.ExtractStringSet(ctx, plan.AllowedOrigins, &resp.Diagnostics)
	if !ok {
		return
	}
	slices.Sort(origins)

	created, err := r.client.CreateCloudKitToken(ctx, &ascrunner.CloudKitTokenCreateRequest{
		ContainerID:    plan.ContainerIdentifier.ValueString(),
		Environment:    plan.Environment.ValueString(),
		Name:           plan.Name.ValueString(),
		AllowedOrigins: origins,
		CallbackURL:    plan.CallbackURL.ValueString(),
	})
	if err != nil {
		resp.Diagnostics.AddError("Failed to create CloudKit JS API token", err.Error())
		return
	}

	name := created.Name
	if name == "" {
		name = plan.Name.ValueString()
	}

	state := cloudKitTokenResourceModel{
		ID:                  types.StringValue(created.TokenID),
		ContainerIdentifier: plan.ContainerIdentifier,
		Environment:         plan.Environment,
		Name:                types.StringValue(name),
		AllowedOrigins:      plan.AllowedOrigins,
		CallbackURL:         plan.CallbackURL,
		Token:               providerutil.StringValueOrNull(created.Token),
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
}

func (r *cloudKitTokenResource) Read(ctx context.Context, req resource.ReadRequest, resp *resource.ReadResponse) {
	var state cloudKitTokenResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	tokens, err := r.client.ListCloudKitTokens(ctx, state.ContainerIdentifier.ValueString(), state.Environment.ValueString())
	if errors.Is(err, ascrunner.ErrNotFound) {
		resp.State.RemoveResource(ctx)
		return
	}
	if err != nil {
		resp.Diagnostics.AddError("Failed to list CloudKit JS API tokens", err.Error())
		return
	}

	found := findCloudKitToken(tokens, state.ID.ValueString())
	if found == nil {
		resp.State.RemoveResource(ctx)
		return
	}

	originsAttr, setDiags := resolveTokenAllowedOrigins(ctx, state.AllowedOrigins, found.AllowedOrigins)
	resp.Diagnostics.Append(setDiags...)
	if resp.Diagnostics.HasError() {
		return
	}

	name := found.Name
	if name == "" {
		name = state.Name.ValueString()
	}

	next := cloudKitTokenResourceModel{
		ID:                  types.StringValue(found.TokenID),
		ContainerIdentifier: state.ContainerIdentifier,
		Environment:         state.Environment,
		Name:                types.StringValue(name),
		AllowedOrigins:      originsAttr,
		CallbackURL:         providerutil.StringValueOrNull(found.CallbackURL),
		Token:               state.Token,
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *cloudKitTokenResource) Update(_ context.Context, _ resource.UpdateRequest, resp *resource.UpdateResponse) {
	resp.Diagnostics.AddError(
		"CloudKit JS API tokens cannot be updated in place",
		"All configurable attributes of apple_cloudkit_token require replacement.",
	)
}

func (r *cloudKitTokenResource) Delete(ctx context.Context, req resource.DeleteRequest, resp *resource.DeleteResponse) {
	var state cloudKitTokenResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	err := r.client.RevokeCloudKitToken(
		ctx,
		state.ContainerIdentifier.ValueString(),
		state.Environment.ValueString(),
		state.ID.ValueString(),
	)
	if err != nil && !errors.Is(err, ascrunner.ErrNotFound) {
		resp.Diagnostics.AddError("Failed to revoke CloudKit JS API token", err.Error())
	}
}

func (r *cloudKitTokenResource) ImportState(ctx context.Context, req resource.ImportStateRequest, resp *resource.ImportStateResponse) {
	container, env, tokenID, ok := parseCloudKitImportID(req.ID)
	if !ok {
		resp.Diagnostics.AddError(
			"Invalid CloudKit token import ID",
			"Expected import ID format: <container>/<environment>/<token_id> (where environment is development or production).",
		)
		return
	}

	resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root("container_identifier"), container)...)
	resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root("environment"), env)...)
	resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root("id"), tokenID)...)
}

func findCloudKitToken(tokens []ascrunner.CloudKitToken, tokenID string) *ascrunner.CloudKitToken {
	for i := range tokens {
		if tokens[i].TokenID == tokenID {
			return &tokens[i]
		}
	}
	return nil
}

func resolveTokenAllowedOrigins(ctx context.Context, prior types.Set, apiOrigins []string) (types.Set, diag.Diagnostics) {
	if len(apiOrigins) > 0 {
		return types.SetValueFrom(ctx, types.StringType, apiOrigins)
	}
	if !prior.IsNull() && !prior.IsUnknown() {
		return types.SetValueFrom(ctx, types.StringType, []string{})
	}
	return types.SetNull(types.StringType), nil
}
