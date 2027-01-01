package ascrunner

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strconv"
	"strings"
)

// AgeRatingDeclaration represents an App Store Connect age rating declaration.
type AgeRatingDeclaration struct {
	ID            string
	RawAttributes json.RawMessage
}

// AgeRatingEditInput defines flag values for updating an age rating declaration.
type AgeRatingEditInput struct {
	AllNone bool
	Flags   map[string]any
}

type ageRatingResource struct {
	ID         string          `json:"id"`
	Attributes json.RawMessage `json:"attributes"`
}

// GetAgeRatingDeclaration fetches the age rating declaration for an app.
func (c *Client) GetAgeRatingDeclaration(ctx context.Context, appID string) (*AgeRatingDeclaration, error) {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return nil, err
	}
	var resp struct {
		Data ageRatingResource `json:"data"`
	}
	args := []string{"age-rating", "view", "--app", appID, "--output", "json"}
	if err := c.RunJSON(ctx, args, &resp); err != nil {
		return nil, err
	}
	if resp.Data.ID == "" {
		return nil, fmt.Errorf("%w: age rating declaration for app %q", ErrNotFound, appID)
	}
	return &AgeRatingDeclaration{
		ID:            resp.Data.ID,
		RawAttributes: resp.Data.Attributes,
	}, nil
}

// EditAgeRatingDeclaration updates an age rating declaration by ID.
func (c *Client) EditAgeRatingDeclaration(ctx context.Context, id string, in *AgeRatingEditInput) (*AgeRatingDeclaration, error) {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return nil, err
	}
	args, err := buildAgeRatingEditArgs(id, in)
	if err != nil {
		return nil, err
	}
	var resp struct {
		Data ageRatingResource `json:"data"`
	}
	if err := c.RunJSON(ctx, args, &resp); err != nil {
		return nil, err
	}
	declID := resp.Data.ID
	if declID == "" {
		declID = id
	}
	return &AgeRatingDeclaration{
		ID:            declID,
		RawAttributes: resp.Data.Attributes,
	}, nil
}

func buildAgeRatingEditArgs(id string, in *AgeRatingEditInput) ([]string, error) {
	args := []string{"age-rating", "edit", "--id", id, "--output", "json"}
	if in == nil {
		return args, nil
	}
	if in.AllNone {
		args = append(args, "--all-none")
	}
	if len(in.Flags) == 0 {
		return args, nil
	}
	keys := make([]string, 0, len(in.Flags))
	for k := range in.Flags {
		keys = append(keys, k)
	}
	slices.Sort(keys)
	for _, k := range keys {
		flagName := strings.TrimPrefix(strings.TrimSpace(k), "--")
		if flagName == "" {
			return nil, errors.New("empty age-rating flag name")
		}
		val, err := formatAgeRatingFlagValue(in.Flags[k])
		if err != nil {
			return nil, fmt.Errorf("age-rating flag %q: %w", flagName, err)
		}
		args = append(args, "--"+flagName+"="+val)
	}
	return args, nil
}

func formatAgeRatingFlagValue(v any) (string, error) {
	switch typed := v.(type) {
	case bool:
		return strconv.FormatBool(typed), nil
	case string:
		return typed, nil
	case float64:
		return strconv.FormatFloat(typed, 'f', -1, 64), nil
	default:
		return "", fmt.Errorf("unsupported value type %T (expected string or bool)", v)
	}
}

// AppCategories represents primary and secondary App Store categories on an appInfo record.
type AppCategories struct {
	AppInfoID               string
	PrimaryCategory         string
	PrimarySubcategoryOne   string
	PrimarySubcategoryTwo   string
	SecondaryCategory       string
	SecondarySubcategoryOne string
	SecondarySubcategoryTwo string
}

type categoryRelationship struct {
	Data *struct {
		ID string `json:"id"`
	} `json:"data"`
}

func (r categoryRelationship) id() string {
	if r.Data == nil {
		return ""
	}
	return r.Data.ID
}

type appInfoCategoriesResource struct {
	ID            string `json:"id"`
	Relationships struct {
		PrimaryCategory         categoryRelationship `json:"primaryCategory"`
		PrimarySubcategoryOne   categoryRelationship `json:"primarySubcategoryOne"`
		PrimarySubcategoryTwo   categoryRelationship `json:"primarySubcategoryTwo"`
		SecondaryCategory       categoryRelationship `json:"secondaryCategory"`
		SecondarySubcategoryOne categoryRelationship `json:"secondarySubcategoryOne"`
		SecondarySubcategoryTwo categoryRelationship `json:"secondarySubcategoryTwo"`
	} `json:"relationships"`
}

