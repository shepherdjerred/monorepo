package ascrunner

import (
	"context"
	"fmt"
	"strconv"
	"strings"
)

// App represents an App Store Connect application record.
type App struct {
	ID            string
	Name          string
	BundleID      string
	SKU           string
	PrimaryLocale string
}

type appResource struct {
	ID         string `json:"id"`
	Attributes struct {
		Name          string `json:"name"`
		BundleID      string `json:"bundleId"`
		SKU           string `json:"sku"`
		PrimaryLocale string `json:"primaryLocale"`
	} `json:"attributes"`
}

func (r *appResource) toApp() App {
	return App{
		ID:            r.ID,
		Name:          r.Attributes.Name,
		BundleID:      r.Attributes.BundleID,
		SKU:           r.Attributes.SKU,
		PrimaryLocale: r.Attributes.PrimaryLocale,
	}
}

// GetApp fetches one App Store Connect app by ID.
func (c *Client) GetApp(ctx context.Context, id string) (*App, error) {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return nil, err
	}
	var resp struct {
		Data appResource `json:"data"`
	}
	if err := c.RunJSON(ctx, []string{"apps", "view", "--id", id, "--output", "json"}, &resp); err != nil {
		return nil, err
	}
	if resp.Data.ID == "" {
		return nil, fmt.Errorf("%w: app %q", ErrNotFound, id)
	}
	a := resp.Data.toApp()
	return &a, nil
}

// FindAppByBundleID resolves an App Store Connect app by exact bundle identifier.
func (c *Client) FindAppByBundleID(ctx context.Context, bundleID string) (*App, error) {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return nil, err
	}
	var resp struct {
		Data []appResource `json:"data"`
	}
	args := []string{"apps", "list", "--bundle-id", bundleID, "--paginate", "--output", "json"}
	if err := c.RunJSON(ctx, args, &resp); err != nil {
		return nil, err
	}
	for i := range resp.Data {
		if resp.Data[i].Attributes.BundleID == bundleID {
			a := resp.Data[i].toApp()
			return &a, nil
		}
	}
	return nil, fmt.Errorf("%w: app for bundle id %q", ErrNotFound, bundleID)
}

// UpdateAppPrimaryLocale updates an app's primary locale in-place.
func (c *Client) UpdateAppPrimaryLocale(ctx context.Context, appID, primaryLocale string) (*App, error) {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return nil, err
	}
	var resp struct {
		Data appResource `json:"data"`
	}
	args := []string{"apps", "update", "--id", appID, "--primary-locale", primaryLocale, "--output", "json"}
	if err := c.RunJSON(ctx, args, &resp); err != nil {
		return nil, err
	}
	a := resp.Data.toApp()
	return &a, nil
}

// AppVersionMetadata represents localized App Store metadata fields for an app.
type AppVersionMetadata struct {
	Locale          string
	Description     string
	Keywords        string
	SupportURL      string
	MarketingURL    string
	PromotionalText string
	WhatsNew        string
}

// GetAppVersionMetadata fetches localized App Store version metadata for an app+locale.
func (c *Client) GetAppVersionMetadata(ctx context.Context, appID, locale string) (*AppVersionMetadata, error) {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return nil, err
	}
	var resp struct {
		Data []struct {
			Attributes struct {
				Locale          string `json:"locale"`
				Description     string `json:"description"`
				Keywords        string `json:"keywords"`
				SupportURL      string `json:"supportUrl"`
				MarketingURL    string `json:"marketingUrl"`
				PromotionalText string `json:"promotionalText"`
				WhatsNew        string `json:"whatsNew"`
			} `json:"attributes"`
		} `json:"data"`
	}
	args := []string{"apps", "info", "view", "--app", appID, "--output", "json"}
	if err := c.RunJSON(ctx, args, &resp); err != nil {
		return nil, err
	}
	for _, item := range resp.Data {
		if item.Attributes.Locale == locale {
			return &AppVersionMetadata{
				Locale:          item.Attributes.Locale,
				Description:     item.Attributes.Description,
				Keywords:        item.Attributes.Keywords,
				SupportURL:      item.Attributes.SupportURL,
				MarketingURL:    item.Attributes.MarketingURL,
				PromotionalText: item.Attributes.PromotionalText,
				WhatsNew:        item.Attributes.WhatsNew,
			}, nil
		}
	}
	return &AppVersionMetadata{Locale: locale}, nil
}

// EditAppVersionMetadata updates localized App Store metadata fields for an app+locale.
func (c *Client) EditAppVersionMetadata(ctx context.Context, appID string, in *AppVersionMetadata) error {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return err
	}
	args := []string{"apps", "info", "edit", "--app", appID, "--locale", in.Locale, "--output", "json"}
	args = appendOptionalFlag(args, "--description", in.Description)
	args = appendOptionalFlag(args, "--keywords", in.Keywords)
	args = appendOptionalFlag(args, "--support-url", in.SupportURL)
	args = appendOptionalFlag(args, "--marketing-url", in.MarketingURL)
	args = appendOptionalFlag(args, "--promotional-text", in.PromotionalText)
	args = appendOptionalFlag(args, "--whats-new", in.WhatsNew)
	_, err := c.Run(ctx, args)
	return err
}

