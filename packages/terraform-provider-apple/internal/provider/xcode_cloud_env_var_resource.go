package provider

import (
	"context"
	"errors"
	"slices"
	"strings"

	"github.com/hashicorp/terraform-plugin-framework-validators/stringvalidator"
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
	_ resource.Resource                   = &xcodeCloudEnvVarResource{}
	_ resource.ResourceWithConfigure      = &xcodeCloudEnvVarResource{}
	_ resource.ResourceWithImportState    = &xcodeCloudEnvVarResource{}
	_ resource.ResourceWithValidateConfig = &xcodeCloudEnvVarResource{}
)

type xcodeCloudEnvVarResource struct {
	client *ascrunner.Client
}

type xcodeCloudEnvVarResourceModel struct {
	ID          types.String `tfsdk:"id"`
	ProductID   types.String `tfsdk:"product_id"`
	WorkflowID  types.String `tfsdk:"workflow_id"`
	Name        types.String `tfsdk:"name"`
	Value       types.String `tfsdk:"value"`
	IsSecret    types.Bool   `tfsdk:"is_secret"`
	IsLocked    types.Bool   `tfsdk:"is_locked"`
	WorkflowIDs types.Set    `tfsdk:"workflow_ids"`
}

// NewXcodeCloudEnvVarResource returns a resource managing a shared or workflow-scoped Xcode Cloud environment variable.
func NewXcodeCloudEnvVarResource() resource.Resource {
	return &xcodeCloudEnvVarResource{}
}

func (r *xcodeCloudEnvVarResource) Metadata(_ context.Context, req resource.MetadataRequest, resp *resource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_xcode_cloud_env_var"
}

func (r *xcodeCloudEnvVarResource) Schema(_ context.Context, _ resource.SchemaRequest, resp *resource.SchemaResponse) {
	resp.Schema = schema.Schema{
		Description: "Manages a product-level shared or workflow-scoped Xcode Cloud environment variable via the Developer Portal web session.",
		Attributes: map[string]schema.Attribute{
			"id": schema.StringAttribute{
				Description: "Composite identifier in the form <product_id>/<name> (shared) or <product_id>/<workflow_id>/<name> (workflow-scoped).",
				Computed:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.UseStateForUnknown(),
				},
			},
			"product_id": schema.StringAttribute{
				Description: "Xcode Cloud product identifier owning this environment variable.",
				Required:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.RequiresReplace(),
				},
			},
			"workflow_id": schema.StringAttribute{
				Description: "Optional Xcode Cloud workflow identifier. When set, manages a workflow-scoped environment variable instead of a product-level shared variable. Mutually exclusive with workflow_ids.",
				Optional:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.RequiresReplace(),
				},
				Validators: []validator.String{
					stringvalidator.ConflictsWith(path.MatchRoot("workflow_ids")),
				},
			},
			"name": schema.StringAttribute{
				Description: "Environment variable name.",
				Required:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.RequiresReplace(),
				},
			},
			"value": schema.StringAttribute{
				Description: "Environment variable value. Preserved from state on Read when is_secret is true because Apple never returns secret values.",
				Required:    true,
				Sensitive:   true,
			},
			"is_secret": schema.BoolAttribute{
				Description: "Whether Apple masks and conceals the environment variable value.",
				Optional:    true,
				Computed:    true,
				Default:     booldefault.StaticBool(false),
			},
			"is_locked": schema.BoolAttribute{
				Description: "Whether the environment variable is locked against modification in Xcode Cloud.",
				Optional:    true,
				Computed:    true,
				Default:     booldefault.StaticBool(false),
			},
			"workflow_ids": schema.SetAttribute{
				Description: "Optional set of Xcode Cloud workflow IDs scoped to this shared environment variable. Mutually exclusive with workflow_id.",
				Optional:    true,
				ElementType: types.StringType,
			},
		},
	}
}

func (r *xcodeCloudEnvVarResource) Configure(_ context.Context, req resource.ConfigureRequest, resp *resource.ConfigureResponse) {
	r.client = extractClient(req.ProviderData, &resp.Diagnostics)
}

