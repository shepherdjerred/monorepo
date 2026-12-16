package signing

import (
	"context"
	"errors"

	"github.com/hashicorp/terraform-plugin-framework-validators/stringvalidator"
	"github.com/hashicorp/terraform-plugin-framework/path"
	"github.com/hashicorp/terraform-plugin-framework/resource"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/planmodifier"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/stringdefault"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/stringplanmodifier"
	"github.com/hashicorp/terraform-plugin-framework/schema/validator"
	"github.com/hashicorp/terraform-plugin-framework/types"

	"github.com/shepherdjerred/monorepo/packages/terraform-provider-apple/internal/ascrunner"
	"github.com/shepherdjerred/monorepo/packages/terraform-provider-apple/internal/providerutil"
)

var (
	_ resource.Resource                = &deviceResource{}
	_ resource.ResourceWithConfigure   = &deviceResource{}
	_ resource.ResourceWithImportState = &deviceResource{}
)

type deviceResource struct {
	client *ascrunner.Client
}

type deviceResourceModel struct {
	ID          types.String `tfsdk:"id"`
	Name        types.String `tfsdk:"name"`
	UDID        types.String `tfsdk:"udid"`
	Platform    types.String `tfsdk:"platform"`
	Status      types.String `tfsdk:"status"`
	DeviceClass types.String `tfsdk:"device_class"`
	Model       types.String `tfsdk:"model"`
}

// NewDeviceResource returns a resource managing an App Store Connect registered device.
func NewDeviceResource() resource.Resource {
	return &deviceResource{}
}

func (r *deviceResource) Metadata(_ context.Context, req resource.MetadataRequest, resp *resource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_device"
}

func (r *deviceResource) Schema(_ context.Context, _ resource.SchemaRequest, resp *resource.SchemaResponse) {
	resp.Schema = schema.Schema{
		Description: "Manages a registered Apple test device via the official App Store Connect REST API.",
		Attributes: map[string]schema.Attribute{
			"id": schema.StringAttribute{
				Description: "Opaque App Store Connect device resource identifier.",
				Computed:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.UseStateForUnknown(),
				},
			},
			"name": schema.StringAttribute{
				Description: "Human-readable name for the registered device.",
				Required:    true,
			},
			"udid": schema.StringAttribute{
				Description: "Unique device identifier (UDID) of the Apple hardware.",
				Required:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.RequiresReplace(),
				},
			},
			"platform": schema.StringAttribute{
				Description: "Target Apple platform: IOS, MAC_OS, or UNIVERSAL.",
				Required:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.RequiresReplace(),
				},
				Validators: []validator.String{
					stringvalidator.OneOf("IOS", "MAC_OS", "UNIVERSAL"),
				},
			},
			"status": schema.StringAttribute{
				Description: "Device status: ENABLED or DISABLED.",
				Optional:    true,
				Computed:    true,
				Default:     stringdefault.StaticString("ENABLED"),
				Validators: []validator.String{
					stringvalidator.OneOf("ENABLED", "DISABLED"),
				},
			},
			"device_class": schema.StringAttribute{
				Description: "Apple hardware device class (for example, IPHONE, IPAD, MAC).",
				Computed:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.UseStateForUnknown(),
				},
			},
			"model": schema.StringAttribute{
				Description: "Apple hardware model string reported after registration.",
				Computed:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.UseStateForUnknown(),
				},
			},
		},
	}
}

func (r *deviceResource) Configure(_ context.Context, req resource.ConfigureRequest, resp *resource.ConfigureResponse) {
	r.client = providerutil.ExtractClient(req.ProviderData, &resp.Diagnostics)
}

func (r *deviceResource) Create(ctx context.Context, req resource.CreateRequest, resp *resource.CreateResponse) {
	var plan deviceResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}

	created, err := r.client.RegisterDevice(
		ctx,
		plan.Name.ValueString(),
		plan.UDID.ValueString(),
		plan.Platform.ValueString(),
	)
	if err != nil {
		resp.Diagnostics.AddError("Failed to register device", err.Error())
		return
	}

	if plan.Status.ValueString() == "DISABLED" {
		updated, updateErr := r.client.UpdateDevice(ctx, created.ID, plan.Name.ValueString(), "DISABLED")
		if updateErr != nil {
			resp.Diagnostics.AddError("Failed to disable newly registered device", updateErr.Error())
			return
		}
		created = updated
	}

	state := deviceModelFromAPI(created)
	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
}

func (r *deviceResource) Read(ctx context.Context, req resource.ReadRequest, resp *resource.ReadResponse) {
	var state deviceResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	dev, err := r.client.GetDevice(ctx, state.ID.ValueString())
	if errors.Is(err, ascrunner.ErrNotFound) {
		resp.State.RemoveResource(ctx)
		return
	}
	if err != nil {
		resp.Diagnostics.AddError("Failed to read device", err.Error())
		return
	}

	next := deviceModelFromAPI(dev)
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *deviceResource) Update(ctx context.Context, req resource.UpdateRequest, resp *resource.UpdateResponse) {
	var plan, state deviceResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	updated, err := r.client.UpdateDevice(
		ctx,
		state.ID.ValueString(),
		plan.Name.ValueString(),
		plan.Status.ValueString(),
	)
	if err != nil {
		resp.Diagnostics.AddError("Failed to update device", err.Error())
		return
	}

	next := deviceModelFromAPI(updated)
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *deviceResource) Delete(ctx context.Context, req resource.DeleteRequest, resp *resource.DeleteResponse) {
	var state deviceResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	_, err := r.client.UpdateDevice(ctx, state.ID.ValueString(), "", "DISABLED")
	if err != nil && !errors.Is(err, ascrunner.ErrNotFound) {
		resp.Diagnostics.AddError("Failed to soft-disable device during destroy", err.Error())
		return
	}

	resp.Diagnostics.AddWarning(
		"Apple device soft-disabled instead of deleted",
		"Apple forbids deleting registered devices via the App Store Connect API. The device status was set to DISABLED and removed from state; disabling a device does not free annual device registration quota.",
	)
}

func (r *deviceResource) ImportState(ctx context.Context, req resource.ImportStateRequest, resp *resource.ImportStateResponse) {
	resource.ImportStatePassthroughID(ctx, path.Root("id"), req, resp)
}

func deviceModelFromAPI(d *ascrunner.DeviceDetail) deviceResourceModel {
	return deviceResourceModel{
		ID:          types.StringValue(d.ID),
		Name:        types.StringValue(d.Name),
		UDID:        types.StringValue(d.UDID),
		Platform:    types.StringValue(d.Platform),
		Status:      types.StringValue(d.Status),
		DeviceClass: providerutil.StringValueOrNull(d.DeviceClass),
		Model:       providerutil.StringValueOrNull(d.Model),
	}
}
