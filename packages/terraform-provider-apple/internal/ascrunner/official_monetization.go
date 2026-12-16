package ascrunner

import (
	"context"
	"fmt"
	"strconv"
)

// AppAvailability represents an App Store Connect app availability v2 record.
type AppAvailability struct {
	ID                        string
	AvailableInNewTerritories bool
}

// AppAvailabilityInput defines territory and availability settings for an app.
type AppAvailabilityInput struct {
	AppID                     string
	AvailableInNewTerritories bool
	Available                 bool
	Territories               []string
}

type appAvailabilityResource struct {
	ID         string `json:"id"`
	Attributes struct {
		AvailableInNewTerritories bool `json:"availableInNewTerritories"`
	} `json:"attributes"`
}

func (r *appAvailabilityResource) toAvailability() AppAvailability {
	return AppAvailability{
		ID:                        r.ID,
		AvailableInNewTerritories: r.Attributes.AvailableInNewTerritories,
	}
}

// GetAppAvailability fetches the current app availability record for an app.
func (c *Client) GetAppAvailability(ctx context.Context, appID string) (*AppAvailability, error) {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return nil, err
	}
	var resp struct {
		Data appAvailabilityResource `json:"data"`
	}
	args := []string{"pricing", "availability", "view", "--app", appID, "--output", "json"}
	if err := c.RunJSON(ctx, args, &resp); err != nil {
		return nil, err
	}
	if resp.Data.ID == "" {
		return nil, fmt.Errorf("%w: app availability for app %q", ErrNotFound, appID)
	}
	avail := resp.Data.toAvailability()
	return &avail, nil
}

// CreateAppAvailability initializes or updates an app availability record via --if-exists update.
func (c *Client) CreateAppAvailability(ctx context.Context, in *AppAvailabilityInput) (*AppAvailability, error) {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return nil, err
	}
	args := []string{
		"pricing", "availability", "create",
		"--app", in.AppID,
		"--available=" + strconv.FormatBool(in.Available),
		"--available-in-new-territories=" + strconv.FormatBool(in.AvailableInNewTerritories),
		"--if-exists", "update",
		"--output", "json",
	}
	args = appendTerritoryScopeFlags(args, in.Territories)

	var resp struct {
		Data appAvailabilityResource `json:"data"`
	}
	if err := c.RunJSON(ctx, args, &resp); err != nil {
		return nil, err
	}
	avail := resp.Data.toAvailability()
	return &avail, nil
}

// EditAppAvailability updates territory availability on an existing app availability record.
func (c *Client) EditAppAvailability(ctx context.Context, in *AppAvailabilityInput) (*AppAvailability, error) {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return nil, err
	}
	args := []string{
		"pricing", "availability", "edit",
		"--app", in.AppID,
		"--available=" + strconv.FormatBool(in.Available),
		"--output", "json",
	}
	args = appendTerritoryScopeFlags(args, in.Territories)

	var resp struct {
		Data appAvailabilityResource `json:"data"`
	}
	if err := c.RunJSON(ctx, args, &resp); err != nil {
		return nil, err
	}
	avail := resp.Data.toAvailability()
	return &avail, nil
}

func appendTerritoryScopeFlags(args, territories []string) []string {
	if len(territories) == 0 {
		return append(args, "--all-territories")
	}
	return append(args, "--territory", sortedCSV(territories))
}

// AppPriceSchedule represents an App Store Connect app price schedule.
type AppPriceSchedule struct {
	ID            string
	BaseTerritory string
}

// AppPriceScheduleInput defines inputs for creating/replacing an app price schedule.
type AppPriceScheduleInput struct {
	AppID         string
	BaseTerritory string
	Free          bool
	Price         string
	Tier          int64
	PricePointID  string
	StartDate     string
}

type appPriceScheduleResource struct {
	ID            string `json:"id"`
	Relationships struct {
		BaseTerritory struct {
			Data *struct {
				ID string `json:"id"`
			} `json:"data"`
		} `json:"baseTerritory"`
	} `json:"relationships"`
}

