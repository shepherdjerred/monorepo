// Package portalapps implements Terraform resources backed by Apple's
// web-session App Store Connect app, privacy, and review endpoints.
package portalapps

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"github.com/hashicorp/terraform-plugin-framework-validators/stringvalidator"
	"github.com/hashicorp/terraform-plugin-framework/diag"
	"github.com/hashicorp/terraform-plugin-framework/path"
	"github.com/hashicorp/terraform-plugin-framework/resource"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/booldefault"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/planmodifier"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/stringdefault"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/stringplanmodifier"
	"github.com/hashicorp/terraform-plugin-framework/schema/validator"
	"github.com/hashicorp/terraform-plugin-framework/types"

	"github.com/shepherdjerred/monorepo/packages/terraform-provider-apple/internal/ascrunner"
	"github.com/shepherdjerred/monorepo/packages/terraform-provider-apple/internal/providerutil"
)

var (
	_ resource.Resource                = &appResource{}
	_ resource.ResourceWithConfigure   = &appResource{}
	_ resource.ResourceWithImportState = &appResource{}
)

type appResource struct {
	client *ascrunner.Client
}

type appResourceModel struct {
	ID                    types.String `tfsdk:"id"`
	Name                  types.String `tfsdk:"name"`
	BundleID              types.String `tfsdk:"bundle_id"`
	SKU                   types.String `tfsdk:"sku"`
	Platform              types.String `tfsdk:"platform"`
	PrimaryLocale         types.String `tfsdk:"primary_locale"`
	Version               types.String `tfsdk:"version"`
	CompanyName           types.String `tfsdk:"company_name"`
	IOSAppOnMac           types.Bool   `tfsdk:"ios_app_on_mac"`
	IOSAppOnVisionPro     types.Bool   `tfsdk:"ios_app_on_vision_pro"`
	DistributionMethod    types.String `tfsdk:"distribution_method"`
	EducationDiscount     types.String `tfsdk:"education_discount"`
	TaxCategory           types.String `tfsdk:"tax_category"`
	TaxConditions         types.Set    `tfsdk:"tax_conditions"`
	MedicalDeviceDeclared types.Bool   `tfsdk:"medical_device_declared"`
	AllowDelete           types.Bool   `tfsdk:"allow_delete"`
}

// NewAppResource returns a resource managing an App Store Connect app via web session.
func NewAppResource() resource.Resource {
	return &appResource{}
}

func (r *appResource) Metadata(_ context.Context, req resource.MetadataRequest, resp *resource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_app"
}

func (r *appResource) Schema(_ context.Context, _ resource.SchemaRequest, resp *resource.SchemaResponse) {
	resp.Schema = schema.Schema{
		Description: "Manages an App Store Connect application and its web-session app settings (compatibility, distribution, tax category, and medical device declaration).",
		Attributes: map[string]schema.Attribute{
			"id": schema.StringAttribute{
				Description: "App Store Connect application identifier.",
				Computed:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.UseStateForUnknown(),
				},
			},
			"name": schema.StringAttribute{
				Description: "App display name in App Store Connect.",
				Required:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.RequiresReplace(),
				},
			},
			"bundle_id": schema.StringAttribute{
				Description: "Reverse-DNS bundle identifier (for example, com.example.app).",
				Required:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.RequiresReplace(),
				},
			},
			"sku": schema.StringAttribute{
				Description: "Unique SKU for the application.",
				Required:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.RequiresReplace(),
				},
			},
			"platform": schema.StringAttribute{
				Description: "App platform: IOS, MAC_OS, TV_OS, or UNIVERSAL (default: IOS).",
				Optional:    true,
				Computed:    true,
				Default:     stringdefault.StaticString("IOS"),
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.RequiresReplace(),
				},
				Validators: []validator.String{
					stringvalidator.OneOf("IOS", "MAC_OS", "TV_OS", "UNIVERSAL"),
				},
			},
			"primary_locale": schema.StringAttribute{
				Description: "Primary App Store locale (default: en-US).",
				Optional:    true,
				Computed:    true,
				Default:     stringdefault.StaticString("en-US"),
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.RequiresReplace(),
				},
			},
			"version": schema.StringAttribute{
				Description: "Initial App Store version string (default: 1.0).",
				Optional:    true,
				Computed:    true,
				Default:     stringdefault.StaticString("1.0"),
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.RequiresReplace(),
				},
			},
			"company_name": schema.StringAttribute{
				Description: "Optional company name associated with the app.",
				Optional:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.RequiresReplace(),
				},
			},
			"ios_app_on_mac": schema.BoolAttribute{
				Description: "Opt iPhone/iPad app into Apple silicon Mac App Store compatibility.",
				Optional:    true,
				Computed:    true,
			},
			"ios_app_on_vision_pro": schema.BoolAttribute{
				Description: "Opt iPhone/iPad app into Apple Vision Pro App Store compatibility.",
				Optional:    true,
				Computed:    true,
			},
			"distribution_method": schema.StringAttribute{
				Description: "App-level distribution method: public or private.",
				Optional:    true,
				Computed:    true,
				Validators: []validator.String{
					stringvalidator.OneOf("public", "private"),
				},
			},
			"education_discount": schema.StringAttribute{
				Description: "Education discount setting for public distribution: discounted or not-discounted.",
				Optional:    true,
				Computed:    true,
				Validators: []validator.String{
					stringvalidator.OneOf("discounted", "not-discounted"),
				},
			},
			"tax_category": schema.StringAttribute{
				Description: "App Store tax category resource ID.",
				Optional:    true,
				Computed:    true,
			},
			"tax_conditions": schema.SetAttribute{
				Description: "Optional set of compatible tax condition resource IDs for the selected tax category.",
				Optional:    true,
				ElementType: types.StringType,
			},
			"medical_device_declared": schema.BoolAttribute{
				Description: "Regulated medical device declaration (true for yes, false for no).",
				Optional:    true,
				Computed:    true,
			},
			"allow_delete": schema.BoolAttribute{
				Description: "When true, destroying this resource deletes the app in App Store Connect. Defaults to false (removes from Terraform state only).",
				Optional:    true,
				Computed:    true,
				Default:     booldefault.StaticBool(false),
			},
		},
	}
}

