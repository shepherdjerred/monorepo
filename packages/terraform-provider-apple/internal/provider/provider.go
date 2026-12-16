// Package provider implements the repository-owned Apple OpenTofu provider.
package provider

import (
	"context"
	"fmt"
	"os"
	"regexp"

	"github.com/hashicorp/terraform-plugin-framework-validators/stringvalidator"
	"github.com/hashicorp/terraform-plugin-framework/datasource"
	"github.com/hashicorp/terraform-plugin-framework/path"
	"github.com/hashicorp/terraform-plugin-framework/provider"
	"github.com/hashicorp/terraform-plugin-framework/provider/schema"
	"github.com/hashicorp/terraform-plugin-framework/resource"
	"github.com/hashicorp/terraform-plugin-framework/schema/validator"
	"github.com/hashicorp/terraform-plugin-framework/types"

	"github.com/shepherdjerred/monorepo/packages/terraform-provider-apple/internal/ascrunner"
	"github.com/shepherdjerred/monorepo/packages/terraform-provider-apple/internal/resources/access"
	"github.com/shepherdjerred/monorepo/packages/terraform-provider-apple/internal/resources/cloudkit"
	"github.com/shepherdjerred/monorepo/packages/terraform-provider-apple/internal/resources/portalapps"
	"github.com/shepherdjerred/monorepo/packages/terraform-provider-apple/internal/resources/portalkeys"
	"github.com/shepherdjerred/monorepo/packages/terraform-provider-apple/internal/resources/signing"
	"github.com/shepherdjerred/monorepo/packages/terraform-provider-apple/internal/resources/store"
)

var (
	_ provider.Provider = &appleProvider{}

	teamIDRegexp = regexp.MustCompile(`^[A-Z0-9]{10}$`)
)

type appleProvider struct {
	version string
}

type appleProviderModel struct {
	AuthMode                types.String `tfsdk:"auth_mode"`
	TeamID                  types.String `tfsdk:"team_id"`
	AscBinary               types.String `tfsdk:"asc_binary"`
	IssuerID                types.String `tfsdk:"issuer_id"`
	KeyID                   types.String `tfsdk:"key_id"`
	PrivateKey              types.String `tfsdk:"private_key"`
	AppleID                 types.String `tfsdk:"apple_id"`
	CloudKitManagementToken types.String `tfsdk:"cloudkit_management_token"`
	XcodeCloudAPIBaseURL    types.String `tfsdk:"xcode_cloud_api_base_url"`
}

// New returns a provider.Provider constructor for the Apple OpenTofu provider.
func New(version string) func() provider.Provider {
	return func() provider.Provider {
		return &appleProvider{version: version}
	}
}

func (p *appleProvider) Metadata(_ context.Context, _ provider.MetadataRequest, resp *provider.MetadataResponse) {
	resp.TypeName = "apple"
	resp.Version = p.version
}

func (p *appleProvider) Schema(_ context.Context, _ provider.SchemaRequest, resp *provider.SchemaResponse) {
	resp.Schema = schema.Schema{
		Description: "Repository-owned OpenTofu provider for Apple Developer Portal, App Store Connect, CloudKit, and Xcode Cloud backed by the pinned asc CLI.",
		Attributes: map[string]schema.Attribute{
			"auth_mode": schema.StringAttribute{
				Description: "Authentication surface: 'api_key' for unattended official ASC REST API (.p8 key) or 'web_session' for interactive 2FA Developer Portal, CloudKit Console, and private /ci/api endpoints. Defaults to 'api_key'.",
				Optional:    true,
				Validators: []validator.String{
					stringvalidator.OneOf(string(ascrunner.AuthModeAPIKey), string(ascrunner.AuthModeWebSession)),
				},
			},
			"team_id": schema.StringAttribute{
				Description: "10-character Apple Developer Team ID. Falls back to APPLE_TEAM_ID.",
				Optional:    true,
				Validators: []validator.String{
					stringvalidator.RegexMatches(teamIDRegexp, "must be a 10-character uppercase alphanumeric Apple Developer Team ID"),
				},
			},
			"asc_binary": schema.StringAttribute{
				Description: "Path or executable name for the pinned asc CLI binary. Falls back to APPLE_ASC_BINARY or 'asc' on PATH.",
				Optional:    true,
			},
			"issuer_id": schema.StringAttribute{
				Description: "App Store Connect API Key Issuer ID (api_key mode). Falls back to ASC_ISSUER_ID.",
				Optional:    true,
			},
			"key_id": schema.StringAttribute{
				Description: "App Store Connect API Key ID (api_key mode). Falls back to ASC_KEY_ID.",
				Optional:    true,
			},
			"private_key": schema.StringAttribute{
				Description: "App Store Connect .p8 private key PEM contents (api_key mode). Falls back to ASC_PRIVATE_KEY.",
				Optional:    true,
				Sensitive:   true,
			},
			"apple_id": schema.StringAttribute{
				Description: "Apple Account email for cached web sessions (web_session mode). Falls back to ASC_WEB_APPLE_ID.",
				Optional:    true,
			},
			"cloudkit_management_token": schema.StringAttribute{
				Description: "CloudKit management API token for .ckdb schema export/validate/import (web_session mode). Falls back to CLOUDKIT_MANAGEMENT_TOKEN.",
				Optional:    true,
				Sensitive:   true,
			},
			"xcode_cloud_api_base_url": schema.StringAttribute{
				Description: "Optional override for Apple's private /ci/api base URL used by apple_xcode_cloud_webhook (defaults to https://appstoreconnect.apple.com/ci/api). Falls back to APPLE_XCODE_CLOUD_API_BASE_URL.",
				Optional:    true,
			},
		},
	}
}

