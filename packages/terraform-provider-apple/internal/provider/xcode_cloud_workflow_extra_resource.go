package provider

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	"github.com/hashicorp/terraform-plugin-framework/diag"
	"github.com/hashicorp/terraform-plugin-framework/path"
	"github.com/hashicorp/terraform-plugin-framework/resource"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/planmodifier"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/stringplanmodifier"
	"github.com/hashicorp/terraform-plugin-framework/types"

	"github.com/shepherdjerred/monorepo/packages/terraform-provider-apple/internal/ascrunner"
)

var (
	_ resource.Resource                = &xcodeCloudWorkflowExtraResource{}
	_ resource.ResourceWithConfigure   = &xcodeCloudWorkflowExtraResource{}
	_ resource.ResourceWithImportState = &xcodeCloudWorkflowExtraResource{}
)

type xcodeCloudWorkflowExtraResource struct {
	client *ascrunner.Client
}

type xcodeCloudWorkflowExtraResourceModel struct {
	ID           types.String `tfsdk:"id"`
	ProductID    types.String `tfsdk:"product_id"`
	WorkflowID   types.String `tfsdk:"workflow_id"`
	PatchJSON    types.String `tfsdk:"patch_json"`
	WorkflowJSON types.String `tfsdk:"workflow_json"`
}

// NewXcodeCloudWorkflowExtraResource returns a resource applying private /ci/api workflow merge patches.
func NewXcodeCloudWorkflowExtraResource() resource.Resource {
	return &xcodeCloudWorkflowExtraResource{}
}

func (r *xcodeCloudWorkflowExtraResource) Metadata(_ context.Context, req resource.MetadataRequest, resp *resource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_xcode_cloud_workflow_extra"
}

func (r *xcodeCloudWorkflowExtraResource) Schema(_ context.Context, _ resource.SchemaRequest, resp *resource.SchemaResponse) {
	resp.Schema = schema.Schema{
		Description: "Manages private /ci/api Xcode Cloud workflow JSON merge-patch fields unavailable on the official App Store Connect REST API.",
		Attributes: map[string]schema.Attribute{
			"id": schema.StringAttribute{
				Description: "Composite identifier in the form <product_id>/<workflow_id>.",
				Computed:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.UseStateForUnknown(),
				},
			},
			"product_id": schema.StringAttribute{
				Description: "Xcode Cloud product identifier owning the workflow.",
				Required:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.RequiresReplace(),
				},
			},
			"workflow_id": schema.StringAttribute{
				Description: "Xcode Cloud workflow identifier to merge-patch.",
				Required:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.RequiresReplace(),
				},
			},
			"patch_json": schema.StringAttribute{
				Description: "JSON object merge patch applied via asc web xcode-cloud workflows edit.",
				Required:    true,
			},
			"workflow_json": schema.StringAttribute{
				Description: "Canonicalized full private /ci/api workflow JSON returned by DescribePortalCIWorkflow.",
				Computed:    true,
				Sensitive:   true,
			},
		},
	}
}

func (r *xcodeCloudWorkflowExtraResource) Configure(_ context.Context, req resource.ConfigureRequest, resp *resource.ConfigureResponse) {
	r.client = extractClient(req.ProviderData, &resp.Diagnostics)
}

func (r *xcodeCloudWorkflowExtraResource) Create(ctx context.Context, req resource.CreateRequest, resp *resource.CreateResponse) {
	var plan xcodeCloudWorkflowExtraResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}

	state, ok := r.applyWorkflowPatch(ctx, plan, &resp.Diagnostics)
	if !ok {
		return
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
}