func (r *appResource) Configure(_ context.Context, req resource.ConfigureRequest, resp *resource.ConfigureResponse) {
	r.client = providerutil.ExtractClient(req.ProviderData, &resp.Diagnostics)
}

func (r *appResource) Create(ctx context.Context, req resource.CreateRequest, resp *resource.CreateResponse) {
	var plan appResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}

	input := ascrunner.PortalAppCreateInput{
		Name:          plan.Name.ValueString(),
		BundleID:      plan.BundleID.ValueString(),
		SKU:           plan.SKU.ValueString(),
		Platform:      plan.Platform.ValueString(),
		PrimaryLocale: plan.PrimaryLocale.ValueString(),
		Version:       plan.Version.ValueString(),
		CompanyName:   plan.CompanyName.ValueString(),
	}
	created, err := r.client.CreatePortalApp(ctx, &input)
	if err != nil {
		resp.Diagnostics.AddError("Failed to create App Store Connect app", err.Error())
		return
	}

	state := plan
	state.ID = types.StringValue(created.ID)

	if !r.applyCreateSettings(ctx, created.ID, &plan, &state, &resp.Diagnostics) {
		return
	}
	r.resolveUnknownSettings(ctx, created.ID, &state, &resp.Diagnostics)
	if resp.Diagnostics.HasError() {
		return
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
}

func (r *appResource) Read(ctx context.Context, req resource.ReadRequest, resp *resource.ReadResponse) {
	var state appResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	next := state
	if next.AllowDelete.IsNull() || next.AllowDelete.IsUnknown() {
		next.AllowDelete = types.BoolValue(false)
	}

	appID := state.ID.ValueString()
	foundCount, ok := r.readAllSettings(ctx, appID, &state, &next, &resp.Diagnostics)
	if !ok {
		return
	}
	if foundCount == 0 {
		resp.State.RemoveResource(ctx)
		return
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *appResource) Update(ctx context.Context, req resource.UpdateRequest, resp *resource.UpdateResponse) {
	var plan, state appResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	next := plan
	next.ID = state.ID
	appID := state.ID.ValueString()

	if !r.applyUpdatedSettings(ctx, appID, &plan, &state, &next, &resp.Diagnostics) {
		return
	}
	copyUnchangedUnknowns(&next, &state)
	r.resolveUnknownSettings(ctx, appID, &next, &resp.Diagnostics)
	if resp.Diagnostics.HasError() {
		return
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *appResource) Delete(ctx context.Context, req resource.DeleteRequest, resp *resource.DeleteResponse) {
	var state appResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	if !state.AllowDelete.ValueBool() {
		resp.Diagnostics.AddWarning(
			"App not deleted in App Store Connect",
			fmt.Sprintf(
				"allow_delete is false; removing apple_app %q (%s) from Terraform state without deleting the app in App Store Connect.",
				state.ID.ValueString(),
				state.BundleID.ValueString(),
			),
		)
		return
	}

	err := r.client.DeletePortalApp(
		ctx,
		state.ID.ValueString(),
		state.BundleID.ValueString(),
		state.Name.ValueString(),
	)
	if err != nil && !errors.Is(err, ascrunner.ErrNotFound) {
		resp.Diagnostics.AddError("Failed to delete App Store Connect app", err.Error())
	}
}

func (r *appResource) ImportState(ctx context.Context, req resource.ImportStateRequest, resp *resource.ImportStateResponse) {
	appID := strings.TrimSpace(req.ID)
	if appID == "" {
		resp.Diagnostics.AddError(
			"Invalid app import ID",
			"Expected import ID format: <app_id>.",
		)
		return
	}
	resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root("id"), appID)...)
}