func (r *appPriceScheduleResource) toPriceSchedule() AppPriceSchedule {
	baseTerritory := ""
	if r.Relationships.BaseTerritory.Data != nil {
		baseTerritory = r.Relationships.BaseTerritory.Data.ID
	}
	return AppPriceSchedule{
		ID:            r.ID,
		BaseTerritory: baseTerritory,
	}
}

// GetAppPriceSchedule fetches the current price schedule for an app.
func (c *Client) GetAppPriceSchedule(ctx context.Context, appID string) (*AppPriceSchedule, error) {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return nil, err
	}
	var resp struct {
		Data appPriceScheduleResource `json:"data"`
	}
	args := []string{"pricing", "schedule", "view", "--app", appID, "--output", "json"}
	if err := c.RunJSON(ctx, args, &resp); err != nil {
		return nil, err
	}
	if resp.Data.ID == "" {
		return nil, fmt.Errorf("%w: app price schedule for app %q", ErrNotFound, appID)
	}
	sched := resp.Data.toPriceSchedule()
	return &sched, nil
}

// CreateAppPriceSchedule creates or replaces an app price schedule.
func (c *Client) CreateAppPriceSchedule(ctx context.Context, in *AppPriceScheduleInput) (*AppPriceSchedule, error) {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return nil, err
	}
	args := buildPriceScheduleArgs(in)
	var resp struct {
		Data appPriceScheduleResource `json:"data"`
	}
	if err := c.RunJSON(ctx, args, &resp); err != nil {
		return nil, err
	}
	sched := resp.Data.toPriceSchedule()
	return &sched, nil
}

func buildPriceScheduleArgs(in *AppPriceScheduleInput) []string {
	args := []string{
		"pricing", "schedule", "create",
		"--app", in.AppID,
		"--base-territory", in.BaseTerritory,
		"--output", "json",
	}
	switch {
	case in.Free:
		args = append(args, "--free")
	case in.Price != "":
		args = append(args, "--price", in.Price)
	case in.Tier > 0:
		args = append(args, "--tier", strconv.FormatInt(in.Tier, 10))
	case in.PricePointID != "":
		args = append(args, "--price-point", in.PricePointID)
	}
	args = appendOptionalFlag(args, "--start-date", in.StartDate)
	return args
}

// SubscriptionGroup represents an App Store Connect auto-renewable subscription group.
type SubscriptionGroup struct {
	ID            string
	ReferenceName string
}

type subscriptionGroupResource struct {
	ID         string `json:"id"`
	Attributes struct {
		ReferenceName string `json:"referenceName"`
	} `json:"attributes"`
}

func (r *subscriptionGroupResource) toGroup() SubscriptionGroup {
	return SubscriptionGroup{
		ID:            r.ID,
		ReferenceName: r.Attributes.ReferenceName,
	}
}

// GetSubscriptionGroup fetches a subscription group by ID.
func (c *Client) GetSubscriptionGroup(ctx context.Context, id string) (*SubscriptionGroup, error) {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return nil, err
	}
	var resp struct {
		Data subscriptionGroupResource `json:"data"`
	}
	args := []string{"subscriptions", "groups", "view", "--id", id, "--output", "json"}
	if err := c.RunJSON(ctx, args, &resp); err != nil {
		return nil, err
	}
	if resp.Data.ID == "" {
		return nil, fmt.Errorf("%w: subscription group %q", ErrNotFound, id)
	}
	g := resp.Data.toGroup()
	return &g, nil
}

// CreateSubscriptionGroup creates a subscription group for an app.
func (c *Client) CreateSubscriptionGroup(ctx context.Context, appID, referenceName string) (*SubscriptionGroup, error) {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return nil, err
	}
	var resp struct {
		Data subscriptionGroupResource `json:"data"`
	}
	args := []string{
		"subscriptions", "groups", "create",
		"--app", appID,
		"--reference-name", referenceName,
		"--output", "json",
	}
	if err := c.RunJSON(ctx, args, &resp); err != nil {
		return nil, err
	}
	g := resp.Data.toGroup()
	return &g, nil
}

