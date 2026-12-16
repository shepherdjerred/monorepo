package provider

import (
	"context"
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
	_ resource.Resource                = &appMetadataResource{}
	_ resource.ResourceWithConfigure   = &appMetadataResource{}
	_ resource.ResourceWithImportState = &appMetadataResource{}
)

type appMetadataResource struct {
	client *ascrunner.Client
}

type appMetadataResourceModel struct {
	ID              types.String `tfsdk:"id"`
	AppID           types.String `tfsdk:"app_id"`
	Locale          types.String `tfsdk:"locale"`
	PrimaryLocale   types.String `tfsdk:"primary_locale"`
	Description     types.String `tfsdk:"description"`
	Keywords        types.String `tfsdk:"keywords"`
	SupportURL      types.String `tfsdk:"support_url"`
	MarketingURL    types.String `tfsdk:"marketing_url"`
	PromotionalText types.String `tfsdk:"promotional_text"`
	WhatsNew        types.String `tfsdk:"whats_new"`
}

// NewAppMetadataResource returns an update-only resource managing App Store Connect app metadata.
func NewAppMetadataResource() resource.Resource {
	return &appMetadataResource{}
}

func (r *appMetadataResource) Metadata(_ context.Context, req resource.MetadataRequest, resp *resource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_app_metadata"
}

func (r *appMetadataResource) Schema(_ context.Context, _ resource.SchemaRequest, resp *resource.SchemaResponse) {
	resp.Schema = schema.Schema{
		Description: "Manages localized metadata and primary locale on an existing App Store Connect app without creating or deleting the app.",
		Attributes: map[string]schema.Attribute{
			"id": schema.StringAttribute{
				Description: "App Store Connect application identifier (equals app_id).",
				Computed:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.UseStateForUnknown(),
				},
			},
			"app_id": schema.StringAttribute{
				Description: "Existing App Store Connect application identifier.",
				Required:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.RequiresReplace(),
				},
			},
			"locale": schema.StringAttribute{
				Description: "BCP 47 locale identifier for localized App Store metadata (for example, en-US).",
				Required:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.RequiresReplace(),
				},
			},
			"primary_locale": schema.StringAttribute{
				Description: "Primary locale configured on the App Store Connect app record.",
				Optional:    true,
				Computed:    true,
			},
			"description": schema.StringAttribute{
				Description: "Localized App Store product description.",
				Optional:    true,
			},
			"keywords": schema.StringAttribute{
				Description: "Comma-separated App Store search keywords.",
				Optional:    true,
			},
			"support_url": schema.StringAttribute{
				Description: "Localized support URL for the app.",
				Optional:    true,
			},
			"marketing_url": schema.StringAttribute{
				Description: "Localized marketing URL for the app.",
				Optional:    true,
			},
			"promotional_text": schema.StringAttribute{
				Description: "Localized promotional text displayed above the app description.",
				Optional:    true,
			},
			"whats_new": schema.StringAttribute{
				Description: "Localized release notes describing changes in the current version.",
				Optional:    true,
			},
		},
	}
}

func (r *appMetadataResource) Configure(_ context.Context, req resource.ConfigureRequest, resp *resource.ConfigureResponse) {
	r.client = extractClient(req.ProviderData, &resp.Diagnostics)
}

func (r *appMetadataResource) Create(ctx context.Context, req resource.CreateRequest, resp *resource.CreateResponse) {
	var plan appMetadataResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}

	state, ok := r.applyAppMetadata(ctx, plan, &resp.Diagnostics)
	if !ok {
		return
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
}

func (r *appMetadataResource) Read(ctx context.Context, req resource.ReadRequest, resp *resource.ReadResponse) {
	var state appMetadataResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	app, err := r.client.GetApp(ctx, state.AppID.ValueString())
	if errors.Is(err, ascrunner.ErrNotFound) {
		resp.State.RemoveResource(ctx)
		return
	}
	if err != nil {
		resp.Diagnostics.AddError("Failed to read App Store Connect app", err.Error())
		return
	}

	meta, err := r.client.GetAppVersionMetadata(ctx, app.ID, state.Locale.ValueString())
	if errors.Is(err, ascrunner.ErrNotFound) {
		resp.State.RemoveResource(ctx)
		return
	}
	if err != nil {
		resp.Diagnostics.AddError("Failed to read App Store Connect version metadata", err.Error())
		return
	}

	next := appMetadataModelFromAPI(app, meta)
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *appMetadataResource) Update(ctx context.Context, req resource.UpdateRequest, resp *resource.UpdateResponse) {
	var plan appMetadataResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}

	state, ok := r.applyAppMetadata(ctx, plan, &resp.Diagnostics)
	if !ok {
		return
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
}