func (r *appResource) applyCreateSettings(
	ctx context.Context,
	appID string,
	plan *appResourceModel,
	state *appResourceModel,
	diags *diag.Diagnostics,
) bool {
	if hasCompatibilityConfig(plan) && !r.applyCompatibility(ctx, appID, plan, state, diags) {
		return false
	}
	if hasDistributionConfig(plan) && !r.applyDistribution(ctx, appID, plan, nil, state, diags) {
		return false
	}
	if hasTaxConfig(plan) && !r.applyTaxCategory(ctx, appID, plan, nil, state, diags) {
		return false
	}
	if isKnownBool(plan.MedicalDeviceDeclared) && !r.applyMedicalDevice(ctx, appID, plan, state, diags) {
		return false
	}
	return true
}

func (r *appResource) applyUpdatedSettings(
	ctx context.Context,
	appID string,
	plan *appResourceModel,
	prior *appResourceModel,
	next *appResourceModel,
	diags *diag.Diagnostics,
) bool {
	if compatibilityChanged(plan, prior) && !r.applyCompatibility(ctx, appID, plan, next, diags) {
		return false
	}
	if distributionChanged(plan, prior) && !r.applyDistribution(ctx, appID, plan, prior, next, diags) {
		return false
	}
	if taxChanged(plan, prior) && !r.applyTaxCategory(ctx, appID, plan, prior, next, diags) {
		return false
	}
	if !plan.MedicalDeviceDeclared.Equal(prior.MedicalDeviceDeclared) && isKnownBool(plan.MedicalDeviceDeclared) {
		return r.applyMedicalDevice(ctx, appID, plan, next, diags)
	}
	return true
}

func hasCompatibilityConfig(m *appResourceModel) bool {
	return isKnownBool(m.IOSAppOnMac) || isKnownBool(m.IOSAppOnVisionPro)
}

func hasDistributionConfig(m *appResourceModel) bool {
	return isKnownString(m.DistributionMethod) || isKnownString(m.EducationDiscount)
}

func hasTaxConfig(m *appResourceModel) bool {
	return isKnownString(m.TaxCategory) || (!m.TaxConditions.IsNull() && !m.TaxConditions.IsUnknown())
}

func compatibilityChanged(plan, prior *appResourceModel) bool {
	changed := !plan.IOSAppOnMac.Equal(prior.IOSAppOnMac) || !plan.IOSAppOnVisionPro.Equal(prior.IOSAppOnVisionPro)
	return changed && hasCompatibilityConfig(plan)
}

func distributionChanged(plan, prior *appResourceModel) bool {
	changed := !plan.DistributionMethod.Equal(prior.DistributionMethod) || !plan.EducationDiscount.Equal(prior.EducationDiscount)
	return changed && hasDistributionConfig(plan)
}

func taxChanged(plan, prior *appResourceModel) bool {
	changed := !plan.TaxCategory.Equal(prior.TaxCategory) || !plan.TaxConditions.Equal(prior.TaxConditions)
	return changed && hasTaxConfig(plan)
}

func (r *appResource) applyCompatibility(
	ctx context.Context,
	appID string,
	plan *appResourceModel,
	dst *appResourceModel,
	diags *diag.Diagnostics,
) bool {
	in := ascrunner.AppCompatibility{}
	if isKnownBool(plan.IOSAppOnMac) {
		v := plan.IOSAppOnMac.ValueBool()
		in.IOSAppOnMac = &v
	}
	if isKnownBool(plan.IOSAppOnVisionPro) {
		v := plan.IOSAppOnVisionPro.ValueBool()
		in.IOSAppOnVisionPro = &v
	}
	res, err := r.client.EditAppCompatibility(ctx, appID, &in)
	if err != nil {
		diags.AddError("Failed to update app compatibility settings", err.Error())
		return false
	}
	applyCompatibilityResult(res, plan, dst)
	return true
}

