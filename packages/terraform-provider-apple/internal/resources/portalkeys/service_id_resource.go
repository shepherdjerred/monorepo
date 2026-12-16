package portalkeys

import (
	"context"
	"errors"
	"slices"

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
	_ resource.Resource                = &serviceIDResource{}
	_ resource.ResourceWithConfigure   = &serviceIDResource{}
	_ resource.ResourceWithImportState = &serviceIDResource{}
)

type serviceIDResource struct {
	client *ascrunner.Client
}

type serviceIDResourceModel struct {
	ID         types.String `tfsdk:"id"`
	Identifier types.String `tfsdk:"identifier"`
	Name       types.String `tfsdk:"name"`
	Domains    types.Set    `tfsdk:"domains"`
	ReturnURLs types.Set    `tfsdk:"return_urls"`
}

// NewServiceIDResource returns a resource managing an Apple Developer Portal Services ID.
func NewServiceIDResource() resource.Resource {
	return &serviceIDResource{}
}

func (r *serviceIDResource) Metadata(_ context.Context, req resource.MetadataRequest, resp *resource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_service_id"
}

func (r *serviceIDResource) Schema(_ context.Context, _ resource.SchemaRequest, resp *resource.SchemaResponse) {
	resp.Schema = schema.Schema{
		Description: "Manages an Apple Developer Portal Services ID (Sign in with Apple) via web_session authentication.",
		Attributes: map[string]schema.Attribute{
			"id": schema.StringAttribute{
				Description: "Opaque Apple Developer Portal Services ID resource identifier.",
				Computed:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.UseStateForUnknown(),
				},
			},
			"identifier": schema.StringAttribute{
				Description: "Reverse-DNS Services ID identifier (for example, com.example.service).",
				Required:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.RequiresReplace(),
				},
			},
			"name": schema.StringAttribute{
				Description: "Human-readable name for the Services ID.",
				Required:    true,
			},
			"domains": schema.SetAttribute{
				Description: "Optional set of ASCII DNS hostnames configured for Sign in with Apple on this Services ID.",
				Optional:    true,
				ElementType: types.StringType,
			},
			"return_urls": schema.SetAttribute{
				Description: "Optional set of HTTPS return URLs configured for Sign in with Apple on this Services ID.",
				Optional:    true,
				ElementType: types.StringType,
			},
		},
	}
}

func (r *serviceIDResource) Configure(_ context.Context, req resource.ConfigureRequest, resp *resource.ConfigureResponse) {
	r.client = providerutil.ExtractClient(req.ProviderData, &resp.Diagnostics)
}

func (r *serviceIDResource) Create(ctx context.Context, req resource.CreateRequest, resp *resource.CreateResponse) {
	var plan serviceIDResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}

	domains, returnURLs, ok := extractServiceIDDomainSets(ctx, &plan, &resp.Diagnostics)
	if !ok {
		return
	}

	created, err := r.client.CreateServiceID(ctx, plan.Identifier.ValueString(), plan.Name.ValueString())
	if err != nil {
		resp.Diagnostics.AddError("Failed to create Services ID", err.Error())
		return
	}

	if !r.applyServiceIDDomains(ctx, created, domains, returnURLs, &resp.Diagnostics) {
		return
	}

	state, diags := serviceIDModelFromAPI(ctx, created, &plan, true)
	resp.Diagnostics.Append(diags...)
	if resp.Diagnostics.HasError() {
		return
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
}