func (r *appInfoCategoriesResource) toAppCategories() AppCategories {
	return AppCategories{
		AppInfoID:               r.ID,
		PrimaryCategory:         r.Relationships.PrimaryCategory.id(),
		PrimarySubcategoryOne:   r.Relationships.PrimarySubcategoryOne.id(),
		PrimarySubcategoryTwo:   r.Relationships.PrimarySubcategoryTwo.id(),
		SecondaryCategory:       r.Relationships.SecondaryCategory.id(),
		SecondarySubcategoryOne: r.Relationships.SecondarySubcategoryOne.id(),
		SecondarySubcategoryTwo: r.Relationships.SecondarySubcategoryTwo.id(),
	}
}

func decodeAppCategories(rawData json.RawMessage) (AppCategories, bool, error) {
	trimmed := bytes.TrimSpace(rawData)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) {
		return AppCategories{}, false, nil
	}
	if trimmed[0] == '[' {
		var items []appInfoCategoriesResource
		if err := json.Unmarshal(trimmed, &items); err != nil {
			return AppCategories{}, false, fmt.Errorf("decode app info categories list: %w", err)
		}
		if len(items) == 0 {
			return AppCategories{}, false, nil
		}
		return items[0].toAppCategories(), true, nil
	}
	var item appInfoCategoriesResource
	if err := json.Unmarshal(trimmed, &item); err != nil {
		return AppCategories{}, false, fmt.Errorf("decode app info categories: %w", err)
	}
	return item.toAppCategories(), true, nil
}

// GetAppCategories fetches the appInfo ID and category relationships for an app.
func (c *Client) GetAppCategories(ctx context.Context, appID string) (*AppCategories, error) {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return nil, err
	}
	var resp struct {
		Data json.RawMessage `json:"data"`
	}
	args := []string{"apps", "info", "relationships", "view", "--app", appID, "--output", "json"}
	if err := c.RunJSON(ctx, args, &resp); err != nil {
		return nil, err
	}
	cat, ok, err := decodeAppCategories(resp.Data)
	if err != nil {
		return nil, err
	}
	if !ok || cat.AppInfoID == "" {
		return nil, fmt.Errorf("%w: app info categories for app %q", ErrNotFound, appID)
	}
	return &cat, nil
}

// SetAppCategories updates primary and secondary categories for an app.
func (c *Client) SetAppCategories(ctx context.Context, appID string, in *AppCategories) (*AppCategories, error) {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return nil, err
	}
	args := []string{
		"categories", "set",
		"--app", appID,
		"--primary", in.PrimaryCategory,
		"--output", "json",
	}
	args = appendOptionalFlag(args, "--primary-subcategory-one", in.PrimarySubcategoryOne)
	args = appendOptionalFlag(args, "--primary-subcategory-two", in.PrimarySubcategoryTwo)
	args = appendOptionalFlag(args, "--secondary", in.SecondaryCategory)
	args = appendOptionalFlag(args, "--secondary-subcategory-one", in.SecondarySubcategoryOne)
	args = appendOptionalFlag(args, "--secondary-subcategory-two", in.SecondarySubcategoryTwo)

	var resp struct {
		Data json.RawMessage `json:"data"`
	}
	if err := c.RunJSON(ctx, args, &resp); err != nil {
		return nil, err
	}
	cat, ok, err := decodeAppCategories(resp.Data)
	if err != nil {
		return nil, err
	}
	if !ok {
		return &AppCategories{}, nil
	}
	return &cat, nil
}

// EULA represents an App Store Connect End User License Agreement.
type EULA struct {
	ID            string
	AppID         string
	AgreementText string
	Territories   []string
}

type eulaResource struct {
	ID         string `json:"id"`
	Attributes struct {
		AgreementText string `json:"agreementText"`
	} `json:"attributes"`
	Relationships struct {
		App struct {
			Data *struct {
				ID string `json:"id"`
			} `json:"data"`
		} `json:"app"`
		Territories struct {
			Data []struct {
				ID string `json:"id"`
			} `json:"data"`
		} `json:"territories"`
	} `json:"relationships"`
}

func (r *eulaResource) toEULA() EULA {
	appID := ""
	if r.Relationships.App.Data != nil {
		appID = r.Relationships.App.Data.ID
	}
	territories := make([]string, 0, len(r.Relationships.Territories.Data))
	for _, t := range r.Relationships.Territories.Data {
		if t.ID != "" {
			territories = append(territories, t.ID)
		}
	}
	slices.Sort(territories)
	return EULA{
		ID:            r.ID,
		AppID:         appID,
		AgreementText: r.Attributes.AgreementText,
		Territories:   territories,
	}
}

