package store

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
	"github.com/shepherdjerred/monorepo/packages/terraform-provider-apple/internal/providerutil"
)

var (
	_ resource.Resource                = &ageRatingDeclarationResource{}
	_ resource.ResourceWithConfigure   = &ageRatingDeclarationResource{}
	_ resource.ResourceWithImportState = &ageRatingDeclarationResource{}
)

type ageRatingDeclarationResource struct {
	client *ascrunner.Client
}

type ageRatingDeclarationResourceModel struct {
	ID                types.String `tfsdk:"id"`
	AppID             types.String `tfsdk:"app_id"`
	AllNone           types.Bool   `tfsdk:"all_none"`
	FlagsJSON         types.String `tfsdk:"flags_json"`
	RawAttributesJSON types.String `tfsdk:"raw_attributes_json"`
}

// NewAgeRatingDeclarationResource returns a resource managing an app's singleton age rating declaration.
func NewAgeRatingDeclarationResource() resource.Resource {
	return &ageRatingDeclarationResource{}
}

func (r *ageRatingDeclarationResource) Metadata(_ context.Context, req resource.MetadataRequest, resp *resource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_age_rating_declaration"
}

func (r *ageRatingDeclarationResource) Schema(_ context.Context, _ resource.SchemaRequest, resp *resource.SchemaResponse) {
	resp.Schema = schema.Schema{
		Description: "Manages the singleton App Store Connect age rating declaration for an app's editable appInfo record.",
		Attributes: map[string]schema.Attribute{
			"id": schema.StringAttribute{
				Description: "Opaque App Store Connect age rating declaration identifier.",
				Computed:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.UseStateForUnknown(),
				},
			},
			"app_id": schema.StringAttribute{
				Description: "App Store Connect application identifier owning the age rating declaration.",
				Required:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.RequiresReplace(),
				},
			},
			"all_none": schema.BoolAttribute{
				Description: "When true, passes --all-none to set all age rating flags to NONE/false before applying overrides in flags_json.",
				Optional:    true,
			},
			"flags_json": schema.StringAttribute{
				Description: "Optional JSON object mapping asc age-rating edit CLI flag names to string or boolean values.",
				Optional:    true,
			},
			"raw_attributes_json": schema.StringAttribute{
				Description: "Canonicalized JSON attributes returned by App Store Connect for the age rating declaration.",
				Computed:    true,
			},
		},
	}
}

func (r *ageRatingDeclarationResource) Configure(_ context.Context, req resource.ConfigureRequest, resp *resource.ConfigureResponse) {
	r.client = providerutil.ExtractClient(req.ProviderData, &resp.Diagnostics)
}

func (r *ageRatingDeclarationResource) Create(ctx context.Context, req resource.CreateRequest, resp *resource.CreateResponse) {
	var plan ageRatingDeclarationResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}

	next, ok := r.applyAgeRating(ctx, &plan, &resp.Diagnostics)
	if !ok {
		return
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *ageRatingDeclarationResource) Read(ctx context.Context, req resource.ReadRequest, resp *resource.ReadResponse) {
	var state ageRatingDeclarationResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	decl, err := r.client.GetAgeRatingDeclaration(ctx, state.AppID.ValueString())
	if errors.Is(err, ascrunner.ErrNotFound) {
		resp.State.RemoveResource(ctx)
		return
	}
	if err != nil {
		resp.Diagnostics.AddError("Failed to read age rating declaration", err.Error())
		return
	}

	rawAttrs, err := canonicalAttributesJSON(decl.RawAttributes)
	if err != nil {
		resp.Diagnostics.AddError("Failed to normalize age rating attributes JSON", err.Error())
		return
	}

	next := ageRatingDeclarationResourceModel{
		ID:                types.StringValue(decl.ID),
		AppID:             state.AppID,
		AllNone:           state.AllNone,
		FlagsJSON:         state.FlagsJSON,
		RawAttributesJSON: rawAttrs,
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *ageRatingDeclarationResource) Update(ctx context.Context, req resource.UpdateRequest, resp *resource.UpdateResponse) {
	var plan ageRatingDeclarationResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}

	next, ok := r.applyAgeRating(ctx, &plan, &resp.Diagnostics)
	if !ok {
		return
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *ageRatingDeclarationResource) Delete(ctx context.Context, req resource.DeleteRequest, resp *resource.DeleteResponse) {
	var state ageRatingDeclarationResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	resp.Diagnostics.AddWarning(
		"Age rating declaration not deleted",
		fmt.Sprintf(
			"App Store Connect age rating declarations are 1:1 singletons owned by the appInfo record and cannot be deleted; removing apple_age_rating_declaration for app %q from Terraform state only.",
			state.AppID.ValueString(),
		),
	)
}

func (r *ageRatingDeclarationResource) ImportState(ctx context.Context, req resource.ImportStateRequest, resp *resource.ImportStateResponse) {
	appID := strings.TrimSpace(req.ID)
	if appID == "" {
		resp.Diagnostics.AddError(
			"Invalid age rating declaration import ID",
			"Expected import ID format: <app_id>.",
		)
		return
	}

	resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root("app_id"), appID)...)
}