func (r *serviceIDResource) Read(ctx context.Context, req resource.ReadRequest, resp *resource.ReadResponse) {
	var state serviceIDResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	svc, err := r.client.GetServiceID(ctx, state.ID.ValueString())
	if errors.Is(err, ascrunner.ErrNotFound) {
		resp.State.RemoveResource(ctx)
		return
	}
	if err != nil {
		resp.Diagnostics.AddError("Failed to read Services ID", err.Error())
		return
	}

	next, diags := serviceIDModelFromAPI(ctx, svc, &state, false)
	resp.Diagnostics.Append(diags...)
	if resp.Diagnostics.HasError() {
		return
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *serviceIDResource) Update(ctx context.Context, req resource.UpdateRequest, resp *resource.UpdateResponse) {
	var plan, state serviceIDResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	svc := &ascrunner.ServiceID{
		ID:         state.ID.ValueString(),
		Identifier: plan.Identifier.ValueString(),
		Name:       plan.Name.ValueString(),
	}

	if !r.applyServiceIDRename(ctx, svc, &plan, &state, &resp.Diagnostics) {
		return
	}

	domains, returnURLs, ok := extractServiceIDDomainSets(ctx, &plan, &resp.Diagnostics)
	if !ok {
		return
	}
	if serviceIDDomainsChanged(&plan, &state) && !r.applyServiceIDDomains(ctx, svc, domains, returnURLs, &resp.Diagnostics) {
		return
	}

	next, diags := serviceIDModelFromAPI(ctx, svc, &plan, true)
	resp.Diagnostics.Append(diags...)
	if resp.Diagnostics.HasError() {
		return
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func extractServiceIDDomainSets(
	ctx context.Context,
	model *serviceIDResourceModel,
	diags *diag.Diagnostics,
) (domains, returnURLs []string, ok bool) {
	domains, ok = providerutil.ExtractStringSet(ctx, model.Domains, diags)
	if !ok {
		return nil, nil, false
	}
	returnURLs, ok = providerutil.ExtractStringSet(ctx, model.ReturnURLs, diags)
	if !ok {
		return nil, nil, false
	}
	return domains, returnURLs, true
}

func serviceIDDomainsChanged(plan, state *serviceIDResourceModel) bool {
	return !plan.Domains.Equal(state.Domains) || !plan.ReturnURLs.Equal(state.ReturnURLs)
}

func (r *serviceIDResource) applyServiceIDRename(
	ctx context.Context,
	svc *ascrunner.ServiceID,
	plan, state *serviceIDResourceModel,
	diags *diag.Diagnostics,
) bool {
	if plan.Name.Equal(state.Name) {
		return true
	}
	renamed, err := r.client.RenameServiceID(ctx, svc.ID, plan.Name.ValueString())
	if err != nil {
		diags.AddError("Failed to rename Services ID", err.Error())
		return false
	}
	if renamed.Name != "" {
		svc.Name = renamed.Name
	}
	return true
}

func (r *serviceIDResource) applyServiceIDDomains(
	ctx context.Context,
	svc *ascrunner.ServiceID,
	domains, returnURLs []string,
	diags *diag.Diagnostics,
) bool {
	if len(domains) == 0 || len(returnURLs) == 0 {
		return true
	}
	updated, err := r.client.SetServiceIDDomains(ctx, svc.ID, domains, returnURLs)
	if err != nil {
		diags.AddError("Failed to configure Services ID domains", err.Error())
		return false
	}
	if len(updated.Domains) > 0 {
		svc.Domains = updated.Domains
	}
	if len(updated.ReturnURLs) > 0 {
		svc.ReturnURLs = updated.ReturnURLs
	}
	return true
}

func (r *serviceIDResource) Delete(ctx context.Context, req resource.DeleteRequest, resp *resource.DeleteResponse) {
	var state serviceIDResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	err := r.client.DeleteServiceID(ctx, state.ID.ValueString())
	if err != nil && !errors.Is(err, ascrunner.ErrNotFound) {
		resp.Diagnostics.AddError("Failed to delete Services ID", err.Error())
	}
}

func (r *serviceIDResource) ImportState(ctx context.Context, req resource.ImportStateRequest, resp *resource.ImportStateResponse) {
	resource.ImportStatePassthroughID(ctx, path.Root("id"), req, resp)
}

func serviceIDModelFromAPI(
	ctx context.Context,
	svc *ascrunner.ServiceID,
	fallback *serviceIDResourceModel,
	preserveFallbackWhenEmpty bool,
) (serviceIDResourceModel, diag.Diagnostics) {
	var diags diag.Diagnostics

	identifier := fallback.Identifier
	if svc.Identifier != "" {
		identifier = types.StringValue(svc.Identifier)
	}
	name := fallback.Name
	if svc.Name != "" {
		name = types.StringValue(svc.Name)
	}

	domainsSet, domDiags := optionalStringSet(ctx, svc.Domains, fallback.Domains, preserveFallbackWhenEmpty)
	diags.Append(domDiags...)
	returnURLsSet, urlDiags := optionalStringSet(ctx, svc.ReturnURLs, fallback.ReturnURLs, preserveFallbackWhenEmpty)
	diags.Append(urlDiags...)
	if diags.HasError() {
		return serviceIDResourceModel{}, diags
	}

	return serviceIDResourceModel{
		ID:         types.StringValue(svc.ID),
		Identifier: identifier,
		Name:       name,
		Domains:    domainsSet,
		ReturnURLs: returnURLsSet,
	}, diags
}

func optionalStringSet(
	ctx context.Context,
	values []string,
	fallback types.Set,
	preserveFallbackWhenEmpty bool,
) (types.Set, diag.Diagnostics) {
	if len(values) > 0 {
		sorted := slices.Clone(values)
		slices.Sort(sorted)
		return types.SetValueFrom(ctx, types.StringType, sorted)
	}
	if preserveFallbackWhenEmpty && !fallback.IsNull() && !fallback.IsUnknown() {
		return fallback, nil
	}
	if !fallback.IsNull() && !fallback.IsUnknown() && len(fallback.Elements()) == 0 {
		return types.SetValueFrom(ctx, types.StringType, []string{})
	}
	return types.SetNull(types.StringType), nil
}
