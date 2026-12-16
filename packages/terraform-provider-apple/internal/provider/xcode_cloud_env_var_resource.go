package provider

import (
	"context"
	"errors"
	"slices"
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
)

var (
	_ resource.Resource                = &xcodeCloudEnvVarResource{}
	_ resource.ResourceWithConfigure   = &xcodeCloudEnvVarResource{}
	_ resource.ResourceWithImportState = &xcodeCloudEnvVarResource{}
)

type xcodeCloudEnvVarResource struct {
	client *ascrunner.Client
}

type xcodeCloudEnvVarResourceModel struct {
	ID          types.String `tfsdk:"id"`
	ProductID   types.String `tfsdk:"product_id"`
	Name        types.String `tfsdk:"name"`
	Value       types.String `tfsdk:"value"`
	IsSecret    types.Bool   `tfsdk:"is_secret"`
	IsLocked    types.Bool   `tfsdk:"is_locked"`
	WorkflowIDs types.Set    `tfsdk:"workflow_ids"`
}

// NewXcodeCloudEnvVarResource returns a resource managing a shared Xcode Cloud environment variable.
func NewXcodeCloudEnvVarResource() resource.Resource {
	return &xcodeCloudEnvVarResource{}
}

func (r *xcodeCloudEnvVarResource) Metadata(_ context.Context, req resource.MetadataRequest, resp *resource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_xcode_cloud_env_var"
}

func (r *xcodeCloudEnvVarResource) Schema(_ context.Context, _ resource.SchemaRequest, resp *resource.SchemaResponse) {
	resp.Schema = schema.Schema{
		Description: "Manages a product-level shared Xcode Cloud environment variable via the Developer Portal web session.",
		Attributes: map[string]schema.Attribute{
			"id": schema.StringAttribute{
				Description: "Composite identifier in the form <product_id>/<name>.",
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
				Description: "Optional set of Xcode Cloud workflow IDs scoped to this shared environment variable.",
				Optional:    true,
				ElementType: types.StringType,
			},
		},
	}
}

func (r *xcodeCloudEnvVarResource) Configure(_ context.Context, req resource.ConfigureRequest, resp *resource.ConfigureResponse) {
	r.client = extractClient(req.ProviderData, &resp.Diagnostics)
}

func (r *xcodeCloudEnvVarResource) Create(ctx context.Context, req resource.CreateRequest, resp *resource.CreateResponse) {
	var plan xcodeCloudEnvVarResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}

	state, ok := r.upsertSharedEnvVar(ctx, plan, &resp.Diagnostics)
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

func (r *xcodeCloudEnvVarResource) Update(ctx context.Context, req resource.UpdateRequest, resp *resource.UpdateResponse) {
	var plan xcodeCloudEnvVarResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}

	state, ok := r.upsertSharedEnvVar(ctx, plan, &resp.Diagnostics)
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

	err := r.client.DeleteSharedCIEnvVar(ctx, state.ProductID.ValueString(), state.Name.ValueString())
	if err != nil && !errors.Is(err, ascrunner.ErrNotFound) {
		resp.Diagnostics.AddError("Failed to delete Xcode Cloud shared environment variable", err.Error())
	}
}

func (r *xcodeCloudEnvVarResource) ImportState(ctx context.Context, req resource.ImportStateRequest, resp *resource.ImportStateResponse) {
	productID, name, ok := strings.Cut(req.ID, "/")
	if !ok || productID == "" || name == "" {
		resp.Diagnostics.AddError(
			"Invalid Xcode Cloud environment variable import ID",
			"Expected import ID format: <product_id>/<name>.",
		)
		return
	}

	resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root("id"), req.ID)...)
	resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root("product_id"), productID)...)
	resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root("name"), name)...)
}

func (r *xcodeCloudEnvVarResource) upsertSharedEnvVar(
	ctx context.Context,
	plan xcodeCloudEnvVarResourceModel,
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

func findSharedCIEnvVar(items []ascrunner.SharedCIEnvVar, name string) *ascrunner.SharedCIEnvVar {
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
		Name:        types.StringValue(envVar.Name),
		Value:       valueAttr,
		IsSecret:    types.BoolValue(envVar.IsSecret),
		IsLocked:    types.BoolValue(envVar.IsLocked),
		WorkflowIDs: workflowsAttr,
	}, diags
}