func (r *ageRatingDeclarationResource) applyAgeRating(
	ctx context.Context,
	plan *ageRatingDeclarationResourceModel,
	diags *diag.Diagnostics,
) (ageRatingDeclarationResourceModel, bool) {
	flags, err := parseAgeRatingFlagsJSON(plan.FlagsJSON)
	if err != nil {
		diags.AddAttributeError(path.Root("flags_json"), "Invalid age rating flags JSON", err.Error())
		return ageRatingDeclarationResourceModel{}, false
	}

	appID := plan.AppID.ValueString()
	current, err := r.client.GetAgeRatingDeclaration(ctx, appID)
	if err != nil {
		diags.AddError("Failed to resolve age rating declaration ID", err.Error())
		return ageRatingDeclarationResourceModel{}, false
	}

	input := ascrunner.AgeRatingEditInput{
		AllNone: !plan.AllNone.IsNull() && !plan.AllNone.IsUnknown() && plan.AllNone.ValueBool(),
		Flags:   flags,
	}
	updated, err := r.client.EditAgeRatingDeclaration(ctx, current.ID, &input)
	if err != nil {
		diags.AddError("Failed to update age rating declaration", err.Error())
		return ageRatingDeclarationResourceModel{}, false
	}

	if len(updated.RawAttributes) == 0 {
		refreshed, readErr := r.client.GetAgeRatingDeclaration(ctx, appID)
		if readErr != nil {
			diags.AddError("Failed to read back age rating declaration", readErr.Error())
			return ageRatingDeclarationResourceModel{}, false
		}
		updated = refreshed
	}

	rawAttrs, err := canonicalAttributesJSON(updated.RawAttributes)
	if err != nil {
		diags.AddError("Failed to normalize age rating attributes JSON", err.Error())
		return ageRatingDeclarationResourceModel{}, false
	}

	return ageRatingDeclarationResourceModel{
		ID:                types.StringValue(updated.ID),
		AppID:             plan.AppID,
		AllNone:           plan.AllNone,
		FlagsJSON:         plan.FlagsJSON,
		RawAttributesJSON: rawAttrs,
	}, true
}

func parseAgeRatingFlagsJSON(attr types.String) (map[string]any, error) {
	if attr.IsNull() || attr.IsUnknown() {
		return map[string]any{}, nil
	}
	trimmed := strings.TrimSpace(attr.ValueString())
	if trimmed == "" {
		return map[string]any{}, nil
	}
	normalized, err := providerutil.CanonicalJSON(trimmed)
	if err != nil {
		return nil, fmt.Errorf("canonicalize flags_json: %w", err)
	}
	var obj map[string]any
	if err := json.Unmarshal([]byte(normalized), &obj); err != nil {
		return nil, fmt.Errorf("expected a JSON object of CLI flags: %w", err)
	}
	return obj, nil
}

func canonicalAttributesJSON(raw json.RawMessage) (types.String, error) {
	if len(raw) == 0 {
		return types.StringValue("{}"), nil
	}
	normalized, err := providerutil.CanonicalJSON(string(raw))
	if err != nil {
		return types.StringNull(), fmt.Errorf("canonicalize age rating attributes: %w", err)
	}
	if normalized == "" {
		return types.StringValue("{}"), nil
	}
	return types.StringValue(normalized), nil
}
