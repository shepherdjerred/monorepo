package ascrunner

import (
	"context"
	"slices"
)

// BetaGroupsForApp restricts a team-wide list of group IDs to a single app.
// A tester ID is shared across apps. Treating the full list as desired state
// for one app would remove the tester's memberships in every other app.
func (c *Client) BetaGroupsForApp(ctx context.Context, appID string, groupIDs []string) ([]string, error) {
	if err := c.RequireAuthMode(AuthModeAPIKey); err != nil {
		return nil, err
	}
	var groups struct {
		Data []betaGroupResource `json:"data"`
	}
	args := []string{"testflight", "groups", "list", "--app", appID, "--paginate", "--output", "json"}
	if err := c.RunJSON(ctx, args, &groups); err != nil {
		return nil, err
	}
	valid := make(map[string]bool, len(groups.Data))
	for _, group := range groups.Data {
		valid[group.ID] = true
	}
	return slices.DeleteFunc(slices.Clone(groupIDs), func(id string) bool { return !valid[id] }), nil
}