func (p *appleProvider) Configure(ctx context.Context, req provider.ConfigureRequest, resp *provider.ConfigureResponse) {
	var config appleProviderModel
	resp.Diagnostics.Append(req.Config.Get(ctx, &config)...)
	if resp.Diagnostics.HasError() {
		return
	}

	if hasUnknownConfig(&config, resp) {
		return
	}

	mode := resolveAuthMode(config.AuthMode)
	cfg := ascrunner.Config{
		AuthMode:                mode,
		TeamID:                  resolveString(config.TeamID, "APPLE_TEAM_ID"),
		AscBinary:               resolveString(config.AscBinary, "APPLE_ASC_BINARY"),
		IssuerID:                resolveString(config.IssuerID, "ASC_ISSUER_ID"),
		KeyID:                   resolveString(config.KeyID, "ASC_KEY_ID"),
		PrivateKey:              resolveString(config.PrivateKey, "ASC_PRIVATE_KEY"),
		AppleID:                 resolveString(config.AppleID, "ASC_WEB_APPLE_ID"),
		CloudKitManagementToken: resolveString(config.CloudKitManagementToken, "CLOUDKIT_MANAGEMENT_TOKEN"),
		XcodeCloudAPIBaseURL:    resolveString(config.XcodeCloudAPIBaseURL, "APPLE_XCODE_CLOUD_API_BASE_URL"),
	}

	if !validateCredentials(cfg, resp) {
		return
	}

	client := ascrunner.New(&cfg)
	if mode == ascrunner.AuthModeWebSession {
		if err := client.CheckWebSession(ctx); err != nil {
			resp.Diagnostics.AddError(
				"Apple web session missing or expired",
				fmt.Sprintf("%s\nAuthenticate interactively first with: asc web auth login --apple-id %q", err.Error(), cfg.AppleID),
			)
			return
		}
	}

	resp.DataSourceData = client
	resp.ResourceData = client
}

func (p *appleProvider) Resources(_ context.Context) []func() resource.Resource {
	return []func() resource.Resource{
		NewBundleIDResource,
		NewBundleIDCapabilityResource,
		NewXcodeCloudWorkflowResource,
		NewBetaGroupResource,
		NewBetaAppLocalizationResource,
		NewAppMetadataResource,
		NewWebhookResource,
		signing.NewDeviceResource,
		signing.NewCertificateResource,
		signing.NewProfileResource,
		signing.NewMerchantIDResource,
		signing.NewPassTypeIDResource,
		access.NewBetaTesterResource,
		access.NewBetaAppReviewDetailResource,
		access.NewBetaLicenseAgreementResource,
		access.NewUserResource,
		access.NewUserInvitationResource,
		store.NewAgeRatingDeclarationResource,
		store.NewAppCategoriesResource,
		store.NewEULAResource,
		store.NewAccessibilityDeclarationResource,
		store.NewAppAvailabilityResource,
		store.NewAppPriceScheduleResource,
		store.NewSubscriptionGroupResource,
		store.NewSubscriptionResource,
		store.NewSubscriptionGracePeriodResource,
		store.NewInAppPurchaseResource,
		NewAppGroupResource,
		NewBundleIDAppGroupsResource,
		NewICloudContainerResource,
		NewBundleIDICloudContainersResource,
		NewPortalBundleIDCapabilityResource,
		NewCloudKitSchemaResource,
		NewXcodeCloudEnvVarResource,
		NewXcodeCloudWorkflowExtraResource,
		NewXcodeCloudSettingsResource,
		NewXcodeCloudWebhookResource,
		portalapps.NewAppResource,
		portalapps.NewAppPrivacyResource,
		portalapps.NewAppSandboxEntitlementsResource,
		portalkeys.NewPushKeyResource,
		portalkeys.NewSignInKeyResource,
		portalkeys.NewServiceIDResource,
		portalkeys.NewWebsitePushIDResource,
		portalkeys.NewAPIKeyResource,
		portalkeys.NewSandboxTesterResource,
		cloudkit.NewCloudKitKeyResource,
		cloudkit.NewCloudKitTokenResource,
		cloudkit.NewCloudKitSubscriptionResource,
	}
}

