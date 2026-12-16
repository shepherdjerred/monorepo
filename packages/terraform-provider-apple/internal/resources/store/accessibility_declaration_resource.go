package store

import (
	"context"
	"errors"
	"strings"

	"github.com/hashicorp/terraform-plugin-framework-validators/stringvalidator"
	"github.com/hashicorp/terraform-plugin-framework/path"
	"github.com/hashicorp/terraform-plugin-framework/resource"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/planmodifier"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/stringplanmodifier"
	"github.com/hashicorp/terraform-plugin-framework/schema/validator"
	"github.com/hashicorp/terraform-plugin-framework/types"

	"github.com/shepherdjerred/monorepo/packages/terraform-provider-apple/internal/ascrunner"
	"github.com/shepherdjerred/monorepo/packages/terraform-provider-apple/internal/providerutil"
)

var (
	_ resource.Resource                = &accessibilityDeclarationResource{}
	_ resource.ResourceWithConfigure   = &accessibilityDeclarationResource{}
	_ resource.ResourceWithImportState = &accessibilityDeclarationResource{}
)

type accessibilityDeclarationResource struct {
	client *ascrunner.Client
}

type accessibilityDeclarationResourceModel struct {
	ID                                     types.String `tfsdk:"id"`
	AppID                                  types.String `tfsdk:"app_id"`
	DeviceFamily                           types.String `tfsdk:"device_family"`
	Publish                                types.Bool   `tfsdk:"publish"`
	SupportsAudioDescriptions              types.Bool   `tfsdk:"supports_audio_descriptions"`
	SupportsCaptions                       types.Bool   `tfsdk:"supports_captions"`
	SupportsDarkInterface                  types.Bool   `tfsdk:"supports_dark_interface"`
	SupportsDifferentiateWithoutColorAlone types.Bool   `tfsdk:"supports_differentiate_without_color_alone"`
	SupportsLargerText                     types.Bool   `tfsdk:"supports_larger_text"`
	SupportsReducedMotion                  types.Bool   `tfsdk:"supports_reduced_motion"`
	SupportsSufficientContrast             types.Bool   `tfsdk:"supports_sufficient_contrast"`
	SupportsVoiceControl                   types.Bool   `tfsdk:"supports_voice_control"`
	SupportsVoiceover                      types.Bool   `tfsdk:"supports_voiceover"`
	State                                  types.String `tfsdk:"state"`
}

// NewAccessibilityDeclarationResource returns a resource managing an App Store accessibility declaration.
func NewAccessibilityDeclarationResource() resource.Resource {
	return &accessibilityDeclarationResource{}
}

func (r *accessibilityDeclarationResource) Metadata(_ context.Context, req resource.MetadataRequest, resp *resource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_accessibility_declaration"
}

func (r *accessibilityDeclarationResource) Schema(_ context.Context, _ resource.SchemaRequest, resp *resource.SchemaResponse) {
	resp.Schema = schema.Schema{
		Description: "Manages an App Store Connect accessibility declaration for an app and device family.",
		Attributes: map[string]schema.Attribute{
			"id": schema.StringAttribute{
				Description: "Opaque App Store Connect accessibility declaration identifier.",
				Computed:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.UseStateForUnknown(),
				},
			},
			"app_id": schema.StringAttribute{
				Description: "App Store Connect application identifier owning this accessibility declaration.",
				Required:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.RequiresReplace(),
				},
			},
			"device_family": schema.StringAttribute{
				Description: "Target Apple device family: IPHONE, IPAD, APPLE_TV, APPLE_WATCH, MAC, or VISION.",
				Required:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.RequiresReplace(),
				},
				Validators: []validator.String{
					stringvalidator.OneOf("IPHONE", "IPAD", "APPLE_TV", "APPLE_WATCH", "MAC", "VISION"),
				},
			},
			"publish": schema.BoolAttribute{
				Description: "Whether to publish the accessibility declaration to the App Store.",
				Optional:    true,
				Computed:    true,
			},
			"supports_audio_descriptions": schema.BoolAttribute{
				Description: "Whether the app supports audio descriptions.",
				Optional:    true,
				Computed:    true,
			},
			"supports_captions": schema.BoolAttribute{
				Description: "Whether the app supports captions.",
				Optional:    true,
				Computed:    true,
			},
			"supports_dark_interface": schema.BoolAttribute{
				Description: "Whether the app supports Dark Interface.",
				Optional:    true,
				Computed:    true,
			},
			"supports_differentiate_without_color_alone": schema.BoolAttribute{
				Description: "Whether the app supports Differentiate Without Color Alone.",
				Optional:    true,
				Computed:    true,
			},
			"supports_larger_text": schema.BoolAttribute{
				Description: "Whether the app supports Larger Text.",
				Optional:    true,
				Computed:    true,
			},
			"supports_reduced_motion": schema.BoolAttribute{
				Description: "Whether the app supports Reduced Motion.",
				Optional:    true,
				Computed:    true,
			},
			"supports_sufficient_contrast": schema.BoolAttribute{
				Description: "Whether the app supports Sufficient Contrast.",
				Optional:    true,
				Computed:    true,
			},
			"supports_voice_control": schema.BoolAttribute{
				Description: "Whether the app supports Voice Control.",
				Optional:    true,
				Computed:    true,
			},
			"supports_voiceover": schema.BoolAttribute{
				Description: "Whether the app supports VoiceOver.",
				Optional:    true,
				Computed:    true,
			},
			"state": schema.StringAttribute{
				Description: "Publication state returned by App Store Connect (for example, DRAFT or PUBLISHED).",
				Computed:    true,
			},
		},
	}
}

