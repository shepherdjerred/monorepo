package ascrunner

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strconv"
	"strings"
)

// BetaTester represents an App Store Connect TestFlight beta tester.
type BetaTester struct {
	ID         string
	Email      string
	FirstName  string
	LastName   string
	InviteType string
	State      string
}

// BetaTesterCreateInput defines inputs for creating or adding a TestFlight beta tester.
type BetaTesterCreateInput struct {
	AppID     string
	Email     string
	FirstName string
	LastName  string
	GroupIDs  []string
}

type betaTesterResource struct {
	ID         string `json:"id"`
	Attributes struct {
		Email      string `json:"email"`
		FirstName  string `json:"firstName"`
		LastName   string `json:"lastName"`
		InviteType string `json:"inviteType"`
		State      string `json:"state"`
	} `json:"attributes"`
}

func (r *betaTesterResource) toBetaTester() BetaTester {
	return BetaTester{
		ID:         r.ID,
		Email:      r.Attributes.Email,
		FirstName:  r.Attributes.FirstName,
		LastName:   r.Attributes.LastName,
		InviteType: r.Attributes.InviteType,
		State:      r.Attributes.State,
	}
}

// AddBetaTester creates or attaches a TestFlight beta tester to one or more beta groups.
func (c *Client) AddBetaTester(ctx context.Context, in *BetaTesterCreateInput) (*BetaTester, error) {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return nil, err
	}
	sortedGroups := sortedCopy(in.GroupIDs)
	args := []string{
		"testflight", "testers", "add",
		"--app", in.AppID,
		"--email", in.Email,
		"--output", "json",
	}
	if len(sortedGroups) > 0 {
		args = append(args, "--group", strings.Join(sortedGroups, ","))
	}
	args = appendOptionalFlag(args, "--first-name", in.FirstName)
	args = appendOptionalFlag(args, "--last-name", in.LastName)

	var resp struct {
		Data betaTesterResource `json:"data"`
	}
	if err := c.RunJSON(ctx, args, &resp); err != nil {
		return nil, err
	}
	if resp.Data.ID == "" {
		return nil, fmt.Errorf("asc testflight testers add returned empty tester id for %q", in.Email)
	}
	t := resp.Data.toBetaTester()
	return &t, nil
}

// GetBetaTester fetches one TestFlight beta tester by opaque ID.
func (c *Client) GetBetaTester(ctx context.Context, id string) (*BetaTester, error) {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return nil, err
	}
	var resp struct {
		Data betaTesterResource `json:"data"`
	}
	args := []string{"testflight", "testers", "view", "--id", id, "--output", "json"}
	if err := c.RunJSON(ctx, args, &resp); err != nil {
		return nil, err
	}
	if resp.Data.ID == "" {
		return nil, fmt.Errorf("%w: beta tester %q", ErrNotFound, id)
	}
	t := resp.Data.toBetaTester()
	return &t, nil
}

// ListBetaTesterGroups lists the tester's memberships for a single app.
func (c *Client) ListBetaTesterGroups(ctx context.Context, appID, testerID string) ([]string, error) {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return nil, err
	}
	var resp struct {
		Data []struct {
			ID string `json:"id"`
		} `json:"data"`
	}
	args := []string{"testflight", "testers", "groups", "list", "--id", testerID, "--paginate", "--output", "json"}
	if err := c.RunJSON(ctx, args, &resp); err != nil {
		return nil, err
	}
	ids := make([]string, 0, len(resp.Data))
	for _, item := range resp.Data {
		if item.ID != "" {
			ids = append(ids, item.ID)
		}
	}
	slices.Sort(ids)
	return c.BetaGroupsForApp(ctx, appID, ids)
}

// AddBetaTesterGroups attaches a TestFlight tester to the given beta group IDs.
func (c *Client) AddBetaTesterGroups(ctx context.Context, testerID string, groupIDs []string) error {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return err
	}
	sorted := sortedCopy(groupIDs)
	if len(sorted) == 0 {
		return nil
	}
	args := []string{
		"testflight", "testers", "add-groups",
		"--id", testerID,
		"--group", strings.Join(sorted, ","),
		"--output", "json",
	}
	_, err := c.Run(ctx, args)
	return err
}

// RemoveBetaTesterGroups detaches a TestFlight tester from the given beta group IDs.
func (c *Client) RemoveBetaTesterGroups(ctx context.Context, testerID string, groupIDs []string) error {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return err
	}
	sorted := sortedCopy(groupIDs)
	if len(sorted) == 0 {
		return nil
	}
	args := []string{
		"testflight", "testers", "remove-groups",
		"--id", testerID,
		"--group", strings.Join(sorted, ","),
		"--confirm",
		"--output", "json",
	}
	_, err := c.Run(ctx, args)
	return err
}