func (p *appleProvider) DataSources(_ context.Context) []func() datasource.DataSource {
	return []func() datasource.DataSource{
		NewAppDataSource,
		NewCIProductDataSource,
		NewCertificatesDataSource,
		NewProfilesDataSource,
		NewDevicesDataSource,
	}
}

func resolveAuthMode(attr types.String) ascrunner.AuthMode {
	if !attr.IsNull() && attr.ValueString() != "" {
		return ascrunner.AuthMode(attr.ValueString())
	}
	return ascrunner.AuthModeAPIKey
}

func resolveString(attr types.String, envKey string) string {
	if !attr.IsNull() && attr.ValueString() != "" {
		return attr.ValueString()
	}
	return os.Getenv(envKey)
}

func hasUnknownConfig(cfg *appleProviderModel, resp *provider.ConfigureResponse) bool {
	checks := []struct {
		name string
		val  types.String
	}{
		{"auth_mode", cfg.AuthMode},
		{"team_id", cfg.TeamID},
		{"asc_binary", cfg.AscBinary},
		{"issuer_id", cfg.IssuerID},
		{"key_id", cfg.KeyID},
		{"private_key", cfg.PrivateKey},
		{"apple_id", cfg.AppleID},
		{"cloudkit_management_token", cfg.CloudKitManagementToken},
		{"xcode_cloud_api_base_url", cfg.XcodeCloudAPIBaseURL},
	}
	for _, check := range checks {
		if check.val.IsUnknown() {
			resp.Diagnostics.AddAttributeError(
				path.Root(check.name),
				"Unknown provider configuration value",
				fmt.Sprintf("The provider cannot configure %q from an unknown value.", check.name),
			)
			return true
		}
	}
	return false
}

func validateCredentials(cfg ascrunner.Config, resp *provider.ConfigureResponse) bool {
	if cfg.TeamID != "" && !teamIDRegexp.MatchString(cfg.TeamID) {
		resp.Diagnostics.AddAttributeError(
			path.Root("team_id"),
			"Invalid Apple Developer Team ID",
			"team_id (or APPLE_TEAM_ID) must be a 10-character uppercase alphanumeric string.",
		)
		return false
	}

	if cfg.AuthMode == ascrunner.AuthModeAPIKey {
		return validateAPIKeyCredentials(cfg, resp)
	}

	if cfg.AppleID == "" {
		resp.Diagnostics.AddAttributeError(
			path.Root("apple_id"),
			"Missing Apple Account email",
			"web_session mode requires apple_id in provider configuration or ASC_WEB_APPLE_ID in the environment.",
		)
		return false
	}
	return true
}

func validateAPIKeyCredentials(cfg ascrunner.Config, resp *provider.ConfigureResponse) bool {
	ok := true
	if cfg.IssuerID == "" {
		resp.Diagnostics.AddAttributeError(
			path.Root("issuer_id"),
			"Missing App Store Connect Issuer ID",
			"api_key mode requires issuer_id in provider configuration or ASC_ISSUER_ID in the environment.",
		)
		ok = false
	}
	if cfg.KeyID == "" {
		resp.Diagnostics.AddAttributeError(
			path.Root("key_id"),
			"Missing App Store Connect Key ID",
			"api_key mode requires key_id in provider configuration or ASC_KEY_ID in the environment.",
		)
		ok = false
	}
	if cfg.PrivateKey == "" {
		resp.Diagnostics.AddAttributeError(
			path.Root("private_key"),
			"Missing App Store Connect Private Key",
			"api_key mode requires private_key in provider configuration or ASC_PRIVATE_KEY in the environment.",
		)
		ok = false
	}
	return ok
}