func (r *accessibilityDeclarationResource) Configure(_ context.Context, req resource.ConfigureRequest, resp *resource.ConfigureResponse) {
	r.client = providerutil.ExtractClient(req.ProviderData, &resp.Diagnostics)
}

func (r *accessibilityDeclarationResource) Create(ctx context.Context, req resource.CreateRequest, resp *resource.CreateResponse) {
	var plan accessibilityDeclarationResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}

	input := accessibilityInputFromModel(&plan)
	created, err := r.client.CreateAccessibilityDeclaration(ctx, &input)
	if err != nil {
		resp.Diagnostics.AddError("Failed to create accessibility declaration", err.Error())
		return
	}

	if !plan.Publish.IsNull() && !plan.Publish.IsUnknown() && plan.Publish.ValueBool() {
		publish := true
		published, pubErr := r.client.UpdateAccessibilityDeclaration(ctx, created.ID, &ascrunner.AccessibilityDeclarationInput{
			Publish: &publish,
		})
		if pubErr != nil {
			resp.Diagnostics.AddError("Failed to publish accessibility declaration", pubErr.Error())
			return
		}
		created = published
	}

	state := accessibilityModelFromAPI(&plan, created)
	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
}

func (r *accessibilityDeclarationResource) Read(ctx context.Context, req resource.ReadRequest, resp *resource.ReadResponse) {
	var state accessibilityDeclarationResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	decl, err := r.client.GetAccessibilityDeclaration(ctx, state.ID.ValueString())
	if errors.Is(err, ascrunner.ErrNotFound) {
		resp.State.RemoveResource(ctx)
		return
	}
	if err != nil {
		resp.Diagnostics.AddError("Failed to read accessibility declaration", err.Error())
		return
	}

	next := accessibilityModelFromAPI(&state, decl)
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *accessibilityDeclarationResource) Update(ctx context.Context, req resource.UpdateRequest, resp *resource.UpdateResponse) {
	var plan, state accessibilityDeclarationResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	input := accessibilityInputFromModel(&plan)
	updated, err := r.client.UpdateAccessibilityDeclaration(ctx, state.ID.ValueString(), &input)
	if err != nil {
		resp.Diagnostics.AddError("Failed to update accessibility declaration", err.Error())
		return
	}

	next := accessibilityModelFromAPI(&plan, updated)
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *accessibilityDeclarationResource) Delete(ctx context.Context, req resource.DeleteRequest, resp *resource.DeleteResponse) {
	var state accessibilityDeclarationResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	err := r.client.DeleteAccessibilityDeclaration(ctx, state.ID.ValueString())
	if err != nil && !errors.Is(err, ascrunner.ErrNotFound) {
		resp.Diagnostics.AddError("Failed to delete accessibility declaration", err.Error())
	}
}