// UpdateSubscriptionGroup updates a subscription group's reference name.
func (c *Client) UpdateSubscriptionGroup(ctx context.Context, id, referenceName string) (*SubscriptionGroup, error) {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return nil, err
	}
	var resp struct {
		Data subscriptionGroupResource `json:"data"`
	}
	args := []string{
		"subscriptions", "groups", "update",
		"--id", id,
		"--reference-name", referenceName,
		"--output", "json",
	}
	if err := c.RunJSON(ctx, args, &resp); err != nil {
		return nil, err
	}
	g := resp.Data.toGroup()
	return &g, nil
}

// DeleteSubscriptionGroup deletes a subscription group by ID.
func (c *Client) DeleteSubscriptionGroup(ctx context.Context, id string) error {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return err
	}
	_, err := c.Run(ctx, []string{"subscriptions", "groups", "delete", "--id", id, "--confirm", "--output", "json"})
	return err
}

// Subscription represents an App Store Connect auto-renewable subscription.
type Subscription struct {
	ID                 string
	ProductID          string
	ReferenceName      string
	SubscriptionPeriod string
	GroupLevel         int64
	FamilySharable     bool
	ReviewNote         string
	State              string
}

// SubscriptionInput defines attributes for creating or updating a subscription.
type SubscriptionInput struct {
	GroupID            string
	ProductID          string
	ReferenceName      string
	SubscriptionPeriod string
	GroupLevel         *int64
	FamilySharable     bool
	ReviewNote         string
}

type subscriptionResource struct {
	ID         string `json:"id"`
	Attributes struct {
		Name               string `json:"name"`
		ReferenceName      string `json:"referenceName"`
		ProductID          string `json:"productId"`
		SubscriptionPeriod string `json:"subscriptionPeriod"`
		GroupLevel         int64  `json:"groupLevel"`
		FamilySharable     bool   `json:"familySharable"`
		ReviewNote         string `json:"reviewNote"`
		State              string `json:"state"`
	} `json:"attributes"`
}

func (r *subscriptionResource) toSubscription() Subscription {
	refName := r.Attributes.Name
	if refName == "" {
		refName = r.Attributes.ReferenceName
	}
	return Subscription{
		ID:                 r.ID,
		ProductID:          r.Attributes.ProductID,
		ReferenceName:      refName,
		SubscriptionPeriod: r.Attributes.SubscriptionPeriod,
		GroupLevel:         r.Attributes.GroupLevel,
		FamilySharable:     r.Attributes.FamilySharable,
		ReviewNote:         r.Attributes.ReviewNote,
		State:              r.Attributes.State,
	}
}

// GetSubscription fetches a subscription by ID.
func (c *Client) GetSubscription(ctx context.Context, id string) (*Subscription, error) {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return nil, err
	}
	var resp struct {
		Data subscriptionResource `json:"data"`
	}
	if err := c.RunJSON(ctx, []string{"subscriptions", "view", "--id", id, "--output", "json"}, &resp); err != nil {
		return nil, err
	}
	if resp.Data.ID == "" {
		return nil, fmt.Errorf("%w: subscription %q", ErrNotFound, id)
	}
	sub := resp.Data.toSubscription()
	return &sub, nil
}

// CreateSubscription creates an auto-renewable subscription in a group.
func (c *Client) CreateSubscription(ctx context.Context, in *SubscriptionInput) (*Subscription, error) {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return nil, err
	}
	args := []string{
		"subscriptions", "create",
		"--group-id", in.GroupID,
		"--product-id", in.ProductID,
		"--reference-name", in.ReferenceName,
		"--subscription-period", in.SubscriptionPeriod,
		"--output", "json",
	}
	args = appendSubscriptionOptionalFlags(args, in)

	var resp struct {
		Data subscriptionResource `json:"data"`
	}
	if err := c.RunJSON(ctx, args, &resp); err != nil {
		return nil, err
	}
	sub := resp.Data.toSubscription()
	return &sub, nil
}