// GetEULA fetches an EULA by ID.
func (c *Client) GetEULA(ctx context.Context, id string) (*EULA, error) {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return nil, err
	}
	var resp struct {
		Data eulaResource `json:"data"`
	}
	if err := c.RunJSON(ctx, []string{"eula", "view", "--id", id, "--output", "json"}, &resp); err != nil {
		return nil, err
	}
	if resp.Data.ID == "" {
		return nil, fmt.Errorf("%w: eula %q", ErrNotFound, id)
	}
	e := resp.Data.toEULA()
	return &e, nil
}

// CreateEULA creates a custom End User License Agreement for an app.
func (c *Client) CreateEULA(ctx context.Context, appID, agreementText string, territories []string) (*EULA, error) {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return nil, err
	}
	args := []string{
		"eula", "create",
		"--app", appID,
		"--agreement-text", agreementText,
		"--territory", sortedCSV(territories),
		"--output", "json",
	}
	var resp struct {
		Data eulaResource `json:"data"`
	}
	if err := c.RunJSON(ctx, args, &resp); err != nil {
		return nil, err
	}
	e := resp.Data.toEULA()
	return &e, nil
}

// UpdateEULA updates an existing End User License Agreement.
func (c *Client) UpdateEULA(ctx context.Context, id, agreementText string, territories []string) (*EULA, error) {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return nil, err
	}
	args := []string{
		"eula", "update",
		"--id", id,
		"--agreement-text", agreementText,
		"--territory", sortedCSV(territories),
		"--output", "json",
	}
	var resp struct {
		Data eulaResource `json:"data"`
	}
	if err := c.RunJSON(ctx, args, &resp); err != nil {
		return nil, err
	}
	e := resp.Data.toEULA()
	return &e, nil
}

// DeleteEULA deletes an End User License Agreement by ID.
func (c *Client) DeleteEULA(ctx context.Context, id string) error {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return err
	}
	_, err := c.Run(ctx, []string{"eula", "delete", "--id", id, "--confirm", "--output", "json"})
	return err
}

func sortedCSV(items []string) string {
	copied := make([]string, len(items))
	copy(copied, items)
	slices.Sort(copied)
	return strings.Join(copied, ",")
}

// AccessibilityDeclaration represents an App Store Connect accessibility declaration.
type AccessibilityDeclaration struct {
	ID                                     string
	AppID                                  string
	DeviceFamily                           string
	State                                  string
	SupportsAudioDescriptions              *bool
	SupportsCaptions                       *bool
	SupportsDarkInterface                  *bool
	SupportsDifferentiateWithoutColorAlone *bool
	SupportsLargerText                     *bool
	SupportsReducedMotion                  *bool
	SupportsSufficientContrast             *bool
	SupportsVoiceControl                   *bool
	SupportsVoiceover                      *bool
}

// AccessibilityDeclarationInput defines attributes for creating or updating an accessibility declaration.
type AccessibilityDeclarationInput struct {
	AppID                                  string
	DeviceFamily                           string
	Publish                                *bool
	SupportsAudioDescriptions              *bool
	SupportsCaptions                       *bool
	SupportsDarkInterface                  *bool
	SupportsDifferentiateWithoutColorAlone *bool
	SupportsLargerText                     *bool
	SupportsReducedMotion                  *bool
	SupportsSufficientContrast             *bool
	SupportsVoiceControl                   *bool
	SupportsVoiceover                      *bool
}

type accessibilityDeclarationResource struct {
	ID         string `json:"id"`
	Attributes struct {
		DeviceFamily                           string `json:"deviceFamily"`
		State                                  string `json:"state"`
		SupportsAudioDescriptions              *bool  `json:"supportsAudioDescriptions"`
		SupportsCaptions                       *bool  `json:"supportsCaptions"`
		SupportsDarkInterface                  *bool  `json:"supportsDarkInterface"`
		SupportsDifferentiateWithoutColorAlone *bool  `json:"supportsDifferentiateWithoutColorAlone"`
		SupportsLargerText                     *bool  `json:"supportsLargerText"`
		SupportsReducedMotion                  *bool  `json:"supportsReducedMotion"`
		SupportsSufficientContrast             *bool  `json:"supportsSufficientContrast"`
		SupportsVoiceControl                   *bool  `json:"supportsVoiceControl"`
		SupportsVoiceover                      *bool  `json:"supportsVoiceover"`
	} `json:"attributes"`
	Relationships struct {
		App struct {
			Data *struct {
				ID string `json:"id"`
			} `json:"data"`
		} `json:"app"`
	} `json:"relationships"`
}

