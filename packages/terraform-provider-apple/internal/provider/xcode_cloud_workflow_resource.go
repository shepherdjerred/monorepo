package provider

import (
	"context"
	"encoding/json"
	"errors"
	"reflect"
	"strings"

	"github.com/hashicorp/terraform-plugin-framework/path"
	"github.com/hashicorp/terraform-plugin-framework/resource"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/planmodifier"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/stringplanmodifier"
	"github.com/hashicorp/terraform-plugin-framework/types"

	"github.com/shepherdjerred/monorepo/packages/terraform-provider-apple/internal/ascrunner"
)

var (
	_ resource.Resource                = &xcodeCloudWorkflowResource{}
	_ resource.ResourceWithConfigure   = &xcodeCloudWorkflowResource{}
	_ resource.ResourceWithImportState = &xcodeCloudWorkflowResource{}
)

type xcodeCloudWorkflowResource struct {
	client *ascrunner.Client
}

type xcodeCloudWorkflowResourceModel struct {
	ID                types.String `tfsdk:"id"`
	Name              types.String `tfsdk:"name"`
	Description       types.String `tfsdk:"description"`
	IsEnabled         types.Bool   `tfsdk:"is_enabled"`
	Clean             types.Bool   `tfsdk:"clean"`
	ContainerFilePath types.String `tfsdk:"container_file_path"`
	PayloadJSON       types.String `tfsdk:"payload_json"`
}

// NewXcodeCloudWorkflowResource returns a resource managing an Xcode Cloud workflow.
func NewXcodeCloudWorkflowResource() resource.Resource {
	return &xcodeCloudWorkflowResource{}
}

func (r *xcodeCloudWorkflowResource) Metadata(_ context.Context, req resource.MetadataRequest, resp *resource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_xcode_cloud_workflow"
}

func (r *xcodeCloudWorkflowResource) Schema(_ context.Context, _ resource.SchemaRequest, resp *resource.SchemaResponse) {
	resp.Schema = schema.Schema{
		Description: "Manages an Xcode Cloud workflow via the official App Store Connect REST API.",
		Attributes: map[string]schema.Attribute{
			"id": schema.StringAttribute{
				Description: "Opaque Xcode Cloud workflow identifier.",
				Computed:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.UseStateForUnknown(),
				},
			},
			"name": schema.StringAttribute{
				Description: "Workflow display name returned by App Store Connect.",
				Computed:    true,
			},
			"description": schema.StringAttribute{
				Description: "Workflow description returned by App Store Connect.",
				Computed:    true,
			},
			"is_enabled": schema.BoolAttribute{
				Description: "Whether the Xcode Cloud workflow is enabled.",
				Computed:    true,
			},
			"clean": schema.BoolAttribute{
				Description: "Whether the workflow performs a clean build.",
				Computed:    true,
			},
			"container_file_path": schema.StringAttribute{
				Description: "Repository-relative path to the Xcode project or workspace.",
				Computed:    true,
			},
			"payload_json": schema.StringAttribute{
				Description: "JSON payload passed to Xcode Cloud workflow create and update operations.",
				Required:    true,
			},
		},
	}
}

func (r *xcodeCloudWorkflowResource) Configure(_ context.Context, req resource.ConfigureRequest, resp *resource.ConfigureResponse) {
	r.client = extractClient(req.ProviderData, &resp.Diagnostics)
}

func (r *xcodeCloudWorkflowResource) Create(ctx context.Context, req resource.CreateRequest, resp *resource.CreateResponse) {
	var plan xcodeCloudWorkflowResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}

	payload, err := canonicalJSON(plan.PayloadJSON.ValueString())
	if err != nil {
		resp.Diagnostics.AddAttributeError(path.Root("payload_json"), "Invalid workflow payload JSON", err.Error())
		return
	}

	created, err := r.client.CreateCIWorkflow(ctx, payload)
	if err != nil {
		resp.Diagnostics.AddError("Failed to create Xcode Cloud workflow", err.Error())
		return
	}

	state := ciWorkflowModelFromAPI(created, plan.PayloadJSON)
	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
}