func appendOptionalFlag(args []string, flagName, value string) []string {
	if value != "" {
		return append(args, flagName, value)
	}
	return args
}

// Webhook represents an official App Store Connect webhook.
type Webhook struct {
	ID         string
	Name       string
	URL        string
	Enabled    bool
	EventTypes []string
}

type webhookResource struct {
	ID         string `json:"id"`
	Attributes struct {
		Name       string   `json:"name"`
		URL        string   `json:"url"`
		Enabled    bool     `json:"enabled"`
		EventTypes []string `json:"eventTypes"`
	} `json:"attributes"`
}

func (r *webhookResource) toWebhook() Webhook {
	return Webhook{
		ID:         r.ID,
		Name:       r.Attributes.Name,
		URL:        r.Attributes.URL,
		Enabled:    r.Attributes.Enabled,
		EventTypes: r.Attributes.EventTypes,
	}
}

// GetWebhook fetches one official ASC webhook by ID.
func (c *Client) GetWebhook(ctx context.Context, id string) (*Webhook, error) {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return nil, err
	}
	var resp struct {
		Data webhookResource `json:"data"`
	}
	if err := c.RunJSON(ctx, []string{"webhooks", "view", "--webhook-id", id, "--output", "json"}, &resp); err != nil {
		return nil, err
	}
	if resp.Data.ID == "" {
		return nil, fmt.Errorf("%w: webhook %q", ErrNotFound, id)
	}
	w := resp.Data.toWebhook()
	return &w, nil
}

// CreateWebhook registers an official ASC webhook for an app.
func (c *Client) CreateWebhook(ctx context.Context, appID, name, targetURL, secret string, events []string, enabled bool) (*Webhook, error) {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return nil, err
	}
	args := []string{
		"webhooks", "create",
		"--app", appID,
		"--name", name,
		"--url", targetURL,
		"--secret", secret,
		"--events", strings.Join(events, ","),
		"--enabled", strconv.FormatBool(enabled),
		"--output", "json",
	}
	var resp struct {
		Data webhookResource `json:"data"`
	}
	if err := c.RunJSON(ctx, args, &resp, secret); err != nil {
		return nil, err
	}
	w := resp.Data.toWebhook()
	return &w, nil
}

// UpdateWebhook updates an official ASC webhook in-place.
func (c *Client) UpdateWebhook(ctx context.Context, id, name, targetURL, secret string, events []string, enabled bool) (*Webhook, error) {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return nil, err
	}
	args := []string{
		"webhooks", "update",
		"--webhook-id", id,
		"--name", name,
		"--url", targetURL,
		"--events", strings.Join(events, ","),
		"--enabled", strconv.FormatBool(enabled),
		"--output", "json",
	}
	if secret != "" {
		args = append(args, "--secret", secret)
	}
	var resp struct {
		Data webhookResource `json:"data"`
	}
	if err := c.RunJSON(ctx, args, &resp, secret); err != nil {
		return nil, err
	}
	w := resp.Data.toWebhook()
	return &w, nil
}

// DeleteWebhook removes an official ASC webhook.
func (c *Client) DeleteWebhook(ctx context.Context, id string) error {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return err
	}
	_, err := c.Run(ctx, []string{"webhooks", "delete", "--webhook-id", id, "--confirm", "--output", "json"})
	return err
}

// CIProduct represents an Xcode Cloud product linked to an App Store Connect app.
type CIProduct struct {
	ID                  string
	Name                string
	ProductType         string
	PrimaryRepositoryID string
}

// FindCIProductByApp resolves the Xcode Cloud product for an app ID or bundle ID.
func (c *Client) FindCIProductByApp(ctx context.Context, appSelector string) (*CIProduct, error) {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return nil, err
	}
	var resp struct {
		Data []struct {
			ID         string `json:"id"`
			Attributes struct {
				Name        string `json:"name"`
				ProductType string `json:"productType"`
			} `json:"attributes"`
			Relationships struct {
				PrimaryRepositories struct {
					Data []struct {
						ID string `json:"id"`
					} `json:"data"`
				} `json:"primaryRepositories"`
			} `json:"relationships"`
		} `json:"data"`
	}
	args := []string{
		"xcode-cloud", "products", "list",
		"--app", appSelector,
		"--include", "primaryRepositories",
		"--paginate",
		"--output", "json",
	}
	if err := c.RunJSON(ctx, args, &resp); err != nil {
		return nil, err
	}
	if len(resp.Data) == 0 {
		return nil, fmt.Errorf("%w: ci product for app %q", ErrNotFound, appSelector)
	}
	first := resp.Data[0]
	repoID := ""
	if len(first.Relationships.PrimaryRepositories.Data) > 0 {
		repoID = first.Relationships.PrimaryRepositories.Data[0].ID
	}
	return &CIProduct{
		ID:                  first.ID,
		Name:                first.Attributes.Name,
		ProductType:         first.Attributes.ProductType,
		PrimaryRepositoryID: repoID,
	}, nil
}