func applyCompatibilityResult(res *ascrunner.AppCompatibility, plan, dst *appResourceModel) {
	if res == nil {
		return
	}
	if res.IOSAppOnMac != nil {
		dst.IOSAppOnMac = types.BoolValue(*res.IOSAppOnMac)
	} else if isKnownBool(plan.IOSAppOnMac) {
		dst.IOSAppOnMac = plan.IOSAppOnMac
	}
	if res.IOSAppOnVisionPro != nil {
		dst.IOSAppOnVisionPro = types.BoolValue(*res.IOSAppOnVisionPro)
	} else if isKnownBool(plan.IOSAppOnVisionPro) {
		dst.IOSAppOnVisionPro = plan.IOSAppOnVisionPro
	}
}

func (r *appResource) applyDistribution(
	ctx context.Context,
	appID string,
	plan *appResourceModel,
	prior *appResourceModel,
	dst *appResourceModel,
	diags *diag.Diagnostics,
) bool {
	method := resolveDesiredDistributionMethod(plan, prior)
	eduDiscount := ""
	if isKnownString(plan.EducationDiscount) && method != "private" {
		eduDiscount = plan.EducationDiscount.ValueString()
	}

	res, err := r.client.SetAppDistribution(ctx, appID, method, eduDiscount)
	if err != nil {
		diags.AddError("Failed to update app distribution settings", err.Error())
		return false
	}
	applyDistributionResult(res, method, eduDiscount, dst)
	return true
}

func resolveDesiredDistributionMethod(plan, prior *appResourceModel) string {
	if isKnownString(plan.DistributionMethod) {
		return plan.DistributionMethod.ValueString()
	}
	if prior != nil && isKnownString(prior.DistributionMethod) {
		return prior.DistributionMethod.ValueString()
	}
	return "public"
}

func applyDistributionResult(res *ascrunner.AppDistribution, method, eduDiscount string, dst *appResourceModel) {
	if res != nil && res.Method != "" {
		dst.DistributionMethod = types.StringValue(res.Method)
	} else {
		dst.DistributionMethod = types.StringValue(method)
	}
	switch {
	case res != nil && res.EducationDiscount != "":
		dst.EducationDiscount = types.StringValue(res.EducationDiscount)
	case eduDiscount != "":
		dst.EducationDiscount = types.StringValue(eduDiscount)
	case method == "private":
		dst.EducationDiscount = types.StringNull()
	}
}

func (r *appResource) applyTaxCategory(
	ctx context.Context,
	appID string,
	plan *appResourceModel,
	prior *appResourceModel,
	dst *appResourceModel,
	diags *diag.Diagnostics,
) bool {
	categoryID := ""
	if isKnownString(plan.TaxCategory) {
		categoryID = plan.TaxCategory.ValueString()
	} else if prior != nil && isKnownString(prior.TaxCategory) {
		categoryID = prior.TaxCategory.ValueString()
	}
	if categoryID == "" {
		diags.AddAttributeError(
			path.Root("tax_category"),
			"Missing tax_category",
			"tax_category must be set when configuring tax_conditions.",
		)
		return false
	}

	conditions, ok := providerutil.ExtractStringSet(ctx, plan.TaxConditions, diags)
	if !ok {
		return false
	}
	res, err := r.client.SetAppTaxCategory(ctx, appID, categoryID, conditions)
	if err != nil {
		diags.AddError("Failed to update app tax category", err.Error())
		return false
	}
	resolvedCat := resolvedTaxCategoryID(res)
	if resolvedCat == "" {
		resolvedCat = categoryID
	}
	dst.TaxCategory = types.StringValue(resolvedCat)
	dst.TaxConditions = plan.TaxConditions
	return true
}

func (r *appResource) applyMedicalDevice(
	ctx context.Context,
	appID string,
	plan *appResourceModel,
	dst *appResourceModel,
	diags *diag.Diagnostics,
) bool {
	desired := plan.MedicalDeviceDeclared.ValueBool()
	res, err := r.client.SetAppMedicalDevice(ctx, appID, desired)
	if err != nil {
		diags.AddError("Failed to update app medical device declaration", err.Error())
		return false
	}
	if res != nil && res.Declared != nil {
		dst.MedicalDeviceDeclared = types.BoolValue(*res.Declared)
	} else {
		dst.MedicalDeviceDeclared = types.BoolValue(desired)
	}
	return true
}