func (r *accessibilityDeclarationResource) toDeclaration() AccessibilityDeclaration {
	appID := ""
	if r.Relationships.App.Data != nil {
		appID = r.Relationships.App.Data.ID
	}
	return AccessibilityDeclaration{
		ID:                                     r.ID,
		AppID:                                  appID,
		DeviceFamily:                           r.Attributes.DeviceFamily,
		State:                                  r.Attributes.State,
		SupportsAudioDescriptions:              r.Attributes.SupportsAudioDescriptions,
		SupportsCaptions:                       r.Attributes.SupportsCaptions,
		SupportsDarkInterface:                  r.Attributes.SupportsDarkInterface,
		SupportsDifferentiateWithoutColorAlone: r.Attributes.SupportsDifferentiateWithoutColorAlone,
		SupportsLargerText:                     r.Attributes.SupportsLargerText,
		SupportsReducedMotion:                  r.Attributes.SupportsReducedMotion,
		SupportsSufficientContrast:             r.Attributes.SupportsSufficientContrast,
		SupportsVoiceControl:                   r.Attributes.SupportsVoiceControl,
		SupportsVoiceover:                      r.Attributes.SupportsVoiceover,
	}
}

// GetAccessibilityDeclaration fetches an accessibility declaration by ID.
func (c *Client) GetAccessibilityDeclaration(ctx context.Context, id string) (*AccessibilityDeclaration, error) {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return nil, err
	}
	var resp struct {
		Data accessibilityDeclarationResource `json:"data"`
	}
	if err := c.RunJSON(ctx, []string{"accessibility", "view", "--id", id, "--output", "json"}, &resp); err != nil {
		return nil, err
	}
	if resp.Data.ID == "" {
		return nil, fmt.Errorf("%w: accessibility declaration %q", ErrNotFound, id)
	}
	decl := resp.Data.toDeclaration()
	return &decl, nil
}

// CreateAccessibilityDeclaration creates a new accessibility declaration for an app and device family.
func (c *Client) CreateAccessibilityDeclaration(ctx context.Context, in *AccessibilityDeclarationInput) (*AccessibilityDeclaration, error) {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return nil, err
	}
	args := []string{
		"accessibility", "create",
		"--app", in.AppID,
		"--device-family", in.DeviceFamily,
		"--output", "json",
	}
	args = appendAccessibilitySupportFlags(args, in)
	var resp struct {
		Data accessibilityDeclarationResource `json:"data"`
	}
	if err := c.RunJSON(ctx, args, &resp); err != nil {
		return nil, err
	}
	decl := resp.Data.toDeclaration()
	return &decl, nil
}

// UpdateAccessibilityDeclaration updates an existing accessibility declaration by ID.
func (c *Client) UpdateAccessibilityDeclaration(ctx context.Context, id string, in *AccessibilityDeclarationInput) (*AccessibilityDeclaration, error) {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return nil, err
	}
	args := []string{
		"accessibility", "update",
		"--id", id,
		"--output", "json",
	}
	if in.Publish != nil {
		args = append(args, "--publish="+strconv.FormatBool(*in.Publish))
	}
	args = appendAccessibilitySupportFlags(args, in)
	var resp struct {
		Data accessibilityDeclarationResource `json:"data"`
	}
	if err := c.RunJSON(ctx, args, &resp); err != nil {
		return nil, err
	}
	decl := resp.Data.toDeclaration()
	return &decl, nil
}

// DeleteAccessibilityDeclaration deletes an accessibility declaration by ID.
func (c *Client) DeleteAccessibilityDeclaration(ctx context.Context, id string) error {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return err
	}
	_, err := c.Run(ctx, []string{"accessibility", "delete", "--id", id, "--confirm", "--output", "json"})
	return err
}

func appendAccessibilitySupportFlags(args []string, in *AccessibilityDeclarationInput) []string {
	flags := []struct {
		name string
		val  *bool
	}{
		{"--supports-audio-descriptions", in.SupportsAudioDescriptions},
		{"--supports-captions", in.SupportsCaptions},
		{"--supports-dark-interface", in.SupportsDarkInterface},
		{"--supports-differentiate-without-color-alone", in.SupportsDifferentiateWithoutColorAlone},
		{"--supports-larger-text", in.SupportsLargerText},
		{"--supports-reduced-motion", in.SupportsReducedMotion},
		{"--supports-sufficient-contrast", in.SupportsSufficientContrast},
		{"--supports-voice-control", in.SupportsVoiceControl},
		{"--supports-voiceover", in.SupportsVoiceover},
	}
	for _, f := range flags {
		if f.val != nil {
			args = append(args, f.name+"="+strconv.FormatBool(*f.val))
		}
	}
	return args
}