// UpdateSubscription updates an existing auto-renewable subscription.
func (c *Client) UpdateSubscription(ctx context.Context, id string, in *SubscriptionInput) (*Subscription, error) {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return nil, err
	}
	args := []string{
		"subscriptions", "update",
		"--id", id,
		"--reference-name", in.ReferenceName,
		"--subscription-period", in.SubscriptionPeriod,
		"--output", "json",
	}
	args = appendSubscriptionOptionalFlags(args, in)

	var resp struct {
		Data subscriptionResource `json:"data"`
	}
	if err := c.RunJSON(ctx, args, &resp); err != nil {
		return nil, err
	}
	sub := resp.Data.toSubscription()
	return &sub, nil
}

// DeleteSubscription deletes a subscription by ID.
func (c *Client) DeleteSubscription(ctx context.Context, id string) error {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return err
	}
	_, err := c.Run(ctx, []string{"subscriptions", "delete", "--id", id, "--confirm", "--output", "json"})
	return err
}

func appendSubscriptionOptionalFlags(args []string, in *SubscriptionInput) []string {
	if in.GroupLevel != nil && *in.GroupLevel > 0 {
		args = append(args, "--group-level", strconv.FormatInt(*in.GroupLevel, 10))
	}
	if in.FamilySharable {
		args = append(args, "--family-sharable")
	}
	args = appendOptionalFlag(args, "--review-note", in.ReviewNote)
	return args
}

// SubscriptionGracePeriod represents an app's billing grace period configuration.
type SubscriptionGracePeriod struct {
	ID           string
	OptIn        bool
	SandboxOptIn *bool
	Duration     string
	RenewalType  string
}

// SubscriptionGracePeriodInput defines mutable settings for a subscription grace period.
type SubscriptionGracePeriodInput struct {
	OptIn        bool
	SandboxOptIn *bool
	Duration     string
	RenewalType  string
}

type subscriptionGracePeriodResource struct {
	ID         string `json:"id"`
	Attributes struct {
		OptIn        bool   `json:"optIn"`
		SandboxOptIn *bool  `json:"sandboxOptIn"`
		Duration     string `json:"duration"`
		RenewalType  string `json:"renewalType"`
	} `json:"attributes"`
}

func (r *subscriptionGracePeriodResource) toGracePeriod() SubscriptionGracePeriod {
	return SubscriptionGracePeriod{
		ID:           r.ID,
		OptIn:        r.Attributes.OptIn,
		SandboxOptIn: r.Attributes.SandboxOptIn,
		Duration:     r.Attributes.Duration,
		RenewalType:  r.Attributes.RenewalType,
	}
}

// GetSubscriptionGracePeriod fetches the singleton subscription grace period for an app.
func (c *Client) GetSubscriptionGracePeriod(ctx context.Context, appID string) (*SubscriptionGracePeriod, error) {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return nil, err
	}
	var resp struct {
		Data subscriptionGracePeriodResource `json:"data"`
	}
	args := []string{"apps", "subscription-grace-period", "view", "--app", appID, "--output", "json"}
	if err := c.RunJSON(ctx, args, &resp); err != nil {
		return nil, err
	}
	if resp.Data.ID == "" {
		return nil, fmt.Errorf("%w: subscription grace period for app %q", ErrNotFound, appID)
	}
	gp := resp.Data.toGracePeriod()
	return &gp, nil
}

// UpdateSubscriptionGracePeriod updates a subscription grace period by ID.
func (c *Client) UpdateSubscriptionGracePeriod(ctx context.Context, id string, in *SubscriptionGracePeriodInput) (*SubscriptionGracePeriod, error) {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return nil, err
	}
	args := []string{
		"subscriptions", "grace-periods", "update",
		"--id", id,
		"--opt-in=" + strconv.FormatBool(in.OptIn),
		"--output", "json",
	}
	if in.SandboxOptIn != nil {
		args = append(args, "--sandbox-opt-in="+strconv.FormatBool(*in.SandboxOptIn))
	}
	args = appendOptionalFlag(args, "--duration", in.Duration)
	args = appendOptionalFlag(args, "--renewal-type", in.RenewalType)

	var resp struct {
		Data subscriptionGracePeriodResource `json:"data"`
	}
	if err := c.RunJSON(ctx, args, &resp); err != nil {
		return nil, err
	}
	gp := resp.Data.toGracePeriod()
	return &gp, nil
}