// RemoveBetaTester permanently deletes a TestFlight beta tester across the entire team.
func (c *Client) RemoveBetaTester(ctx context.Context, appID, email string) error {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return err
	}
	args := []string{
		"testflight", "testers", "remove",
		"--app", appID,
		"--email", email,
		"--confirm",
		"--output", "json",
	}
	_, err := c.Run(ctx, args)
	return err
}

// BetaAppReviewDetail represents the 1:1 TestFlight beta app review detail singleton for an app.
type BetaAppReviewDetail struct {
	ID                  string
	ContactFirstName    string
	ContactLastName     string
	ContactPhone        string
	ContactEmail        string
	DemoAccountName     string
	DemoAccountPassword string
	DemoAccountRequired bool
	Notes               string
}

// BetaAppReviewDetailInput defines mutable fields for updating TestFlight beta app review details.
type BetaAppReviewDetailInput struct {
	ContactFirstName    string
	ContactLastName     string
	ContactPhone        string
	ContactEmail        string
	DemoAccountName     string
	DemoAccountPassword string
	DemoAccountRequired *bool
	Notes               string
}

type betaAppReviewDetailResource struct {
	ID         string `json:"id"`
	Attributes struct {
		ContactFirstName    string `json:"contactFirstName"`
		ContactLastName     string `json:"contactLastName"`
		ContactPhone        string `json:"contactPhone"`
		ContactEmail        string `json:"contactEmail"`
		DemoAccountName     string `json:"demoAccountName"`
		DemoAccountPassword string `json:"demoAccountPassword"`
		DemoAccountRequired bool   `json:"demoAccountRequired"`
		Notes               string `json:"notes"`
	} `json:"attributes"`
}

func (r *betaAppReviewDetailResource) toDetail() BetaAppReviewDetail {
	return BetaAppReviewDetail{
		ID:                  r.ID,
		ContactFirstName:    r.Attributes.ContactFirstName,
		ContactLastName:     r.Attributes.ContactLastName,
		ContactPhone:        r.Attributes.ContactPhone,
		ContactEmail:        r.Attributes.ContactEmail,
		DemoAccountName:     r.Attributes.DemoAccountName,
		DemoAccountPassword: r.Attributes.DemoAccountPassword,
		DemoAccountRequired: r.Attributes.DemoAccountRequired,
		Notes:               r.Attributes.Notes,
	}
}

// GetBetaAppReviewDetail fetches the TestFlight beta app review detail singleton for an app.
func (c *Client) GetBetaAppReviewDetail(ctx context.Context, appID string) (*BetaAppReviewDetail, error) {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return nil, err
	}
	var resp struct {
		Data json.RawMessage `json:"data"`
	}
	args := []string{"testflight", "review", "view", "--app", appID, "--output", "json"}
	if err := c.RunJSON(ctx, args, &resp); err != nil {
		return nil, err
	}
	res, ok, err := decodeSingleOrFirst[betaAppReviewDetailResource](resp.Data)
	if err != nil {
		return nil, fmt.Errorf("decode beta app review detail: %w", err)
	}
	if !ok || res.ID == "" {
		return nil, fmt.Errorf("%w: beta app review detail for app %q", ErrNotFound, appID)
	}
	detail := res.toDetail()
	return &detail, nil
}

// UpdateBetaAppReviewDetail updates the TestFlight beta app review detail singleton by detail ID.
func (c *Client) UpdateBetaAppReviewDetail(ctx context.Context, detailID string, in *BetaAppReviewDetailInput) (*BetaAppReviewDetail, error) {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return nil, err
	}
	args := []string{"testflight", "review", "edit", "--id", detailID, "--output", "json"}
	args = appendOptionalFlag(args, "--contact-first-name", in.ContactFirstName)
	args = appendOptionalFlag(args, "--contact-last-name", in.ContactLastName)
	args = appendOptionalFlag(args, "--contact-phone", in.ContactPhone)
	args = appendOptionalFlag(args, "--contact-email", in.ContactEmail)
	args = appendOptionalFlag(args, "--demo-account-name", in.DemoAccountName)
	args = appendOptionalFlag(args, "--demo-account-password", in.DemoAccountPassword)
	if in.DemoAccountRequired != nil {
		args = append(args, "--demo-account-required="+strconv.FormatBool(*in.DemoAccountRequired))
	}
	args = appendOptionalFlag(args, "--notes", in.Notes)

	var resp struct {
		Data betaAppReviewDetailResource `json:"data"`
	}
	if err := c.RunJSON(ctx, args, &resp, in.DemoAccountPassword); err != nil {
		return nil, err
	}
	if resp.Data.ID == "" {
		return nil, fmt.Errorf("asc testflight review edit returned empty detail id for %q", detailID)
	}
	detail := resp.Data.toDetail()
	return &detail, nil
}