func (r *accessibilityDeclarationResource) ImportState(ctx context.Context, req resource.ImportStateRequest, resp *resource.ImportStateResponse) {
	id := strings.TrimSpace(req.ID)
	if id == "" {
		resp.Diagnostics.AddError(
			"Invalid accessibility declaration import ID",
			"Expected import ID format: <id>.",
		)
		return
	}

	resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root("id"), id)...)
}

func optionalBoolPtr(attr types.Bool) *bool {
	if attr.IsNull() || attr.IsUnknown() {
		return nil
	}
	v := attr.ValueBool()
	return &v
}

func boolValueFromPtr(ptr *bool, fallback types.Bool) types.Bool {
	if ptr != nil {
		return types.BoolValue(*ptr)
	}
	if !fallback.IsNull() && !fallback.IsUnknown() {
		return fallback
	}
	return types.BoolNull()
}

func accessibilityInputFromModel(m *accessibilityDeclarationResourceModel) ascrunner.AccessibilityDeclarationInput {
	return ascrunner.AccessibilityDeclarationInput{
		AppID:                                  m.AppID.ValueString(),
		DeviceFamily:                           m.DeviceFamily.ValueString(),
		Publish:                                optionalBoolPtr(m.Publish),
		SupportsAudioDescriptions:              optionalBoolPtr(m.SupportsAudioDescriptions),
		SupportsCaptions:                       optionalBoolPtr(m.SupportsCaptions),
		SupportsDarkInterface:                  optionalBoolPtr(m.SupportsDarkInterface),
		SupportsDifferentiateWithoutColorAlone: optionalBoolPtr(m.SupportsDifferentiateWithoutColorAlone),
		SupportsLargerText:                     optionalBoolPtr(m.SupportsLargerText),
		SupportsReducedMotion:                  optionalBoolPtr(m.SupportsReducedMotion),
		SupportsSufficientContrast:             optionalBoolPtr(m.SupportsSufficientContrast),
		SupportsVoiceControl:                   optionalBoolPtr(m.SupportsVoiceControl),
		SupportsVoiceover:                      optionalBoolPtr(m.SupportsVoiceover),
	}
}

func accessibilityModelFromAPI(prior *accessibilityDeclarationResourceModel, d *ascrunner.AccessibilityDeclaration) accessibilityDeclarationResourceModel {
	appID := prior.AppID
	if d.AppID != "" {
		appID = types.StringValue(d.AppID)
	}

	publish := prior.Publish
	if d.State != "" {
		publish = types.BoolValue(strings.EqualFold(d.State, "PUBLISHED"))
	} else if publish.IsNull() || publish.IsUnknown() {
		publish = types.BoolValue(false)
	}

	return accessibilityDeclarationResourceModel{
		ID:                                     types.StringValue(d.ID),
		AppID:                                  appID,
		DeviceFamily:                           types.StringValue(d.DeviceFamily),
		Publish:                                publish,
		SupportsAudioDescriptions:              boolValueFromPtr(d.SupportsAudioDescriptions, prior.SupportsAudioDescriptions),
		SupportsCaptions:                       boolValueFromPtr(d.SupportsCaptions, prior.SupportsCaptions),
		SupportsDarkInterface:                  boolValueFromPtr(d.SupportsDarkInterface, prior.SupportsDarkInterface),
		SupportsDifferentiateWithoutColorAlone: boolValueFromPtr(d.SupportsDifferentiateWithoutColorAlone, prior.SupportsDifferentiateWithoutColorAlone),
		SupportsLargerText:                     boolValueFromPtr(d.SupportsLargerText, prior.SupportsLargerText),
		SupportsReducedMotion:                  boolValueFromPtr(d.SupportsReducedMotion, prior.SupportsReducedMotion),
		SupportsSufficientContrast:             boolValueFromPtr(d.SupportsSufficientContrast, prior.SupportsSufficientContrast),
		SupportsVoiceControl:                   boolValueFromPtr(d.SupportsVoiceControl, prior.SupportsVoiceControl),
		SupportsVoiceover:                      boolValueFromPtr(d.SupportsVoiceover, prior.SupportsVoiceover),
		State:                                  providerutil.StringValueOrNull(d.State),
	}
}