func (r *appResource) readAllSettings(
	ctx context.Context,
	appID string,
	prior *appResourceModel,
	next *appResourceModel,
	diags *diag.Diagnostics,
) (int, bool) {
	found := 0

	if ok, err := r.readCompatibility(ctx, appID, next); err != nil {
		diags.AddError("Failed to read app compatibility settings", err.Error())
		return 0, false
	} else if ok {
		found++
	}

	if ok, err := r.readDistribution(ctx, appID, next); err != nil {
		diags.AddError("Failed to read app distribution settings", err.Error())
		return 0, false
	} else if ok {
		found++
	}

	if ok, err := r.readTaxCategory(ctx, appID, prior, next, diags); err != nil {
		diags.AddError("Failed to read app tax category", err.Error())
		return 0, false
	} else if diags.HasError() {
		return 0, false
	} else if ok {
		found++
	}

	if ok, err := r.readMedicalDevice(ctx, appID, next); err != nil {
		diags.AddError("Failed to read app medical device declaration", err.Error())
		return 0, false
	} else if ok {
		found++
	}

	return found, true
}

func (r *appResource) resolveUnknownSettings(
	ctx context.Context,
	appID string,
	state *appResourceModel,
	diags *diag.Diagnostics,
) {
	if !r.resolveUnknownCompatAndDist(ctx, appID, state, diags) {
		return
	}
	if !r.resolveUnknownTaxAndMedical(ctx, appID, state, diags) {
		return
	}
	clearRemainingUnknowns(state)
}

func (r *appResource) resolveUnknownCompatAndDist(
	ctx context.Context,
	appID string,
	state *appResourceModel,
	diags *diag.Diagnostics,
) bool {
	if state.IOSAppOnMac.IsUnknown() || state.IOSAppOnVisionPro.IsUnknown() {
		fetched := *state
		if _, err := r.readCompatibility(ctx, appID, &fetched); err != nil {
			diags.AddError("Failed to read back app compatibility settings", err.Error())
			return false
		}
		fillUnknownBool(&state.IOSAppOnMac, fetched.IOSAppOnMac)
		fillUnknownBool(&state.IOSAppOnVisionPro, fetched.IOSAppOnVisionPro)
	}
	if state.DistributionMethod.IsUnknown() || state.EducationDiscount.IsUnknown() {
		fetched := *state
		if _, err := r.readDistribution(ctx, appID, &fetched); err != nil {
			diags.AddError("Failed to read back app distribution settings", err.Error())
			return false
		}
		fillUnknownString(&state.DistributionMethod, fetched.DistributionMethod)
		fillUnknownString(&state.EducationDiscount, fetched.EducationDiscount)
	}
	return true
}

func (r *appResource) resolveUnknownTaxAndMedical(
	ctx context.Context,
	appID string,
	state *appResourceModel,
	diags *diag.Diagnostics,
) bool {
	if state.TaxCategory.IsUnknown() {
		fetched := *state
		if _, err := r.readTaxCategory(ctx, appID, state, &fetched, diags); err != nil {
			diags.AddError("Failed to read back app tax category", err.Error())
			return false
		}
		fillUnknownString(&state.TaxCategory, fetched.TaxCategory)
	}
	if state.MedicalDeviceDeclared.IsUnknown() {
		fetched := *state
		if _, err := r.readMedicalDevice(ctx, appID, &fetched); err != nil {
			diags.AddError("Failed to read back app medical device declaration", err.Error())
			return false
		}
		fillUnknownBool(&state.MedicalDeviceDeclared, fetched.MedicalDeviceDeclared)
	}
	return true
}

func fillUnknownBool(dst *types.Bool, src types.Bool) {
	if dst.IsUnknown() && !src.IsUnknown() {
		*dst = src
	}
}

func fillUnknownString(dst *types.String, src types.String) {
	if dst.IsUnknown() && !src.IsUnknown() {
		*dst = src
	}
}

