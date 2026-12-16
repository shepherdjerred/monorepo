package provider

import (
	"context"
	"errors"
	"fmt"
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
	_ resource.Resource                = &iCloudContainerResource{}
	_ resource.ResourceWithConfigure   = &iCloudContainerResource{}
	_ resource.ResourceWithImportState = &iCloudContainerResource{}

	iCloudContainerIdentifierRegexp = regexp.MustCompile(`^iCloud\.[A-Za-z0-9.-]+$`)
)

type iCloudContainerResource struct {
	client *ascrunner.Client
}

type iCloudContainerResourceModel struct {
	ID         types.String `tfsdk:"id"`
	Identifier types.String `tfsdk:"identifier"`
	Name       types.String `tfsdk:"name"`
}

// NewICloudContainerResource returns a resource managing an Apple Developer Portal iCloud container.
func NewICloudContainerResource() resource.Resource {
	return &iCloudContainerResource{}
}

func (r *iCloudContainerResource) Metadata(_ context.Context, req resource.MetadataRequest, resp *resource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_icloud_container"
}

func (r *iCloudContainerResource) Schema(_ context.Context, _ resource.SchemaRequest, resp *resource.SchemaResponse) {
	resp.Schema = schema.Schema{
		Description: "Manages an Apple Developer Portal iCloud container via web_session authentication. Apple permanently forbids deleting iCloud containers once created.",
		Attributes: map[string]schema.Attribute{
			"id": schema.StringAttribute{
				Description: "Opaque Apple Developer Portal iCloud container resource identifier.",
				Computed:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.UseStateForUnknown(),
				},
			},
			"identifier": schema.StringAttribute{
				Description: "iCloud container identifier starting with 'iCloud.' (for example, iCloud.com.example.app).",
				Required:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.RequiresReplace(),
				},
				Validators: []validator.String{
					stringvalidator.RegexMatches(
						iCloudContainerIdentifierRegexp,
						"must start with 'iCloud.' and contain only ASCII letters, digits, dots, and hyphens",
					),
				},
			},
			"name": schema.StringAttribute{
				Description: "Human-readable description for the iCloud container.",
				Required:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.RequiresReplace(),
				},
			},
		},
	}
}

func (r *iCloudContainerResource) Configure(_ context.Context, req resource.ConfigureRequest, resp *resource.ConfigureResponse) {
	r.client = extractClient(req.ProviderData, &resp.Diagnostics)
}

func (r *iCloudContainerResource) Create(ctx context.Context, req resource.CreateRequest, resp *resource.CreateResponse) {
	var plan iCloudContainerResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}

	created, err := r.client.CreateICloudContainer(ctx, plan.Identifier.ValueString(), plan.Name.ValueString())
	if err != nil {
		resp.Diagnostics.AddError("Failed to create iCloud container", err.Error())
		return
	}

	if created.Identifier == "" {
		created.Identifier = plan.Identifier.ValueString()
	}
	if created.Name == "" {
		created.Name = plan.Name.ValueString()
	}

	state := iCloudContainerModelFromAPI(created)
	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
}

func (r *iCloudContainerResource) Read(ctx context.Context, req resource.ReadRequest, resp *resource.ReadResponse) {
	var state iCloudContainerResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	container, err := r.client.FindICloudContainerByIdentifier(ctx, state.Identifier.ValueString())
	if errors.Is(err, ascrunner.ErrNotFound) {
		resp.State.RemoveResource(ctx)
		return
	}
	if err != nil {
		resp.Diagnostics.AddError("Failed to read iCloud container", err.Error())
		return
	}

	next := iCloudContainerModelFromAPI(container)
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *iCloudContainerResource) Update(_ context.Context, _ resource.UpdateRequest, resp *resource.UpdateResponse) {
	resp.Diagnostics.AddError(
		"iCloud container does not support in-place updates",
		"Apple Developer Portal iCloud container identifier and name are immutable and require replacement.",
	)
}

func (r *iCloudContainerResource) Delete(ctx context.Context, req resource.DeleteRequest, resp *resource.DeleteResponse) {
	var state iCloudContainerResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	resp.Diagnostics.AddWarning(
		"iCloud container cannot be deleted in Apple Developer Portal",
		fmt.Sprintf(
			"Apple permanently forbids deleting iCloud containers once created. Container %q has been removed from Terraform state only and remains registered in Apple Developer Portal.",
			state.Identifier.ValueString(),
		),
	)
}

func (r *iCloudContainerResource) ImportState(ctx context.Context, req resource.ImportStateRequest, resp *resource.ImportStateResponse) {
	identifier := strings.TrimSpace(req.ID)
	if identifier == "" {
		resp.Diagnostics.AddError(
			"Invalid iCloud container import identifier",
			"Expected import ID format: <container_identifier> (for example, iCloud.com.example.app).",
		)
		return
	}

	container, err := r.client.FindICloudContainerByIdentifier(ctx, identifier)
	if err != nil {
		resp.Diagnostics.AddError("Failed to import iCloud container", err.Error())
		return
	}

	state := iCloudContainerModelFromAPI(container)
	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
}

func iCloudContainerModelFromAPI(c *ascrunner.ICloudContainer) iCloudContainerResourceModel {
	return iCloudContainerResourceModel{
		ID:         types.StringValue(c.ID),
		Identifier: types.StringValue(c.Identifier),
		Name:       types.StringValue(c.Name),
	}
}