// BetaLicenseAgreement represents the 1:1 TestFlight beta license agreement singleton for an app.
type BetaLicenseAgreement struct {
	ID            string
	AgreementText string
}

type betaLicenseAgreementResource struct {
	ID         string `json:"id"`
	Attributes struct {
		AgreementText string `json:"agreementText"`
	} `json:"attributes"`
}

func (r *betaLicenseAgreementResource) toAgreement() BetaLicenseAgreement {
	return BetaLicenseAgreement{
		ID:            r.ID,
		AgreementText: r.Attributes.AgreementText,
	}
}

// GetBetaLicenseAgreement fetches the TestFlight beta license agreement singleton for an app.
func (c *Client) GetBetaLicenseAgreement(ctx context.Context, appID string) (*BetaLicenseAgreement, error) {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return nil, err
	}
	var resp struct {
		Data json.RawMessage `json:"data"`
	}
	args := []string{"testflight", "agreements", "view", "--app", appID, "--output", "json"}
	if err := c.RunJSON(ctx, args, &resp); err != nil {
		return nil, err
	}
	res, ok, err := decodeSingleOrFirst[betaLicenseAgreementResource](resp.Data)
	if err != nil {
		return nil, fmt.Errorf("decode beta license agreement: %w", err)
	}
	if !ok || res.ID == "" {
		return nil, fmt.Errorf("%w: beta license agreement for app %q", ErrNotFound, appID)
	}
	agreement := res.toAgreement()
	return &agreement, nil
}

// UpdateBetaLicenseAgreement updates the TestFlight beta license agreement text by agreement ID.
func (c *Client) UpdateBetaLicenseAgreement(ctx context.Context, id, agreementText string) (*BetaLicenseAgreement, error) {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return nil, err
	}
	args := []string{
		"testflight", "agreements", "edit",
		"--id", id,
		"--agreement-text", agreementText,
		"--output", "json",
	}
	var resp struct {
		Data betaLicenseAgreementResource `json:"data"`
	}
	if err := c.RunJSON(ctx, args, &resp); err != nil {
		return nil, err
	}
	if resp.Data.ID == "" {
		return nil, fmt.Errorf("asc testflight agreements edit returned empty agreement id for %q", id)
	}
	agreement := resp.Data.toAgreement()
	return &agreement, nil
}

// User represents an accepted App Store Connect team member.
type User struct {
	ID                  string
	Username            string
	FirstName           string
	LastName            string
	Roles               []string
	AllAppsVisible      bool
	ProvisioningAllowed bool
	VisibleAppIDs       []string
}

// UserUpdateInput defines mutable fields for updating an App Store Connect team member.
type UserUpdateInput struct {
	Roles               []string
	VisibleAppIDs       []string
	ProvisioningAllowed *bool
}

type accessResourceRef struct {
	Type string `json:"type"`
	ID   string `json:"id"`
}

type userResource struct {
	ID         string `json:"id"`
	Attributes struct {
		Username            string   `json:"username"`
		FirstName           string   `json:"firstName"`
		LastName            string   `json:"lastName"`
		Roles               []string `json:"roles"`
		AllAppsVisible      bool     `json:"allAppsVisible"`
		ProvisioningAllowed bool     `json:"provisioningAllowed"`
	} `json:"attributes"`
	Relationships struct {
		VisibleApps struct {
			Data []accessResourceRef `json:"data"`
		} `json:"visibleApps"`
	} `json:"relationships"`
}

func (r *userResource) toUser(included []accessResourceRef) User {
	return User{
		ID:                  r.ID,
		Username:            r.Attributes.Username,
		FirstName:           r.Attributes.FirstName,
		LastName:            r.Attributes.LastName,
		Roles:               sortedCopy(r.Attributes.Roles),
		AllAppsVisible:      r.Attributes.AllAppsVisible,
		ProvisioningAllowed: r.Attributes.ProvisioningAllowed,
		VisibleAppIDs:       extractVisibleAppIDs(r.Relationships.VisibleApps.Data, included),
	}
}

