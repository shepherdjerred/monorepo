package portalkeys

import (
	"context"
	"errors"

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
	_ resource.Resource                = &sandboxTesterResource{}
	_ resource.ResourceWithConfigure   = &sandboxTesterResource{}
	_ resource.ResourceWithImportState = &sandboxTesterResource{}
)

type sandboxTesterResource struct {
	client *ascrunner.Client
}

type sandboxTesterResourceModel struct {
	ID        types.String `tfsdk:"id"`
	FirstName types.String `tfsdk:"first_name"`
	LastName  types.String `tfsdk:"last_name"`
	Email     types.String `tfsdk:"email"`
	Password  types.String `tfsdk:"password"`
	Territory types.String `tfsdk:"territory"`
}

// NewSandboxTesterResource returns a resource managing an App Store Connect sandbox tester account.
func NewSandboxTesterResource() resource.Resource {
	return &sandboxTesterResource{}
}

func (r *sandboxTesterResource) Metadata(_ context.Context, req resource.MetadataRequest, resp *resource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_sandbox_tester"
}

func (r *sandboxTesterResource) Schema(_ context.Context, _ resource.SchemaRequest, resp *resource.SchemaResponse) {
	resp.Schema = schema.Schema{
		Description: "Manages an App Store Connect sandbox tester via web_session authentication. Because asc web sandbox exposes create and delete without a list/view endpoint, Read preserves the state captured at creation while Delete invokes asc web sandbox delete.",
		Attributes: map[string]schema.Attribute{
			"id": schema.StringAttribute{
				Description: "App Store Connect sandbox tester account ID.",
				Computed:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.UseStateForUnknown(),
				},
			},
			"first_name": schema.StringAttribute{
				Description: "First name of the sandbox tester account.",
				Required:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.RequiresReplace(),
				},
			},
			"last_name": schema.StringAttribute{
				Description: "Last name of the sandbox tester account.",
				Required:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.RequiresReplace(),
				},
			},
			"email": schema.StringAttribute{
				Description: "Email address of the sandbox tester account.",
				Required:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.RequiresReplace(),
				},
			},
			"password": schema.StringAttribute{
				Description: "Password for the sandbox tester account (redacted from asc diagnostics).",
				Required:    true,
				Sensitive:   true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.RequiresReplace(),
				},
			},
			"territory": schema.StringAttribute{
				Description: "Three-letter App Store storefront/territory code (for example, USA).",
				Required:    true,
				PlanModifiers: []planmodifier.String{
					stringplanmodifier.RequiresReplace(),
				},
			},
		},
	}
}

func (r *sandboxTesterResource) Configure(_ context.Context, req resource.ConfigureRequest, resp *resource.ConfigureResponse) {
	r.client = providerutil.ExtractClient(req.ProviderData, &resp.Diagnostics)
}

func (r *sandboxTesterResource) Create(ctx context.Context, req resource.CreateRequest, resp *resource.CreateResponse) {
	var plan sandboxTesterResourceModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}

	input := ascrunner.SandboxTesterCreateInput{
		FirstName: plan.FirstName.ValueString(),
		LastName:  plan.LastName.ValueString(),
		Email:     plan.Email.ValueString(),
		Password:  plan.Password.ValueString(),
		Territory: plan.Territory.ValueString(),
	}
	created, err := r.client.CreateSandboxTester(ctx, &input)
	if err != nil {
		resp.Diagnostics.AddError("Failed to create sandbox tester", err.Error())
		return
	}

	firstName := plan.FirstName
	if created.FirstName != "" {
		firstName = types.StringValue(created.FirstName)
	}
	lastName := plan.LastName
	if created.LastName != "" {
		lastName = types.StringValue(created.LastName)
	}
	email := plan.Email
	if created.Email != "" {
		email = types.StringValue(created.Email)
	}
	territory := plan.Territory
	if created.Territory != "" {
		territory = types.StringValue(created.Territory)
	}
	state := sandboxTesterResourceModel{
		ID:        types.StringValue(created.ID),
		FirstName: firstName,
		LastName:  lastName,
		Email:     email,
		Password:  plan.Password,
		Territory: territory,
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
}

// Read preserves state as created because asc 7.18.3 web sandbox does not expose
// a list or view endpoint; Delete still invokes asc web sandbox delete.
func (r *sandboxTesterResource) Read(ctx context.Context, req resource.ReadRequest, resp *resource.ReadResponse) {
	var state sandboxTesterResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}
	if err := r.client.RequireAuthMode(ascrunner.AuthModeWebSession); err != nil {
		resp.Diagnostics.AddError("Invalid provider authentication mode", err.Error())
		return
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, &state)...)
}

func (r *sandboxTesterResource) Update(_ context.Context, _ resource.UpdateRequest, resp *resource.UpdateResponse) {
	resp.Diagnostics.AddError(
		"Sandbox tester does not support in-place updates",
		"App Store Connect sandbox tester accounts are immutable and require replacement when modified.",
	)
}

func (r *sandboxTesterResource) Delete(ctx context.Context, req resource.DeleteRequest, resp *resource.DeleteResponse) {
	var state sandboxTesterResourceModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}

	err := r.client.DeleteSandboxTester(ctx, state.ID.ValueString())
	if err != nil && !errors.Is(err, ascrunner.ErrNotFound) {
		resp.Diagnostics.AddError("Failed to delete sandbox tester", err.Error())
	}
}

func (r *sandboxTesterResource) ImportState(ctx context.Context, req resource.ImportStateRequest, resp *resource.ImportStateResponse) {
	resource.ImportStatePassthroughID(ctx, path.Root("id"), req, resp)
}