func (r *xcodeCloudEnvVarResource) ValidateConfig(ctx context.Context, req resource.ValidateConfigRequest, resp *resource.ValidateConfigResponse) {
	var cfg xcodeCloudEnvVarResourceModel
	resp.Diagnostics.Append(req.Config.Get(ctx, &cfg)...)
	if resp.Diagnostics.HasError() {
		return
	}
	validateEnvVarWorkflowScope(&cfg, &resp.Diagnostics)
}

func (r *xcodeCloudEnvVarResource) Create(ctx context.Context, req resource.CreateRequest, resp *resource.CreateResponse) {
	var plan xcodeCloudEnvVarResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}

	state, ok := r.upsertEnvVar(ctx, &plan, &resp.Diagnostics)
	if !ok {
		return
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
}

func (r *xcodeCloudEnvVarResource) Read(ctx context.Context, req resource.ReadRequest, resp *resource.ReadResponse) {
	var state xcodeCloudEnvVarResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	if workflowID := strings.TrimSpace(state.WorkflowID.ValueString()); workflowID != "" {
		r.readWorkflowEnvVar(ctx, &state, workflowID, resp)
		return
	}
	r.readSharedEnvVar(ctx, &state, resp)
}

func (r *xcodeCloudEnvVarResource) Update(ctx context.Context, req resource.UpdateRequest, resp *resource.UpdateResponse) {
	var plan xcodeCloudEnvVarResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}

	state, ok := r.upsertEnvVar(ctx, &plan, &resp.Diagnostics)
	if !ok {
		return
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
}

func (r *xcodeCloudEnvVarResource) Delete(ctx context.Context, req resource.DeleteRequest, resp *resource.DeleteResponse) {
	var state xcodeCloudEnvVarResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	if workflowID := strings.TrimSpace(state.WorkflowID.ValueString()); workflowID != "" {
		err := r.client.DeleteWorkflowEnvVar(ctx, state.ProductID.ValueString(), workflowID, state.Name.ValueString())
		if err != nil && !errors.Is(err, ascrunner.ErrNotFound) {
			resp.Diagnostics.AddError("Failed to delete Xcode Cloud workflow environment variable", err.Error())
		}
		return
	}

	err := r.client.DeleteSharedCIEnvVar(ctx, state.ProductID.ValueString(), state.Name.ValueString())
	if err != nil && !errors.Is(err, ascrunner.ErrNotFound) {
		resp.Diagnostics.AddError("Failed to delete Xcode Cloud shared environment variable", err.Error())
	}
}

func (r *xcodeCloudEnvVarResource) ImportState(ctx context.Context, req resource.ImportStateRequest, resp *resource.ImportStateResponse) {
	parts := strings.Split(req.ID, "/")
	switch {
	case len(parts) == 2 && parts[0] != "" && parts[1] != "":
		resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root("id"), req.ID)...)
		resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root("product_id"), parts[0])...)
		resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root("name"), parts[1])...)
	case len(parts) == 3 && parts[0] != "" && parts[1] != "" && parts[2] != "":
		resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root("id"), req.ID)...)
		resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root("product_id"), parts[0])...)
		resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root("workflow_id"), parts[1])...)
		resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root("name"), parts[2])...)
	default:
		resp.Diagnostics.AddError(
			"Invalid Xcode Cloud environment variable import ID",
			"Expected import ID format: <product_id>/<name> (shared) or <product_id>/<workflow_id>/<name> (workflow-scoped).",
		)
	}
}

func validateEnvVarWorkflowScope(cfg *xcodeCloudEnvVarResourceModel, diags *diag.Diagnostics) bool {
	hasWorkflowID := !cfg.WorkflowID.IsNull() && !cfg.WorkflowID.IsUnknown() && strings.TrimSpace(cfg.WorkflowID.ValueString()) != ""
	hasWorkflowIDs := !cfg.WorkflowIDs.IsNull() && !cfg.WorkflowIDs.IsUnknown()
	if hasWorkflowID && hasWorkflowIDs {
		diags.AddAttributeError(
			path.Root("workflow_id"),
			"Conflicting workflow scoping attributes",
			"workflow_id (workflow-scoped variable) and workflow_ids (shared product variable workflow list) are mutually exclusive.",
		)
		return false
	}
	return true
}