// FindUserByEmail resolves an accepted App Store Connect team member by email/username.
func (c *Client) FindUserByEmail(ctx context.Context, email string) (*User, error) {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return nil, err
	}
	var resp struct {
		Data     []userResource      `json:"data"`
		Included []accessResourceRef `json:"included"`
	}
	args := []string{"users", "list", "--email", email, "--output", "json"}
	if err := c.RunJSON(ctx, args, &resp); err != nil {
		return nil, err
	}
	for i := range resp.Data {
		if strings.EqualFold(resp.Data[i].Attributes.Username, email) {
			u := resp.Data[i].toUser(resp.Included)
			return &u, nil
		}
	}
	return nil, fmt.Errorf("%w: user %q", ErrNotFound, email)
}

// GetUser fetches an accepted App Store Connect team member by ID including visible apps.
func (c *Client) GetUser(ctx context.Context, id string) (*User, error) {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return nil, err
	}
	var resp struct {
		Data     userResource        `json:"data"`
		Included []accessResourceRef `json:"included"`
	}
	args := []string{"users", "view", "--id", id, "--include", "visibleApps", "--output", "json"}
	if err := c.RunJSON(ctx, args, &resp); err != nil {
		return nil, err
	}
	if resp.Data.ID == "" {
		return nil, fmt.Errorf("%w: user %q", ErrNotFound, id)
	}
	u := resp.Data.toUser(resp.Included)
	return &u, nil
}

// UpdateUser updates an accepted App Store Connect team member's roles, visible apps, and provisioning access.
func (c *Client) UpdateUser(ctx context.Context, id string, in *UserUpdateInput) (*User, error) {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return nil, err
	}
	sortedRoles := sortedCopy(in.Roles)
	args := []string{
		"users", "update",
		"--id", id,
		"--roles", strings.Join(sortedRoles, ","),
		"--output", "json",
	}
	sortedApps := sortedCopy(in.VisibleAppIDs)
	if len(sortedApps) > 0 {
		args = append(args, "--visible-app", strings.Join(sortedApps, ","), "--confirm")
	}
	if in.ProvisioningAllowed != nil {
		args = append(args, "--provisioning-allowed", strconv.FormatBool(*in.ProvisioningAllowed))
	}
	var resp struct {
		Data     userResource        `json:"data"`
		Included []accessResourceRef `json:"included"`
	}
	if err := c.RunJSON(ctx, args, &resp); err != nil {
		return nil, err
	}
	if resp.Data.ID == "" {
		return nil, fmt.Errorf("asc users update returned empty user id for %q", id)
	}
	u := resp.Data.toUser(resp.Included)
	return &u, nil
}

// DeleteUser removes an accepted user from the App Store Connect team.
func (c *Client) DeleteUser(ctx context.Context, id string) error {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return err
	}
	_, err := c.Run(ctx, []string{"users", "delete", "--id", id, "--confirm", "--output", "json"})
	return err
}

// UserInvitation represents a pending App Store Connect team invitation.
type UserInvitation struct {
	ID                  string
	Email               string
	FirstName           string
	LastName            string
	Roles               []string
	AllAppsVisible      bool
	ProvisioningAllowed bool
	VisibleAppIDs       []string
	ExpirationDate      string
}

// UserInvitationInput defines immutable fields for inviting a new App Store Connect team member.
type UserInvitationInput struct {
	Email               string
	FirstName           string
	LastName            string
	Roles               []string
	AllAppsVisible      *bool
	ProvisioningAllowed *bool
	VisibleAppIDs       []string
}

type userInvitationResource struct {
	ID         string `json:"id"`
	Attributes struct {
		Email               string   `json:"email"`
		FirstName           string   `json:"firstName"`
		LastName            string   `json:"lastName"`
		Roles               []string `json:"roles"`
		AllAppsVisible      bool     `json:"allAppsVisible"`
		ProvisioningAllowed bool     `json:"provisioningAllowed"`
		ExpirationDate      string   `json:"expirationDate"`
	} `json:"attributes"`
	Relationships struct {
		VisibleApps struct {
			Data []accessResourceRef `json:"data"`
		} `json:"visibleApps"`
	} `json:"relationships"`
}