func (r *xcodeCloudWorkflowResource) Read(ctx context.Context, req resource.ReadRequest, resp *resource.ReadResponse) {
	var state xcodeCloudWorkflowResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	wf, err := r.client.GetCIWorkflow(ctx, state.ID.ValueString())
	if errors.Is(err, ascrunner.ErrNotFound) {
		resp.State.RemoveResource(ctx)
		return
	}
	if err != nil {
		resp.Diagnostics.AddError("Failed to read Xcode Cloud workflow", err.Error())
		return
	}

	payloadAttr := resolveWorkflowPayload(state.PayloadJSON, wf)
	next := ciWorkflowModelFromAPI(wf, payloadAttr)
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *xcodeCloudWorkflowResource) Update(ctx context.Context, req resource.UpdateRequest, resp *resource.UpdateResponse) {
	var plan, state xcodeCloudWorkflowResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	payload, err := workflowUpdatePayload(state.ID.ValueString(), state.PayloadJSON.ValueString(), plan.PayloadJSON.ValueString())
	if err != nil {
		resp.Diagnostics.AddAttributeError(path.Root("payload_json"), "Invalid workflow payload JSON", err.Error())
		return
	}

	updated, err := r.client.UpdateCIWorkflow(ctx, state.ID.ValueString(), payload)
	if err != nil {
		resp.Diagnostics.AddError("Failed to update Xcode Cloud workflow", err.Error())
		return
	}

	next := ciWorkflowModelFromAPI(updated, plan.PayloadJSON)
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func workflowUpdatePayload(id, prior, desired string) (string, error) {
	full, err := canonicalJSON(desired)
	if err != nil {
		return "", err
	}
	before, wasEnabled := workflowWithoutEnabled(id, prior)
	after, enabled := workflowWithoutEnabled(id, desired)
	if before == nil || after == nil || wasEnabled == enabled || !reflect.DeepEqual(before, after) {
		return full, nil
	}

	// Resending unchanged actions can conflict with configured TestFlight
	// post-actions. In an enablement-only update, PATCH just isEnabled.
	patch, err := json.Marshal(map[string]any{
		"data": map[string]any{
			"id":         id,
			"type":       "ciWorkflows",
			"attributes": map[string]bool{"isEnabled": enabled},
		},
	})
	return string(patch), err
}

func workflowWithoutEnabled(id, payload string) (map[string]any, bool) {
	if id == "" || !json.Valid([]byte(payload)) {
		return nil, false
	}
	decoder := json.NewDecoder(strings.NewReader(payload))
	decoder.UseNumber()
	var document map[string]any
	if err := decoder.Decode(&document); err != nil {
		return nil, false
	}
	data, ok := document["data"].(map[string]any)
	if !ok || data["id"] != id || data["type"] != "ciWorkflows" {
		return nil, false
	}
	attributes, ok := data["attributes"].(map[string]any)
	if !ok {
		return nil, false
	}
	enabled, ok := attributes["isEnabled"].(bool)
	if !ok {
		return nil, false
	}
	delete(attributes, "isEnabled")
	return document, enabled
}

func (r *xcodeCloudWorkflowResource) Delete(ctx context.Context, req resource.DeleteRequest, resp *resource.DeleteResponse) {
	var state xcodeCloudWorkflowResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	err := r.client.DeleteCIWorkflow(ctx, state.ID.ValueString())
	if err != nil && !errors.Is(err, ascrunner.ErrNotFound) {
		resp.Diagnostics.AddError("Failed to delete Xcode Cloud workflow", err.Error())
	}
}

func (r *xcodeCloudWorkflowResource) ImportState(ctx context.Context, req resource.ImportStateRequest, resp *resource.ImportStateResponse) {
	resource.ImportStatePassthroughID(ctx, path.Root("id"), req, resp)
}

func ciWorkflowModelFromAPI(wf *ascrunner.CIWorkflow, payload types.String) xcodeCloudWorkflowResourceModel {
	return xcodeCloudWorkflowResourceModel{
		ID:                types.StringValue(wf.ID),
		Name:              types.StringValue(wf.Name),
		Description:       stringValueOrNull(wf.Description),
		IsEnabled:         types.BoolValue(wf.IsEnabled),
		Clean:             types.BoolValue(wf.Clean),
		ContainerFilePath: stringValueOrNull(wf.ContainerFilePath),
		PayloadJSON:       payload,
	}
}

func resolveWorkflowPayload(prior types.String, wf *ascrunner.CIWorkflow) types.String {
	if !prior.IsNull() && !prior.IsUnknown() {
		return prior
	}
	trimmed := strings.TrimSpace(string(wf.RawAttributes))
	if trimmed == "" || trimmed == "null" {
		return prior
	}
	normalized, err := canonicalJSON(trimmed)
	if err != nil {
		return prior
	}
	return stringValueOrNull(normalized)
}
