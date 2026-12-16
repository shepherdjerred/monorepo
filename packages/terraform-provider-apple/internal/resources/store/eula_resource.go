package store

import (
	"context"
	"errors"
	"strings"

	"github.com/hashicorp/terraform-plugin-framework/diag"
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
	_ resource.Resource                = &eulaResource{}
	_ resource.ResourceWithConfigure   = &eulaResource{}
	_ resource.ResourceWithImportState = &eulaResource{}
)

type eulaResource struct {
	client *ascrunner.Client
}

type eulaResourceModel struct {
	ID            types.String `tfsdk:"id"`
	AppID         types.String `tfsdk:"app_id"`
	AgreementText types.String `tfsdk:"agreement_text"`
	Territories   types.Set    `tfsdk:"territories"`
}

// NewEULAResource returns a resource managing a custom App Store Connect EULA.
func NewEULAResource() resource.Resource {
	return &eulaResource{}
}

func (r *eulaResource) Metadata(_ context.Context, req resource.MetadataRequest, resp *resource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_eula"
}

func (r *eulaResource) Schema(_ context.Context, _ resource.SchemaRequest, resp *resource.SchemaResponse) {
	resp.Schema = schema.Schema{
		Description: "Manages a custom End User License Agreement (EULA) for an App Store Connect app.",
		Attributes: map[string]schema.Attribute{
			"id": schema.StringAttribute{
				Description: "Opaque App Store Connect EULA resource identifier.",
				Computed:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.UseStateForUnknown(),
				},
			},
			"app_id": schema.StringAttribute{
				Description: "App Store Connect application identifier owning this EULA.",
				Required:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.RequiresReplace(),
				},
			},
			"agreement_text": schema.StringAttribute{
				Description: "Full custom End User License Agreement text.",
				Required:    true,
			},
			"territories": schema.SetAttribute{
				Description: "Set of territory codes where this custom EULA applies (for example, USA, CAN).",
				Required:    true,
				ElementType: types.StringType,
			},
		},
	}
}

func (r *eulaResource) Configure(_ context.Context, req resource.ConfigureRequest, resp *resource.ConfigureResponse) {
	r.client = providerutil.ExtractClient(req.ProviderData, &resp.Diagnostics)
}

func (r *eulaResource) Create(ctx context.Context, req resource.CreateRequest, resp *resource.CreateResponse) {
	var plan eulaResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}

	territories, ok := providerutil.ExtractStringSet(ctx, plan.Territories, &resp.Diagnostics)
	if !ok {
		return
	}

	created, err := r.client.CreateEULA(ctx, plan.AppID.ValueString(), plan.AgreementText.ValueString(), territories)
	if err != nil {
		resp.Diagnostics.AddError("Failed to create EULA", err.Error())
		return
	}

	state, ok := eulaModelFromAPI(ctx, &plan, created, &resp.Diagnostics)
	if !ok {
		return
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
}

func (r *eulaResource) Read(ctx context.Context, req resource.ReadRequest, resp *resource.ReadResponse) {
	var state eulaResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	eula, err := r.client.GetEULA(ctx, state.ID.ValueString())
	if errors.Is(err, ascrunner.ErrNotFound) {
		resp.State.RemoveResource(ctx)
		return
	}
	if err != nil {
		resp.Diagnostics.AddError("Failed to read EULA", err.Error())
		return
	}

	next, ok := eulaModelFromAPI(ctx, &state, eula, &resp.Diagnostics)
	if !ok {
		return
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *eulaResource) Update(ctx context.Context, req resource.UpdateRequest, resp *resource.UpdateResponse) {
	var plan, state eulaResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	territories, ok := providerutil.ExtractStringSet(ctx, plan.Territories, &resp.Diagnostics)
	if !ok {
		return
	}

	updated, err := r.client.UpdateEULA(ctx, state.ID.ValueString(), plan.AgreementText.ValueString(), territories)
	if err != nil {
		resp.Diagnostics.AddError("Failed to update EULA", err.Error())
		return
	}

	next, ok := eulaModelFromAPI(ctx, &plan, updated, &resp.Diagnostics)
	if !ok {
		return
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *eulaResource) Delete(ctx context.Context, req resource.DeleteRequest, resp *resource.DeleteResponse) {
	var state eulaResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	err := r.client.DeleteEULA(ctx, state.ID.ValueString())
	if err != nil && !errors.Is(err, ascrunner.ErrNotFound) {
		resp.Diagnostics.AddError("Failed to delete EULA", err.Error())
	}
}

func (r *eulaResource) ImportState(ctx context.Context, req resource.ImportStateRequest, resp *resource.ImportStateResponse) {
	id := strings.TrimSpace(req.ID)
	if id == "" {
		resp.Diagnostics.AddError(
			"Invalid EULA import ID",
			"Expected import ID format: <id>.",
		)
		return
	}

	resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root("id"), id)...)
}

func eulaModelFromAPI(
	ctx context.Context,
	prior *eulaResourceModel,
	api *ascrunner.EULA,
	diags *diag.Diagnostics,
) (eulaResourceModel, bool) {
	appID := prior.AppID
	if api.AppID != "" {
		appID = types.StringValue(api.AppID)
	}

	territories := prior.Territories
	if len(api.Territories) > 0 {
		setVal, setDiags := types.SetValueFrom(ctx, types.StringType, api.Territories)
		diags.Append(setDiags...)
		if diags.HasError() {
			return eulaResourceModel{}, false
		}
		territories = setVal
	}

	return eulaResourceModel{
		ID:            types.StringValue(api.ID),
		AppID:         appID,
		AgreementText: types.StringValue(api.AgreementText),
		Territories:   territories,
	}, true
}