func (r *userInvitationResource) toInvitation(included []accessResourceRef) UserInvitation {
	return UserInvitation{
		ID:                  r.ID,
		Email:               r.Attributes.Email,
		FirstName:           r.Attributes.FirstName,
		LastName:            r.Attributes.LastName,
		Roles:               sortedCopy(r.Attributes.Roles),
		AllAppsVisible:      r.Attributes.AllAppsVisible,
		ProvisioningAllowed: r.Attributes.ProvisioningAllowed,
		VisibleAppIDs:       extractVisibleAppIDs(r.Relationships.VisibleApps.Data, included),
		ExpirationDate:      r.Attributes.ExpirationDate,
	}
}

// CreateUserInvitation sends a new App Store Connect team invitation.
func (c *Client) CreateUserInvitation(ctx context.Context, in *UserInvitationInput) (*UserInvitation, error) {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return nil, err
	}
	sortedRoles := sortedCopy(in.Roles)
	args := []string{
		"users", "invite",
		"--email", in.Email,
		"--first-name", in.FirstName,
		"--last-name", in.LastName,
		"--roles", strings.Join(sortedRoles, ","),
	}
	args = appendInviteVisibilityFlags(args, in)
	if in.ProvisioningAllowed != nil {
		args = append(args, "--provisioning-allowed", strconv.FormatBool(*in.ProvisioningAllowed))
	}
	args = append(args, "--confirm", "--output", "json")

	var resp struct {
		Data     userInvitationResource `json:"data"`
		Included []accessResourceRef    `json:"included"`
	}
	if err := c.RunJSON(ctx, args, &resp); err != nil {
		return nil, err
	}
	if resp.Data.ID == "" {
		return nil, fmt.Errorf("asc users invite returned empty invitation id for %q", in.Email)
	}
	inv := resp.Data.toInvitation(resp.Included)
	return &inv, nil
}

// GetUserInvitation fetches a pending App Store Connect team invitation by ID.
func (c *Client) GetUserInvitation(ctx context.Context, id string) (*UserInvitation, error) {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return nil, err
	}
	var resp struct {
		Data     userInvitationResource `json:"data"`
		Included []accessResourceRef    `json:"included"`
	}
	args := []string{"users", "invites", "view", "--id", id, "--output", "json"}
	if err := c.RunJSON(ctx, args, &resp); err != nil {
		return nil, err
	}
	if resp.Data.ID == "" {
		return nil, fmt.Errorf("%w: user invitation %q", ErrNotFound, id)
	}
	inv := resp.Data.toInvitation(resp.Included)
	return &inv, nil
}

// RevokeUserInvitation revokes a pending App Store Connect team invitation by ID.
func (c *Client) RevokeUserInvitation(ctx context.Context, id string) error {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return err
	}
	_, err := c.Run(ctx, []string{"users", "invites", "revoke", "--id", id, "--confirm", "--output", "json"})
	return err
}

func appendInviteVisibilityFlags(args []string, in *UserInvitationInput) []string {
	if in.AllAppsVisible != nil && *in.AllAppsVisible {
		return append(args, "--all-apps")
	}
	sortedApps := sortedCopy(in.VisibleAppIDs)
	if len(sortedApps) > 0 {
		return append(args, "--visible-app", strings.Join(sortedApps, ","))
	}
	return args
}

func decodeSingleOrFirst[T any](raw json.RawMessage) (item T, found bool, err error) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) {
		return item, false, nil
	}
	if trimmed[0] == '[' {
		var items []T
		if unmarshalErr := json.Unmarshal(trimmed, &items); unmarshalErr != nil {
			return item, false, unmarshalErr
		}
		if len(items) == 0 {
			return item, false, nil
		}
		return items[0], true, nil
	}
	if unmarshalErr := json.Unmarshal(trimmed, &item); unmarshalErr != nil {
		return item, false, unmarshalErr
	}
	return item, true, nil
}

func extractVisibleAppIDs(relRefs, included []accessResourceRef) []string {
	ids := collectRefIDs(relRefs, "")
	if len(ids) == 0 {
		ids = collectRefIDs(included, "apps")
	}
	return ids
}

func collectRefIDs(refs []accessResourceRef, requiredType string) []string {
	seen := make(map[string]struct{}, len(refs))
	ids := make([]string, 0, len(refs))
	for _, ref := range refs {
		if ref.ID == "" {
			continue
		}
		if requiredType != "" && ref.Type != "" && ref.Type != requiredType {
			continue
		}
		if _, exists := seen[ref.ID]; exists {
			continue
		}
		seen[ref.ID] = struct{}{}
		ids = append(ids, ref.ID)
	}
	slices.Sort(ids)
	return ids
}

func sortedCopy(items []string) []string {
	if len(items) == 0 {
		return nil
	}
	out := slices.Clone(items)
	slices.Sort(out)
	return out
}