// Certificate represents a read-only signing certificate inventory entry.
type Certificate struct {
	ID              string
	Name            string
	CertificateType string
	SerialNumber    string
	ExpirationDate  string
	DisplayName     string
}

// ListCertificates lists signing certificates for the Apple Developer team.
func (c *Client) ListCertificates(ctx context.Context, certType string) ([]Certificate, error) {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return nil, err
	}
	args := []string{"certificates", "list", "--paginate", "--output", "json"}
	if certType != "" {
		args = append(args, "--certificate-type", certType)
	}
	var resp struct {
		Data []struct {
			ID         string `json:"id"`
			Attributes struct {
				Name            string `json:"name"`
				CertificateType string `json:"certificateType"`
				SerialNumber    string `json:"serialNumber"`
				ExpirationDate  string `json:"expirationDate"`
				DisplayName     string `json:"displayName"`
			} `json:"attributes"`
		} `json:"data"`
	}
	if err := c.RunJSON(ctx, args, &resp); err != nil {
		return nil, err
	}
	out := make([]Certificate, 0, len(resp.Data))
	for _, item := range resp.Data {
		out = append(out, Certificate{
			ID:              item.ID,
			Name:            item.Attributes.Name,
			CertificateType: item.Attributes.CertificateType,
			SerialNumber:    item.Attributes.SerialNumber,
			ExpirationDate:  item.Attributes.ExpirationDate,
			DisplayName:     item.Attributes.DisplayName,
		})
	}
	return out, nil
}

// Profile represents a read-only provisioning profile inventory entry.
type Profile struct {
	ID             string
	Name           string
	ProfileType    string
	ProfileState   string
	UUID           string
	ExpirationDate string
	BundleID       string
}

// ListProfiles lists provisioning profiles for the Apple Developer team.
func (c *Client) ListProfiles(ctx context.Context, profileType string) ([]Profile, error) {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return nil, err
	}
	args := []string{"profiles", "list", "--paginate", "--output", "json"}
	if profileType != "" {
		args = append(args, "--profile-type", profileType)
	}
	var resp struct {
		Data []struct {
			ID         string `json:"id"`
			Attributes struct {
				Name           string `json:"name"`
				ProfileType    string `json:"profileType"`
				ProfileState   string `json:"profileState"`
				UUID           string `json:"uuid"`
				ExpirationDate string `json:"expirationDate"`
			} `json:"attributes"`
			Relationships struct {
				BundleID struct {
					Data struct {
						ID string `json:"id"`
					} `json:"data"`
				} `json:"bundleId"`
			} `json:"relationships"`
		} `json:"data"`
	}
	if err := c.RunJSON(ctx, args, &resp); err != nil {
		return nil, err
	}
	out := make([]Profile, 0, len(resp.Data))
	for _, item := range resp.Data {
		out = append(out, Profile{
			ID:             item.ID,
			Name:           item.Attributes.Name,
			ProfileType:    item.Attributes.ProfileType,
			ProfileState:   item.Attributes.ProfileState,
			UUID:           item.Attributes.UUID,
			ExpirationDate: item.Attributes.ExpirationDate,
			BundleID:       item.Relationships.BundleID.Data.ID,
		})
	}
	return out, nil
}

// Device represents a read-only registered test device entry.
type Device struct {
	ID       string
	Name     string
	UDID     string
	Platform string
	Status   string
	Model    string
}

// ListDevices lists registered Apple test devices.
func (c *Client) ListDevices(ctx context.Context) ([]Device, error) {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return nil, err
	}
	var resp struct {
		Data []struct {
			ID         string `json:"id"`
			Attributes struct {
				Name     string `json:"name"`
				UDID     string `json:"udid"`
				Platform string `json:"platform"`
				Status   string `json:"status"`
				Model    string `json:"model"`
			} `json:"attributes"`
		} `json:"data"`
	}
	if err := c.RunJSON(ctx, []string{"devices", "list", "--paginate", "--output", "json"}, &resp); err != nil {
		return nil, err
	}
	out := make([]Device, 0, len(resp.Data))
	for _, item := range resp.Data {
		out = append(out, Device{
			ID:       item.ID,
			Name:     item.Attributes.Name,
			UDID:     item.Attributes.UDID,
			Platform: item.Attributes.Platform,
			Status:   item.Attributes.Status,
			Model:    item.Attributes.Model,
		})
	}
	return out, nil
}
