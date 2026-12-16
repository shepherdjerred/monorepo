// Package cloudkit implements Terraform resources for Apple CloudKit keys,
// JS API tokens, and public-database query subscriptions.
package cloudkit

import (
	"context"
	"errors"
	"strings"

	"github.com/hashicorp/terraform-plugin-framework-validators/stringvalidator"
	"github.com/hashicorp/terraform-plugin-framework/path"
	"github.com/hashicorp/terraform-plugin-framework/resource"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/planmodifier"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/stringplanmodifier"
	"github.com/hashicorp/terraform-plugin-framework/schema/validator"
	"github.com/hashicorp/terraform-plugin-framework/types"

	"github.com/shepherdjerred/monorepo/packages/terraform-provider-apple/internal/ascrunner"
	"github.com/shepherdjerred/monorepo/packages/terraform-provider-apple/internal/providerutil"
)

var (
	_ resource.Resource                = &cloudKitKeyResource{}
	_ resource.ResourceWithConfigure   = &cloudKitKeyResource{}
	_ resource.ResourceWithImportState = &cloudKitKeyResource{}
)

type cloudKitKeyResource struct {
	client *ascrunner.Client
}

type cloudKitKeyResourceModel struct {
	ID                  types.String `tfsdk:"id"`
	ContainerIdentifier types.String `tfsdk:"container_identifier"`
	Environment         types.String `tfsdk:"environment"`
	Name                types.String `tfsdk:"name"`
	PublicKeyPEM        types.String `tfsdk:"public_key_pem"`
	PrivateKeyPEM       types.String `tfsdk:"private_key_pem"`
}

// NewCloudKitKeyResource returns a resource managing a CloudKit server-to-server key.
func NewCloudKitKeyResource() resource.Resource {
	return &cloudKitKeyResource{}
}

func (r *cloudKitKeyResource) Metadata(_ context.Context, req resource.MetadataRequest, resp *resource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_cloudkit_key"
}

func (r *cloudKitKeyResource) Schema(_ context.Context, _ resource.SchemaRequest, resp *resource.SchemaResponse) {
	resp.Schema = schema.Schema{
		Description: "Manages a CloudKit server-to-server key in a container environment via the CloudKit Console web session.",
		Attributes: map[string]schema.Attribute{
			"id": schema.StringAttribute{
				Description: "CloudKit server-to-server key ID.",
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
				Description: "Display name of the server-to-server key in CloudKit Console.",
				Required:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.RequiresReplace(),
				},
			},
			"public_key_pem": schema.StringAttribute{
				Description: "Optional P-256 public key PEM. When omitted, a P-256 key pair is generated and its private key PEM is stored in private_key_pem.",
				Optional:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.RequiresReplace(),
				},
			},
			"private_key_pem": schema.StringAttribute{
				Description: "Generated P-256 private key PEM when public_key_pem is omitted. Captured once at creation and preserved in state.",
				Computed:    true,
				Sensitive:   true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.UseStateForUnknown(),
				},
			},
		},
	}
}

func (r *cloudKitKeyResource) Configure(_ context.Context, req resource.ConfigureRequest, resp *resource.ConfigureResponse) {
	r.client = providerutil.ExtractClient(req.ProviderData, &resp.Diagnostics)
}

func (r *cloudKitKeyResource) Create(ctx context.Context, req resource.CreateRequest, resp *resource.CreateResponse) {
	var plan cloudKitKeyResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}

	created, err := r.client.CreateCloudKitKey(ctx, &ascrunner.CloudKitKeyCreateRequest{
		ContainerID:  plan.ContainerIdentifier.ValueString(),
		Environment:  plan.Environment.ValueString(),
		Name:         plan.Name.ValueString(),
		PublicKeyPEM: plan.PublicKeyPEM.ValueString(),
	})
	if err != nil {
		resp.Diagnostics.AddError("Failed to create CloudKit server-to-server key", err.Error())
		return
	}

	name := created.Name
	if name == "" {
		name = plan.Name.ValueString()
	}

	state := cloudKitKeyResourceModel{
		ID:                  types.StringValue(created.KeyID),
		ContainerIdentifier: plan.ContainerIdentifier,
		Environment:         plan.Environment,
		Name:                types.StringValue(name),
		PublicKeyPEM:        plan.PublicKeyPEM,
		PrivateKeyPEM:       providerutil.StringValueOrNull(created.PrivateKeyPEM),
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
}

func (r *cloudKitKeyResource) Read(ctx context.Context, req resource.ReadRequest, resp *resource.ReadResponse) {
	var state cloudKitKeyResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	keys, err := r.client.ListCloudKitKeys(ctx, state.ContainerIdentifier.ValueString(), state.Environment.ValueString())
	if errors.Is(err, ascrunner.ErrNotFound) {
		resp.State.RemoveResource(ctx)
		return
	}
	if err != nil {
		resp.Diagnostics.AddError("Failed to list CloudKit server-to-server keys", err.Error())
		return
	}

	found := findCloudKitKey(keys, state.ID.ValueString())
	if found == nil {
		resp.State.RemoveResource(ctx)
		return
	}

	name := found.Name
	if name == "" {
		name = state.Name.ValueString()
	}

	next := cloudKitKeyResourceModel{
		ID:                  types.StringValue(found.KeyID),
		ContainerIdentifier: state.ContainerIdentifier,
		Environment:         state.Environment,
		Name:                types.StringValue(name),
		PublicKeyPEM:        state.PublicKeyPEM,
		PrivateKeyPEM:       state.PrivateKeyPEM,
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *cloudKitKeyResource) Update(_ context.Context, _ resource.UpdateRequest, resp *resource.UpdateResponse) {
	resp.Diagnostics.AddError(
		"CloudKit server-to-server keys cannot be updated in place",
		"All configurable attributes of apple_cloudkit_key require replacement.",
	)
}

func (r *cloudKitKeyResource) Delete(ctx context.Context, req resource.DeleteRequest, resp *resource.DeleteResponse) {
	var state cloudKitKeyResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	err := r.client.RevokeCloudKitKey(
		ctx,
		state.ContainerIdentifier.ValueString(),
		state.Environment.ValueString(),
		state.ID.ValueString(),
	)
	if err != nil && !errors.Is(err, ascrunner.ErrNotFound) {
		resp.Diagnostics.AddError("Failed to revoke CloudKit server-to-server key", err.Error())
	}
}

func (r *cloudKitKeyResource) ImportState(ctx context.Context, req resource.ImportStateRequest, resp *resource.ImportStateResponse) {
	container, env, keyID, ok := parseCloudKitImportID(req.ID)
	if !ok {
		resp.Diagnostics.AddError(
			"Invalid CloudKit key import ID",
			"Expected import ID format: <container>/<environment>/<key_id> (where environment is development or production).",
		)
		return
	}

	resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root("container_identifier"), container)...)
	resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root("environment"), env)...)
	resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root("id"), keyID)...)
}

func findCloudKitKey(keys []ascrunner.CloudKitKey, keyID string) *ascrunner.CloudKitKey {
	for i := range keys {
		if keys[i].KeyID == keyID {
			return &keys[i]
		}
	}
	return nil
}

func parseCloudKitImportID(raw string) (container, env, itemID string, ok bool) {
	parts := strings.Split(strings.TrimSpace(raw), "/")
	if len(parts) != 3 || parts[0] == "" || parts[2] == "" {
		return "", "", "", false
	}
	if parts[1] != "development" && parts[1] != "production" {
		return "", "", "", false
	}
	return parts[0], parts[1], parts[2], true
}
