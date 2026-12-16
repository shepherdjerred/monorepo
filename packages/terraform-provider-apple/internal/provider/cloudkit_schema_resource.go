package provider

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"

	"github.com/hashicorp/terraform-plugin-framework-validators/stringvalidator"
	"github.com/hashicorp/terraform-plugin-framework/diag"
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
	_ resource.Resource                = &cloudKitSchemaResource{}
	_ resource.ResourceWithConfigure   = &cloudKitSchemaResource{}
	_ resource.ResourceWithImportState = &cloudKitSchemaResource{}
)

type cloudKitSchemaResource struct {
	client *ascrunner.Client
}

type cloudKitSchemaResourceModel struct {
	ID                    types.String `tfsdk:"id"`
	ContainerIdentifier   types.String `tfsdk:"container_identifier"`
	SchemaCKDB            types.String `tfsdk:"schema_ckdb"`
	SchemaSHA256          types.String `tfsdk:"schema_sha256"`
	AllowDeletions        types.Bool   `tfsdk:"allow_deletions"`
	DeployToProduction    types.Bool   `tfsdk:"deploy_to_production"`
	FailOnBreaking        types.Bool   `tfsdk:"fail_on_breaking"`
	DevelopmentSchemaUUID types.String `tfsdk:"development_schema_uuid"`
	ProductionSchemaUUID  types.String `tfsdk:"production_schema_uuid"`
}

// NewCloudKitSchemaResource returns a resource managing a CloudKit container's .ckdb schema.
func NewCloudKitSchemaResource() resource.Resource {
	return &cloudKitSchemaResource{}
}

func (r *cloudKitSchemaResource) Metadata(_ context.Context, req resource.MetadataRequest, resp *resource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_cloudkit_schema"
}

func (r *cloudKitSchemaResource) Schema(_ context.Context, _ resource.SchemaRequest, resp *resource.SchemaResponse) {
	resp.Schema = schema.Schema{
		Description: "Manages a CloudKit container's .ckdb schema in development with optional guarded deployment to production.",
		Attributes: map[string]schema.Attribute{
			"id": schema.StringAttribute{
				Description: "Resource identifier, equal to container_identifier.",
				Computed:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.UseStateForUnknown(),
				},
			},
			"container_identifier": schema.StringAttribute{
				Description: "CloudKit container identifier starting with 'iCloud.' (for example, iCloud.com.example.app).",
				Required:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.RequiresReplace(),
				},
				Validators: []validator.String{
					stringvalidator.RegexMatches(
						iCloudContainerIdentifierRegexp,
						"must start with 'iCloud.' and contain only ASCII letters, digits, dots, and hyphens",
					),
				},
			},
			"schema_ckdb": schema.StringAttribute{
				Description: "Full .ckdb schema definition managed for this CloudKit container.",
				Required:    true,
			},
			"schema_sha256": schema.StringAttribute{
				Description: "Hex-encoded SHA-256 digest of the trimmed schema_ckdb contents.",
				Computed:    true,
			},
			"allow_deletions": schema.BoolAttribute{
				Description: "Whether importing into development permits deleting record types, fields, or indexes.",
				Optional:    true,
				Computed:    true,
				Default:     booldefault.StaticBool(false),
			},
			"deploy_to_production": schema.BoolAttribute{
				Description: "Whether to promote the imported development schema to production after validation and import.",
				Optional:    true,
				Computed:    true,
				Default:     booldefault.StaticBool(false),
			},
			"fail_on_breaking": schema.BoolAttribute{
				Description: "Whether production schema deployment fails when breaking changes are detected.",
				Optional:    true,
				Computed:    true,
				Default:     booldefault.StaticBool(true),
			},
			"development_schema_uuid": schema.StringAttribute{
				Description: "Development schema UUID reported by the most recent production deployment.",
				Computed:    true,
			},
			"production_schema_uuid": schema.StringAttribute{
				Description: "Production schema UUID reported by the most recent production deployment.",
				Computed:    true,
			},
		},
	}
}

func (r *cloudKitSchemaResource) Configure(_ context.Context, req resource.ConfigureRequest, resp *resource.ConfigureResponse) {
	r.client = extractClient(req.ProviderData, &resp.Diagnostics)
}