func (r *appResource) readCompatibility(ctx context.Context, appID string, dst *appResourceModel) (bool, error) {
	compat, err := r.client.GetAppCompatibility(ctx, appID)
	if errors.Is(err, ascrunner.ErrNotFound) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("get app compatibility: %w", err)
	}
	dst.IOSAppOnMac = boolPointerValue(compat.IOSAppOnMac)
	dst.IOSAppOnVisionPro = boolPointerValue(compat.IOSAppOnVisionPro)
	return true, nil
}

func (r *appResource) readDistribution(ctx context.Context, appID string, dst *appResourceModel) (bool, error) {
	dist, err := r.client.GetAppDistribution(ctx, appID)
	if errors.Is(err, ascrunner.ErrNotFound) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("get app distribution: %w", err)
	}
	dst.DistributionMethod = providerutil.StringValueOrNull(dist.Method)
	dst.EducationDiscount = providerutil.StringValueOrNull(dist.EducationDiscount)
	return true, nil
}

func (r *appResource) readTaxCategory(
	ctx context.Context,
	appID string,
	prior *appResourceModel,
	dst *appResourceModel,
	diags *diag.Diagnostics,
) (bool, error) {
	tax, err := r.client.GetAppTaxCategory(ctx, appID)
	if errors.Is(err, ascrunner.ErrNotFound) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("get app tax category: %w", err)
	}

	dst.TaxCategory = providerutil.StringValueOrNull(resolvedTaxCategoryID(tax))
	switch {
	case len(tax.ConditionIDs) > 0:
		setVal, setDiags := types.SetValueFrom(ctx, types.StringType, tax.ConditionIDs)
		diags.Append(setDiags...)
		dst.TaxConditions = setVal
	case prior != nil && !prior.TaxConditions.IsNull() && !prior.TaxConditions.IsUnknown():
		dst.TaxConditions = types.SetValueMust(types.StringType, nil)
	default:
		dst.TaxConditions = types.SetNull(types.StringType)
	}
	return true, nil
}

func (r *appResource) readMedicalDevice(ctx context.Context, appID string, dst *appResourceModel) (bool, error) {
	med, err := r.client.GetAppMedicalDevice(ctx, appID)
	if errors.Is(err, ascrunner.ErrNotFound) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("get app medical device: %w", err)
	}
	dst.MedicalDeviceDeclared = boolPointerValue(med.Declared)
	return true, nil
}

func resolvedTaxCategoryID(tax *ascrunner.AppTaxCategory) string {
	if tax == nil {
		return ""
	}
	if tax.CategoryID != "" {
		return tax.CategoryID
	}
	return tax.EffectiveCategoryID
}

func copyUnchangedUnknowns(dst, prior *appResourceModel) {
	if dst.IOSAppOnMac.IsUnknown() {
		dst.IOSAppOnMac = prior.IOSAppOnMac
	}
	if dst.IOSAppOnVisionPro.IsUnknown() {
		dst.IOSAppOnVisionPro = prior.IOSAppOnVisionPro
	}
	if dst.DistributionMethod.IsUnknown() {
		dst.DistributionMethod = prior.DistributionMethod
	}
	if dst.EducationDiscount.IsUnknown() {
		dst.EducationDiscount = prior.EducationDiscount
	}
	if dst.TaxCategory.IsUnknown() {
		dst.TaxCategory = prior.TaxCategory
	}
	if dst.MedicalDeviceDeclared.IsUnknown() {
		dst.MedicalDeviceDeclared = prior.MedicalDeviceDeclared
	}
}

func clearRemainingUnknowns(dst *appResourceModel) {
	if dst.IOSAppOnMac.IsUnknown() {
		dst.IOSAppOnMac = types.BoolNull()
	}
	if dst.IOSAppOnVisionPro.IsUnknown() {
		dst.IOSAppOnVisionPro = types.BoolNull()
	}
	if dst.DistributionMethod.IsUnknown() {
		dst.DistributionMethod = types.StringNull()
	}
	if dst.EducationDiscount.IsUnknown() {
		dst.EducationDiscount = types.StringNull()
	}
	if dst.TaxCategory.IsUnknown() {
		dst.TaxCategory = types.StringNull()
	}
	if dst.MedicalDeviceDeclared.IsUnknown() {
		dst.MedicalDeviceDeclared = types.BoolNull()
	}
}

func boolPointerValue(b *bool) types.Bool {
	if b == nil {
		return types.BoolNull()
	}
	return types.BoolValue(*b)
}

func isKnownBool(b types.Bool) bool {
	return !b.IsNull() && !b.IsUnknown()
}

func isKnownString(s types.String) bool {
	return !s.IsNull() && !s.IsUnknown()
}