func (r *xcodeCloudEnvVarResource) upsertEnvVar(
	ctx context.Context,
	plan *xcodeCloudEnvVarResourceModel,
	diags *diag.Diagnostics,
) (xcodeCloudEnvVarResourceModel, bool) {
	if !validateEnvVarWorkflowScope(plan, diags) {
		return xcodeCloudEnvVarResourceModel{}, false
	}
	if workflowID := strings.TrimSpace(plan.WorkflowID.ValueString()); workflowID != "" {
		return r.upsertWorkflowEnvVar(ctx, plan, workflowID, diags)
	}
	return r.upsertSharedEnvVar(ctx, plan, diags)
}

func (r *xcodeCloudEnvVarResource) upsertSharedEnvVar(
	ctx context.Context,
	plan *xcodeCloudEnvVarResourceModel,
	diags *diag.Diagnostics,
) (xcodeCloudEnvVarResourceModel, bool) {
	workflowIDs, ok := extractStringSet(ctx, plan.WorkflowIDs, diags)
	if !ok {
		return xcodeCloudEnvVarResourceModel{}, false
	}
	slices.Sort(workflowIDs)

	input := &ascrunner.SharedCIEnvVar{
		Name:        plan.Name.ValueString(),
		Value:       plan.Value.ValueString(),
		IsSecret:    plan.IsSecret.ValueBool(),
		IsLocked:    plan.IsLocked.ValueBool(),
		WorkflowIDs: workflowIDs,
	}

	saved, err := r.client.SetSharedCIEnvVar(ctx, plan.ProductID.ValueString(), input)
	if err != nil {
		diags.AddError("Failed to set Xcode Cloud shared environment variable", err.Error())
		return xcodeCloudEnvVarResourceModel{}, false
	}
	if saved.Name == "" {
		saved = input
	}

	next, modelDiags := sharedEnvVarModelFromAPI(ctx, plan.ProductID.ValueString(), plan.Value, plan.WorkflowIDs, saved)
	diags.Append(modelDiags...)
	if diags.HasError() {
		return xcodeCloudEnvVarResourceModel{}, false
	}
	return next, true
}

func (r *xcodeCloudEnvVarResource) upsertWorkflowEnvVar(
	ctx context.Context,
	plan *xcodeCloudEnvVarResourceModel,
	workflowID string,
	diags *diag.Diagnostics,
) (xcodeCloudEnvVarResourceModel, bool) {
	input := &ascrunner.WorkflowCIEnvVar{
		Name:     plan.Name.ValueString(),
		Value:    plan.Value.ValueString(),
		IsSecret: plan.IsSecret.ValueBool(),
	}

	saved, err := r.client.SetWorkflowEnvVar(ctx, plan.ProductID.ValueString(), workflowID, input)
	if err != nil {
		diags.AddError("Failed to set Xcode Cloud workflow environment variable", err.Error())
		return xcodeCloudEnvVarResourceModel{}, false
	}
	if saved.Name == "" {
		saved = input
	}
	return workflowEnvVarModelFromAPI(plan.ProductID.ValueString(), workflowID, plan.Value, plan.IsLocked, saved), true
}

