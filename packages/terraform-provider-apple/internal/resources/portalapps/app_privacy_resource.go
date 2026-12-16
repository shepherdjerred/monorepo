package portalapps

import (
	"context"
	"errors"
	"fmt"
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
	"github.com/shepherdjerred/monorepo/packages/terraform-provider-apple/internal/providerutil"
)

var (
	_ resource.Resource                = &appPrivacyResource{}
	_ resource.ResourceWithConfigure   = &appPrivacyResource{}
	_ resource.ResourceWithImportState = &appPrivacyResource{}
)

type appPrivacyResource struct {
	client *ascrunner.Client
}

type appPrivacyResourceModel struct {
	ID              types.String `tfsdk:"id"`
	AppID           types.String `tfsdk:"app_id"`
	DeclarationJSON types.String `tfsdk:"declaration_json"`
	AllowDeletes    types.Bool   `tfsdk:"allow_deletes"`
	Publish         types.Bool   `tfsdk:"publish"`
	Published       types.Bool   `tfsdk:"published"`
}

// NewAppPrivacyResource returns a resource managing an app's App Store privacy declaration via web session.
func NewAppPrivacyResource() resource.Resource {
	return &appPrivacyResource{}
}

func (r *appPrivacyResource) Metadata(_ context.Context, req resource.MetadataRequest, resp *resource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_app_privacy"
}

func (r *appPrivacyResource) Schema(_ context.Context, _ resource.SchemaRequest, resp *resource.SchemaResponse) {
	resp.Schema = schema.Schema{
		Description: "Manages an App Store Connect app privacy declaration (App Privacy nutrition labels) via Apple web-session endpoints.",
		Attributes: map[string]schema.Attribute{
			"id": schema.StringAttribute{
				Description: "App Store Connect application identifier (equals app_id).",
				Computed:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.UseStateForUnknown(),
				},
			},
			"app_id": schema.StringAttribute{
				Description: "App Store Connect application identifier owning the privacy declaration.",
				Required:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.RequiresReplace(),
				},
			},
			"declaration_json": schema.StringAttribute{
				Description: `Canonical JSON string matching the asc web privacy schema ({"schemaVersion":1,"dataUsages":[...]}).`,
				Required:    true,
			},
			"allow_deletes": schema.BoolAttribute{
				Description: "Whether applying the privacy declaration is allowed to delete remote data usages absent from declaration_json (default: true).",
				Optional:    true,
				Computed:    true,
				Default:     booldefault.StaticBool(true),
			},
			"publish": schema.BoolAttribute{
				Description: "When true, explicitly publishes the app privacy declaration after applying changes (default: false).",
				Optional:    true,
				Computed:    true,
				Default:     booldefault.StaticBool(false),
			},
			"published": schema.BoolAttribute{
				Description: "Whether the app privacy declaration is currently published in App Store Connect.",
				Computed:    true,
			},
		},
	}
}

func (r *appPrivacyResource) Configure(_ context.Context, req resource.ConfigureRequest, resp *resource.ConfigureResponse) {
	r.client = providerutil.ExtractClient(req.ProviderData, &resp.Diagnostics)
}