func (r *cloudKitSchemaResource) Create(ctx context.Context, req resource.CreateRequest, resp *resource.CreateResponse) {
	var plan cloudKitSchemaResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}

	next, ok := r.applySchema(ctx, &plan, &resp.Diagnostics)
	if !ok {
		return
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *cloudKitSchemaResource) Read(ctx context.Context, req resource.ReadRequest, resp *resource.ReadResponse) {
	var state cloudKitSchemaResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	container := state.ContainerIdentifier.ValueString()
	exported, err := r.client.ExportCloudKitSchema(ctx, container, "development")
	if errors.Is(err, ascrunner.ErrNotFound) {
		resp.State.RemoveResource(ctx)
		return
	}
	if err != nil {
		resp.Diagnostics.AddError("Failed to export CloudKit development schema", err.Error())
		return
	}

	state.ID = types.StringValue(container)
	state.SchemaCKDB = types.StringValue(exported)
	state.SchemaSHA256 = types.StringValue(cloudKitSchemaSHA256(exported))
	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
}

func (r *cloudKitSchemaResource) Update(ctx context.Context, req resource.UpdateRequest, resp *resource.UpdateResponse) {
	var plan cloudKitSchemaResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}

	next, ok := r.applySchema(ctx, &plan, &resp.Diagnostics)
	if !ok {
		return
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *cloudKitSchemaResource) Delete(ctx context.Context, req resource.DeleteRequest, resp *resource.DeleteResponse) {
	var state cloudKitSchemaResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	resp.Diagnostics.AddWarning(
		"CloudKit schema is not wiped on destroy",
		fmt.Sprintf(
			"CloudKit container schemas are never wiped on Terraform destroy. Schema management for %q has been removed from Terraform state only.",
			state.ContainerIdentifier.ValueString(),
		),
	)
}

func (r *cloudKitSchemaResource) ImportState(ctx context.Context, req resource.ImportStateRequest, resp *resource.ImportStateResponse) {
	container := strings.TrimSpace(req.ID)
	if container == "" {
		resp.Diagnostics.AddError(
			"Invalid CloudKit schema import identifier",
			"Expected import ID format: <container_identifier> (for example, iCloud.com.example.app).",
		)
		return
	}

	exported, err := r.client.ExportCloudKitSchema(ctx, container, "development")
	if err != nil {
		resp.Diagnostics.AddError("Failed to import CloudKit development schema", err.Error())
		return
	}

	state := cloudKitSchemaResourceModel{
		ID:                    types.StringValue(container),
		ContainerIdentifier:   types.StringValue(container),
		SchemaCKDB:            types.StringValue(exported),
		SchemaSHA256:          types.StringValue(cloudKitSchemaSHA256(exported)),
		AllowDeletions:        types.BoolValue(false),
		DeployToProduction:    types.BoolValue(false),
		FailOnBreaking:        types.BoolValue(true),
		DevelopmentSchemaUUID: types.StringNull(),
		ProductionSchemaUUID:  types.StringNull(),
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
}

func (r *cloudKitSchemaResource) applySchema(
	ctx context.Context,
	plan *cloudKitSchemaResourceModel,
	diags *diag.Diagnostics,
) (cloudKitSchemaResourceModel, bool) {
	container := plan.ContainerIdentifier.ValueString()
	ckdb := plan.SchemaCKDB.ValueString()

	if err := r.client.ValidateCloudKitSchema(ctx, container, ckdb); err != nil {
		diags.AddError("CloudKit schema validation failed", err.Error())
		return cloudKitSchemaResourceModel{}, false
	}

	if err := r.client.ImportCloudKitSchema(ctx, container, ckdb, plan.AllowDeletions.ValueBool()); err != nil {
		diags.AddError("Failed to import CloudKit schema into development", err.Error())
		return cloudKitSchemaResourceModel{}, false
	}

	devUUID := types.StringNull()
	prodUUID := types.StringNull()
	if plan.DeployToProduction.ValueBool() {
		deployed, err := r.client.DeployCloudKitSchema(ctx, container, plan.FailOnBreaking.ValueBool())
		if err != nil {
			diags.AddError("Failed to deploy CloudKit schema to production", err.Error())
			return cloudKitSchemaResourceModel{}, false
		}
		devUUID = stringValueOrNull(deployed.DevelopmentSchemaUUID)
		prodUUID = stringValueOrNull(deployed.ProductionSchemaUUID)
	}

	return cloudKitSchemaResourceModel{
		ID:                    types.StringValue(container),
		ContainerIdentifier:   plan.ContainerIdentifier,
		SchemaCKDB:            plan.SchemaCKDB,
		SchemaSHA256:          types.StringValue(cloudKitSchemaSHA256(ckdb)),
		AllowDeletions:        plan.AllowDeletions,
		DeployToProduction:    plan.DeployToProduction,
		FailOnBreaking:        plan.FailOnBreaking,
		DevelopmentSchemaUUID: devUUID,
		ProductionSchemaUUID:  prodUUID,
	}, true
}

func cloudKitSchemaSHA256(ckdb string) string {
	sum := sha256.Sum256([]byte(strings.TrimSpace(ckdb)))
	return hex.EncodeToString(sum[:])
}