func (r *xcodeCloudEnvVarResource) readSharedEnvVar(
	ctx context.Context,
	state *xcodeCloudEnvVarResourceModel,
	resp *resource.ReadResponse,
) {
	items, err := r.client.ListSharedCIEnvVars(ctx, state.ProductID.ValueString())
	if errors.Is(err, ascrunner.ErrNotFound) {
		resp.State.RemoveResource(ctx)
		return
	}
	if err != nil {
		resp.Diagnostics.AddError("Failed to read Xcode Cloud shared environment variables", err.Error())
		return
	}

	found := findSharedCIEnvVar(items, state.Name.ValueString())
	if found == nil {
		resp.State.RemoveResource(ctx)
		return
	}

	next, diags := sharedEnvVarModelFromAPI(ctx, state.ProductID.ValueString(), state.Value, state.WorkflowIDs, found)
	resp.Diagnostics.Append(diags...)
	if resp.Diagnostics.HasError() {
		return
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *xcodeCloudEnvVarResource) readWorkflowEnvVar(
	ctx context.Context,
	state *xcodeCloudEnvVarResourceModel,
	workflowID string,
	resp *resource.ReadResponse,
) {
	items, err := r.client.ListWorkflowEnvVars(ctx, state.ProductID.ValueString(), workflowID)
	if errors.Is(err, ascrunner.ErrNotFound) {
		resp.State.RemoveResource(ctx)
		return
	}
	if err != nil {
		resp.Diagnostics.AddError("Failed to read Xcode Cloud workflow environment variables", err.Error())
		return
	}

	found := findWorkflowCIEnvVar(items, state.Name.ValueString())
	if found == nil {
		resp.State.RemoveResource(ctx)
		return
	}

	next := workflowEnvVarModelFromAPI(state.ProductID.ValueString(), workflowID, state.Value, state.IsLocked, found)
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func findSharedCIEnvVar(items []ascrunner.SharedCIEnvVar, name string) *ascrunner.SharedCIEnvVar {
	for i := range items {
		if items[i].Name == name {
			return &items[i]
		}
	}
	return nil
}

func findWorkflowCIEnvVar(items []ascrunner.WorkflowCIEnvVar, name string) *ascrunner.WorkflowCIEnvVar {
	for i := range items {
		if items[i].Name == name {
			return &items[i]
		}
	}
	return nil
}

func extractStringSet(ctx context.Context, setVal types.Set, diags *diag.Diagnostics) ([]string, bool) {
	if setVal.IsNull() || setVal.IsUnknown() {
		return nil, true
	}
	var out []string
	diags.Append(setVal.ElementsAs(ctx, &out, false)...)
	if diags.HasError() {
		return nil, false
	}
	return out, true
}

func sharedEnvVarModelFromAPI(
	ctx context.Context,
	productID string,
	priorValue types.String,
	priorWorkflows types.Set,
	envVar *ascrunner.SharedCIEnvVar,
) (xcodeCloudEnvVarResourceModel, diag.Diagnostics) {
	var diags diag.Diagnostics

	valueAttr := types.StringValue(envVar.Value)
	if envVar.IsSecret {
		valueAttr = priorValue
	}

	var workflowsAttr types.Set
	switch {
	case len(envVar.WorkflowIDs) > 0:
		setVal, setDiags := types.SetValueFrom(ctx, types.StringType, envVar.WorkflowIDs)
		diags.Append(setDiags...)
		workflowsAttr = setVal
	case !priorWorkflows.IsNull() && !priorWorkflows.IsUnknown():
		setVal, setDiags := types.SetValueFrom(ctx, types.StringType, []string{})
		diags.Append(setDiags...)
		workflowsAttr = setVal
	default:
		workflowsAttr = types.SetNull(types.StringType)
	}

	return xcodeCloudEnvVarResourceModel{
		ID:          types.StringValue(productID + "/" + envVar.Name),
		ProductID:   types.StringValue(productID),
		WorkflowID:  types.StringNull(),
		Name:        types.StringValue(envVar.Name),
		Value:       valueAttr,
		IsSecret:    types.BoolValue(envVar.IsSecret),
		IsLocked:    types.BoolValue(envVar.IsLocked),
		WorkflowIDs: workflowsAttr,
	}, diags
}

func workflowEnvVarModelFromAPI(
	productID, workflowID string,
	priorValue types.String,
	priorLocked types.Bool,
	envVar *ascrunner.WorkflowCIEnvVar,
) xcodeCloudEnvVarResourceModel {
	valueAttr := types.StringValue(envVar.Value)
	if envVar.IsSecret {
		valueAttr = priorValue
	}
	lockedAttr := priorLocked
	if lockedAttr.IsNull() || lockedAttr.IsUnknown() {
		lockedAttr = types.BoolValue(false)
	}
	return xcodeCloudEnvVarResourceModel{
		ID:          types.StringValue(productID + "/" + workflowID + "/" + envVar.Name),
		ProductID:   types.StringValue(productID),
		WorkflowID:  types.StringValue(workflowID),
		Name:        types.StringValue(envVar.Name),
		Value:       valueAttr,
		IsSecret:    types.BoolValue(envVar.IsSecret),
		IsLocked:    lockedAttr,
		WorkflowIDs: types.SetNull(types.StringType),
	}
}