func (r *appPrivacyResource) Create(ctx context.Context, req resource.CreateRequest, resp *resource.CreateResponse) {
	var plan appPrivacyResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}

	next, ok := r.applyPrivacy(ctx, &plan, &resp.Diagnostics)
	if !ok {
		return
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *appPrivacyResource) Read(ctx context.Context, req resource.ReadRequest, resp *resource.ReadResponse) {
	var state appPrivacyResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	appID := state.AppID.ValueString()
	if appID == "" {
		appID = state.ID.ValueString()
	}

	pulled, err := r.client.PullAppPrivacy(ctx, appID)
	if errors.Is(err, ascrunner.ErrNotFound) {
		resp.State.RemoveResource(ctx)
		return
	}
	if err != nil {
		resp.Diagnostics.AddError("Failed to read app privacy declaration", err.Error())
		return
	}

	declaration, err := resolvePrivacyDeclarationJSON(state.DeclarationJSON, pulled.DeclarationJSON)
	if err != nil {
		resp.Diagnostics.AddError("Failed to canonicalize pulled privacy declaration JSON", err.Error())
		return
	}

	next := appPrivacyResourceModel{
		ID:              types.StringValue(appID),
		AppID:           types.StringValue(appID),
		DeclarationJSON: declaration,
		AllowDeletes:    defaultBoolIfNull(state.AllowDeletes, true),
		Publish:         defaultBoolIfNull(state.Publish, false),
		Published:       resolvePublishedState(pulled.Published, state.Published),
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *appPrivacyResource) Update(ctx context.Context, req resource.UpdateRequest, resp *resource.UpdateResponse) {
	var plan appPrivacyResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}

	next, ok := r.applyPrivacy(ctx, &plan, &resp.Diagnostics)
	if !ok {
		return
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *appPrivacyResource) Delete(ctx context.Context, req resource.DeleteRequest, resp *resource.DeleteResponse) {
	var state appPrivacyResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	resp.Diagnostics.AddWarning(
		"App privacy declaration not deleted",
		fmt.Sprintf(
			"App Store Connect privacy declarations are per-app singletons and cannot be deleted; removing apple_app_privacy for app %q from Terraform state only.",
			state.AppID.ValueString(),
		),
	)
}

func (r *appPrivacyResource) ImportState(ctx context.Context, req resource.ImportStateRequest, resp *resource.ImportStateResponse) {
	appID := strings.TrimSpace(req.ID)
	if appID == "" {
		resp.Diagnostics.AddError(
			"Invalid app privacy import ID",
			"Expected import ID format: <app_id>.",
		)
		return
	}

	resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root("id"), appID)...)
	resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root("app_id"), appID)...)
}

func (r *appPrivacyResource) applyPrivacy(
	ctx context.Context,
	plan *appPrivacyResourceModel,
	diags *diag.Diagnostics,
) (appPrivacyResourceModel, bool) {
	canonical, err := canonicalPrivacyJSON(plan.DeclarationJSON.ValueString())
	if err != nil {
		diags.AddAttributeError(path.Root("declaration_json"), "Invalid privacy declaration JSON", err.Error())
		return appPrivacyResourceModel{}, false
	}

	appID := plan.AppID.ValueString()
	applyRes, err := r.client.ApplyAppPrivacy(ctx, appID, canonical, plan.AllowDeletes.ValueBool())
	if err != nil {
		diags.AddError("Failed to apply app privacy declaration", err.Error())
		return appPrivacyResourceModel{}, false
	}

	published := false
	if applyRes != nil && applyRes.Published != nil {
		published = *applyRes.Published
	}

	if plan.Publish.ValueBool() {
		pubRes, pubErr := r.client.PublishAppPrivacy(ctx, appID)
		if pubErr != nil {
			diags.AddError("Failed to publish app privacy declaration", pubErr.Error())
			return appPrivacyResourceModel{}, false
		}
		if pubRes != nil && pubRes.Published != nil {
			published = *pubRes.Published
		} else {
			published = true
		}
	}

	return appPrivacyResourceModel{
		ID:              types.StringValue(appID),
		AppID:           plan.AppID,
		DeclarationJSON: plan.DeclarationJSON,
		AllowDeletes:    plan.AllowDeletes,
		Publish:         plan.Publish,
		Published:       types.BoolValue(published),
	}, true
}

func canonicalPrivacyJSON(raw string) (string, error) {
	canonical, err := providerutil.CanonicalJSON(raw)
	if err != nil {
		return "", fmt.Errorf("canonicalize privacy declaration JSON: %w", err)
	}
	if canonical == "" {
		return "", errors.New("privacy declaration JSON must not be empty")
	}
	return canonical, nil
}

func resolvePrivacyDeclarationJSON(prior types.String, pulledRaw string) (types.String, error) {
	pulledCanon, err := canonicalPrivacyJSON(pulledRaw)
	if err != nil {
		return types.StringNull(), err
	}
	if !prior.IsNull() && !prior.IsUnknown() {
		priorCanon, priorErr := providerutil.CanonicalJSON(prior.ValueString())
		if priorErr == nil && priorCanon == pulledCanon {
			return prior, nil
		}
	}
	return types.StringValue(pulledCanon), nil
}

func defaultBoolIfNull(val types.Bool, fallback bool) types.Bool {
	if val.IsNull() || val.IsUnknown() {
		return types.BoolValue(fallback)
	}
	return val
}

func resolvePublishedState(remote *bool, prior types.Bool) types.Bool {
	if remote != nil {
		return types.BoolValue(*remote)
	}
	if !prior.IsNull() && !prior.IsUnknown() {
		return prior
	}
	return types.BoolValue(false)
}
