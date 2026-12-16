package store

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
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/planmodifier"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/stringplanmodifier"
	"github.com/hashicorp/terraform-plugin-framework/schema/validator"
	"github.com/hashicorp/terraform-plugin-framework/types"

	"github.com/shepherdjerred/monorepo/packages/terraform-provider-apple/internal/ascrunner"
	"github.com/shepherdjerred/monorepo/packages/terraform-provider-apple/internal/providerutil"
)

var (
	_ resource.Resource                = &subscriptionGracePeriodResource{}
	_ resource.ResourceWithConfigure   = &subscriptionGracePeriodResource{}
	_ resource.ResourceWithImportState = &subscriptionGracePeriodResource{}
)

type subscriptionGracePeriodResource struct {
	client *ascrunner.Client
}

type subscriptionGracePeriodResourceModel struct {
	ID           types.String `tfsdk:"id"`
	AppID        types.String `tfsdk:"app_id"`
	OptIn        types.Bool   `tfsdk:"opt_in"`
	SandboxOptIn types.Bool   `tfsdk:"sandbox_opt_in"`
	Duration     types.String `tfsdk:"duration"`
	RenewalType  types.String `tfsdk:"renewal_type"`
}

// NewSubscriptionGracePeriodResource returns a resource managing an app's singleton subscription grace period.
func NewSubscriptionGracePeriodResource() resource.Resource {
	return &subscriptionGracePeriodResource{}
}

func (r *subscriptionGracePeriodResource) Metadata(_ context.Context, req resource.MetadataRequest, resp *resource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_subscription_grace_period"
}

func (r *subscriptionGracePeriodResource) Schema(_ context.Context, _ resource.SchemaRequest, resp *resource.SchemaResponse) {
	resp.Schema = schema.Schema{
		Description: "Manages the singleton billing grace period configuration for an App Store Connect app's auto-renewable subscriptions.",
		Attributes: map[string]schema.Attribute{
			"id": schema.StringAttribute{
				Description: "Opaque App Store Connect subscription grace period identifier.",
				Computed:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.UseStateForUnknown(),
				},
			},
			"app_id": schema.StringAttribute{
				Description: "App Store Connect application identifier.",
				Required:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.RequiresReplace(),
				},
			},
			"opt_in": schema.BoolAttribute{
				Description: "Whether billing grace period is enabled for production subscriptions.",
				Required:    true,
			},
			"sandbox_opt_in": schema.BoolAttribute{
				Description: "Whether billing grace period is enabled in the sandbox environment.",
				Optional:    true,
				Computed:    true,
			},
			"duration": schema.StringAttribute{
				Description: "Grace period duration: THREE_DAYS, SIXTEEN_DAYS, or TWENTY_EIGHT_DAYS.",
				Optional:    true,
				Computed:    true,
				Validators: []validator.String{
					stringvalidator.OneOf("THREE_DAYS", "SIXTEEN_DAYS", "TWENTY_EIGHT_DAYS"),
				},
			},
			"renewal_type": schema.StringAttribute{
				Description: "Renewal eligibility: ALL_RENEWALS or PAID_TO_PAID_ONLY.",
				Optional:    true,
				Computed:    true,
				Validators: []validator.String{
					stringvalidator.OneOf("ALL_RENEWALS", "PAID_TO_PAID_ONLY"),
				},
			},
		},
	}
}

func (r *subscriptionGracePeriodResource) Configure(_ context.Context, req resource.ConfigureRequest, resp *resource.ConfigureResponse) {
	r.client = providerutil.ExtractClient(req.ProviderData, &resp.Diagnostics)
}

func (r *subscriptionGracePeriodResource) Create(ctx context.Context, req resource.CreateRequest, resp *resource.CreateResponse) {
	var plan subscriptionGracePeriodResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}

	next, ok := r.applyGracePeriod(ctx, &plan, &resp.Diagnostics)
	if !ok {
		return
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *subscriptionGracePeriodResource) Read(ctx context.Context, req resource.ReadRequest, resp *resource.ReadResponse) {
	var state subscriptionGracePeriodResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	gp, err := r.client.GetSubscriptionGracePeriod(ctx, state.AppID.ValueString())
	if errors.Is(err, ascrunner.ErrNotFound) {
		resp.State.RemoveResource(ctx)
		return
	}
	if err != nil {
		resp.Diagnostics.AddError("Failed to read subscription grace period", err.Error())
		return
	}

	next := subscriptionGracePeriodModelFromAPI(&state, gp)
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *subscriptionGracePeriodResource) Update(ctx context.Context, req resource.UpdateRequest, resp *resource.UpdateResponse) {
	var plan subscriptionGracePeriodResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}

	next, ok := r.applyGracePeriod(ctx, &plan, &resp.Diagnostics)
	if !ok {
		return
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &next)...)
}

func (r *subscriptionGracePeriodResource) Delete(ctx context.Context, req resource.DeleteRequest, resp *resource.DeleteResponse) {
	var state subscriptionGracePeriodResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	resp.Diagnostics.AddWarning(
		"Subscription grace period not deleted",
		fmt.Sprintf(
			"App Store Connect subscription grace periods are 1:1 singletons owned by the app and cannot be deleted; removing apple_subscription_grace_period for app %q from Terraform state only.",
			state.AppID.ValueString(),
		),
	)
}

func (r *subscriptionGracePeriodResource) ImportState(ctx context.Context, req resource.ImportStateRequest, resp *resource.ImportStateResponse) {
	appID := strings.TrimSpace(req.ID)
	if appID == "" {
		resp.Diagnostics.AddError(
			"Invalid subscription grace period import ID",
			"Expected import ID format: <app_id>.",
		)
		return
	}

	resp.Diagnostics.Append(resp.State.SetAttribute(ctx, path.Root("app_id"), appID)...)
}

func (r *subscriptionGracePeriodResource) applyGracePeriod(
	ctx context.Context,
	plan *subscriptionGracePeriodResourceModel,
	diags *diag.Diagnostics,
) (subscriptionGracePeriodResourceModel, bool) {
	current, err := r.client.GetSubscriptionGracePeriod(ctx, plan.AppID.ValueString())
	if err != nil {
		diags.AddError("Failed to resolve subscription grace period ID", err.Error())
		return subscriptionGracePeriodResourceModel{}, false
	}

	input := ascrunner.SubscriptionGracePeriodInput{
		OptIn:        plan.OptIn.ValueBool(),
		SandboxOptIn: optionalBoolPtr(plan.SandboxOptIn),
		Duration:     plan.Duration.ValueString(),
		RenewalType:  plan.RenewalType.ValueString(),
	}
	updated, err := r.client.UpdateSubscriptionGracePeriod(ctx, current.ID, &input)
	if err != nil {
		diags.AddError("Failed to update subscription grace period", err.Error())
		return subscriptionGracePeriodResourceModel{}, false
	}

	return subscriptionGracePeriodModelFromAPI(plan, updated), true
}

func subscriptionGracePeriodModelFromAPI(prior *subscriptionGracePeriodResourceModel, gp *ascrunner.SubscriptionGracePeriod) subscriptionGracePeriodResourceModel {
	return subscriptionGracePeriodResourceModel{
		ID:           types.StringValue(gp.ID),
		AppID:        prior.AppID,
		OptIn:        types.BoolValue(gp.OptIn),
		SandboxOptIn: boolValueFromPtr(gp.SandboxOptIn, prior.SandboxOptIn),
		Duration:     providerutil.StringValueOrNull(gp.Duration),
		RenewalType:  providerutil.StringValueOrNull(gp.RenewalType),
	}
}