func (r *xcodeCloudWorkflowExtraResource) Read(ctx context.Context, req resource.ReadRequest, resp *resource.ReadResponse) {
	var state xcodeCloudWorkflowExtraResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	productID := state.ProductID.ValueString()
	workflowID := state.WorkflowID.ValueString()
	raw, err := r.client.DescribePortalCIWorkflow(ctx, productID, workflowID)
	if errors.Is(err, ascrunner.ErrNotFound) {
		resp.State.RemoveResource(ctx)
		return
	}
	if err != nil {
		resp.Diagnostics.AddError("Failed to describe private Xcode Cloud workflow", err.Error())
		return
	}

	canonical, err := canonicalJSON(string(raw))
	if err != nil {
		resp.Diagnostics.AddError("Invalid private Xcode Cloud workflow JSON", err.Error())
		return
	}

	next := xcodeCloudWorkflowExtraResourceModel{
		ID:           types.StringValue(productID + "/" + workflowID),
		ProductID:    types.StringValue(productID),
		WorkflowID:   types.StringValue(workflowID),
		PatchJSON:    state.PatchJSON,
		WorkflowJSON: types.StringValue(canonical),
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *xcodeCloudWorkflowExtraResource) Update(ctx context.Context, req resource.UpdateRequest, resp *resource.UpdateResponse) {
	var plan xcodeCloudWorkflowExtraResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}

	state, ok := r.applyWorkflowPatch(ctx, plan, &resp.Diagnostics)
	if !ok {
		return
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
}

func (r *xcodeCloudWorkflowExtraResource) Delete(ctx context.Context, req resource.DeleteRequest, resp *resource.DeleteResponse) {
	var state xcodeCloudWorkflowExtraResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	resp.Diagnostics.AddWarning(
		"Private Xcode Cloud workflow patch not reverted",
		fmt.Sprintf(
			"Private /ci/api workflow patches are not auto-reverted on destroy; removing apple_xcode_cloud_workflow_extra for %q/%q from Terraform state only.",
			state.ProductID.ValueString(),
			state.WorkflowID.ValueString(),
		),
	)
}

func (r *xcodeCloudWorkflowExtraResource) ImportState(ctx context.Context, req resource.ImportStateRequest, resp *resource.ImportStateResponse) {
	productID, workflowID, ok := strings.Cut(req.ID, "/")
	if !ok || productID == "" || workflowID == "" {
		resp.Diagnostics.AddError(
			"Invalid Xcode Cloud workflow extra import ID",
			"Expected import ID format: <product_id>/<workflow_id>.",
		)
		return
	}

	resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root("id"), req.ID)...)
	resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root("product_id"), productID)...)
	resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root("workflow_id"), workflowID)...)
}

func (r *xcodeCloudWorkflowExtraResource) applyWorkflowPatch(
	ctx context.Context,
	plan xcodeCloudWorkflowExtraResourceModel,
	diags *diag.Diagnostics,
) (xcodeCloudWorkflowExtraResourceModel, bool) {
	patch, err := canonicalJSONObject(plan.PatchJSON.ValueString())
	if err != nil {
		diags.AddAttributeError(path.Root("patch_json"), "Invalid workflow patch JSON", err.Error())
		return xcodeCloudWorkflowExtraResourceModel{}, false
	}

	productID := plan.ProductID.ValueString()
	workflowID := plan.WorkflowID.ValueString()
	if _, editErr := r.client.EditPortalCIWorkflow(ctx, productID, workflowID, patch); editErr != nil {
		diags.AddError("Failed to edit private Xcode Cloud workflow", editErr.Error())
		return xcodeCloudWorkflowExtraResourceModel{}, false
	}

	raw, err := r.client.DescribePortalCIWorkflow(ctx, productID, workflowID)
	if err != nil {
		diags.AddError("Failed to describe private Xcode Cloud workflow", err.Error())
		return xcodeCloudWorkflowExtraResourceModel{}, false
	}

	canonical, err := canonicalJSON(string(raw))
	if err != nil {
		diags.AddError("Invalid private Xcode Cloud workflow JSON", err.Error())
		return xcodeCloudWorkflowExtraResourceModel{}, false
	}

	return xcodeCloudWorkflowExtraResourceModel{
		ID:           types.StringValue(productID + "/" + workflowID),
		ProductID:    types.StringValue(productID),
		WorkflowID:   types.StringValue(workflowID),
		PatchJSON:    plan.PatchJSON,
		WorkflowJSON: types.StringValue(canonical),
	}, true
}

func canonicalJSONObject(raw string) (string, error) {
	normalized, err := canonicalJSON(raw)
	if err != nil {
		return "", err
	}
	if normalized == "" {
		return "", errors.New("JSON object must not be empty")
	}
	var obj map[string]any
	if err := json.Unmarshal([]byte(normalized), &obj); err != nil {
		return "", fmt.Errorf("expected a JSON object: %w", err)
	}
	return normalized, nil
}