func (r *appMetadataResource) Delete(ctx context.Context, req resource.DeleteRequest, resp *resource.DeleteResponse) {
	var state appMetadataResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	resp.Diagnostics.AddWarning(
		"App Store Connect app not deleted",
		fmt.Sprintf(
			"App Store Connect apps are never deleted by Terraform; removing apple_app_metadata for app %q (locale %q) from Terraform state only.",
			state.AppID.ValueString(),
			state.Locale.ValueString(),
		),
	)
}

func (r *appMetadataResource) ImportState(ctx context.Context, req resource.ImportStateRequest, resp *resource.ImportStateResponse) {
	appID, locale, ok := strings.Cut(req.ID, "/")
	if !ok || appID == "" || locale == "" {
		resp.Diagnostics.AddError(
			"Invalid app metadata import ID",
			"Expected import ID format: <app_id>/<locale>.",
		)
		return
	}

	resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root("id"), appID)...)
	resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root("app_id"), appID)...)
	resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root("locale"), locale)...)
}

func (r *appMetadataResource) applyAppMetadata(
	ctx context.Context,
	plan appMetadataResourceModel,
	diags *diag.Diagnostics,
) (appMetadataResourceModel, bool) {
	appID := plan.AppID.ValueString()
	app, err := r.client.GetApp(ctx, appID)
	if err != nil {
		diags.AddError("Failed to verify App Store Connect app", err.Error())
		return appMetadataResourceModel{}, false
	}

	if shouldUpdatePrimaryLocale(plan.PrimaryLocale, app.PrimaryLocale) {
		updatedApp, updateErr := r.client.UpdateAppPrimaryLocale(ctx, appID, plan.PrimaryLocale.ValueString())
		if updateErr != nil {
			diags.AddError("Failed to update app primary locale", updateErr.Error())
			return appMetadataResourceModel{}, false
		}
		app = updatedApp
	}

	input := appVersionMetadataFromModel(plan)
	if hasAppVersionMetadataFields(input) {
		if editErr := r.client.EditAppVersionMetadata(ctx, appID, &input); editErr != nil {
			diags.AddError("Failed to update app version metadata", editErr.Error())
			return appMetadataResourceModel{}, false
		}
	}

	meta, err := r.client.GetAppVersionMetadata(ctx, appID, plan.Locale.ValueString())
	if err != nil {
		diags.AddError("Failed to read back app version metadata", err.Error())
		return appMetadataResourceModel{}, false
	}

	return appMetadataModelFromAPI(app, meta), true
}

func appVersionMetadataFromModel(m appMetadataResourceModel) ascrunner.AppVersionMetadata {
	return ascrunner.AppVersionMetadata{
		Locale:          m.Locale.ValueString(),
		Description:     m.Description.ValueString(),
		Keywords:        m.Keywords.ValueString(),
		SupportURL:      m.SupportURL.ValueString(),
		MarketingURL:    m.MarketingURL.ValueString(),
		PromotionalText: m.PromotionalText.ValueString(),
		WhatsNew:        m.WhatsNew.ValueString(),
	}
}

func shouldUpdatePrimaryLocale(planned types.String, current string) bool {
	if planned.IsNull() || planned.IsUnknown() {
		return false
	}
	next := planned.ValueString()
	return next != "" && next != current
}

func hasAppVersionMetadataFields(in ascrunner.AppVersionMetadata) bool {
	return in.Description != "" ||
		in.Keywords != "" ||
		in.SupportURL != "" ||
		in.MarketingURL != "" ||
		in.PromotionalText != "" ||
		in.WhatsNew != ""
}

func appMetadataModelFromAPI(app *ascrunner.App, meta *ascrunner.AppVersionMetadata) appMetadataResourceModel {
	return appMetadataResourceModel{
		ID:              types.StringValue(app.ID),
		AppID:           types.StringValue(app.ID),
		Locale:          types.StringValue(meta.Locale),
		PrimaryLocale:   stringValueOrNull(app.PrimaryLocale),
		Description:     stringValueOrNull(meta.Description),
		Keywords:        stringValueOrNull(meta.Keywords),
		SupportURL:      stringValueOrNull(meta.SupportURL),
		MarketingURL:    stringValueOrNull(meta.MarketingURL),
		PromotionalText: stringValueOrNull(meta.PromotionalText),
		WhatsNew:        stringValueOrNull(meta.WhatsNew),
	}
}