// InAppPurchase represents an App Store Connect in-app purchase (v2).
type InAppPurchase struct {
	ID             string
	ProductID      string
	Type           string
	ReferenceName  string
	FamilySharable bool
	ReviewNote     string
	State          string
}

// InAppPurchaseInput defines attributes for creating or updating an in-app purchase.
type InAppPurchaseInput struct {
	AppID          string
	ProductID      string
	Type           string
	ReferenceName  string
	FamilySharable bool
	ReviewNote     string
}

type inAppPurchaseResource struct {
	ID         string `json:"id"`
	Attributes struct {
		Name              string `json:"name"`
		ReferenceName     string `json:"referenceName"`
		ProductID         string `json:"productId"`
		InAppPurchaseType string `json:"inAppPurchaseType"`
		Type              string `json:"type"`
		FamilySharable    bool   `json:"familySharable"`
		ReviewNote        string `json:"reviewNote"`
		State             string `json:"state"`
	} `json:"attributes"`
}

func (r *inAppPurchaseResource) toIAP() InAppPurchase {
	refName := r.Attributes.Name
	if refName == "" {
		refName = r.Attributes.ReferenceName
	}
	iapType := r.Attributes.InAppPurchaseType
	if iapType == "" {
		iapType = r.Attributes.Type
	}
	return InAppPurchase{
		ID:             r.ID,
		ProductID:      r.Attributes.ProductID,
		Type:           iapType,
		ReferenceName:  refName,
		FamilySharable: r.Attributes.FamilySharable,
		ReviewNote:     r.Attributes.ReviewNote,
		State:          r.Attributes.State,
	}
}

// GetInAppPurchase fetches an in-app purchase by ID.
func (c *Client) GetInAppPurchase(ctx context.Context, id string) (*InAppPurchase, error) {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return nil, err
	}
	var resp struct {
		Data inAppPurchaseResource `json:"data"`
	}
	if err := c.RunJSON(ctx, []string{"iap", "view", "--id", id, "--output", "json"}, &resp); err != nil {
		return nil, err
	}
	if resp.Data.ID == "" {
		return nil, fmt.Errorf("%w: in-app purchase %q", ErrNotFound, id)
	}
	iap := resp.Data.toIAP()
	return &iap, nil
}

// CreateInAppPurchase creates a new in-app purchase for an app.
func (c *Client) CreateInAppPurchase(ctx context.Context, in *InAppPurchaseInput) (*InAppPurchase, error) {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return nil, err
	}
	args := []string{
		"iap", "create",
		"--app", in.AppID,
		"--type", in.Type,
		"--ref-name", in.ReferenceName,
		"--product-id", in.ProductID,
		"--output", "json",
	}
	if in.FamilySharable {
		args = append(args, "--family-sharable")
	}
	args = appendOptionalFlag(args, "--review-note", in.ReviewNote)

	var resp struct {
		Data inAppPurchaseResource `json:"data"`
	}
	if err := c.RunJSON(ctx, args, &resp); err != nil {
		return nil, err
	}
	iap := resp.Data.toIAP()
	return &iap, nil
}

// UpdateInAppPurchase updates an existing in-app purchase by ID.
func (c *Client) UpdateInAppPurchase(ctx context.Context, id string, in *InAppPurchaseInput) (*InAppPurchase, error) {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return nil, err
	}
	args := []string{
		"iap", "update",
		"--id", id,
		"--ref-name", in.ReferenceName,
		"--output", "json",
	}
	if in.FamilySharable {
		args = append(args, "--family-sharable")
	}
	args = appendOptionalFlag(args, "--review-note", in.ReviewNote)

	var resp struct {
		Data inAppPurchaseResource `json:"data"`
	}
	if err := c.RunJSON(ctx, args, &resp); err != nil {
		return nil, err
	}
	iap := resp.Data.toIAP()
	return &iap, nil
}

// DeleteInAppPurchase deletes an in-app purchase by ID.
func (c *Client) DeleteInAppPurchase(ctx context.Context, id string) error {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return err
	}
	_, err := c.Run(ctx, []string{"iap", "delete", "--id", id, "--confirm", "--output", "json"})
	return err
}
