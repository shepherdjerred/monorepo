package ascrunner

import (
	"context"
	"fmt"
)

// PortalBundleID represents a Developer Portal Bundle ID with capability associations.
type PortalBundleID struct {
	ID              string   `json:"id"`
	Identifier      string   `json:"identifier"`
	Name            string   `json:"name"`
	AppGroupIDs     []string `json:"appGroupIds"`
	CloudContainers []string `json:"cloudContainerIds"`
}

// FindPortalBundleID resolves a Developer Portal Bundle ID by bundle identifier.
func (c *Client) FindPortalBundleID(ctx context.Context, identifier string) (*PortalBundleID, error) {
	if err := c.RequireAuthMode(AuthModeWebSession); err != nil {
		return nil, err
	}
	args := c.appendWebCommonFlags([]string{"web", "bundle-ids", "list", "--output", "json"})
	var resp struct {
		BundleIDs []PortalBundleID `json:"bundleIds"`
		Data      []struct {
			ID         string `json:"id"`
			Attributes struct {
				Identifier string `json:"identifier"`
				Name       string `json:"name"`
			} `json:"attributes"`
		} `json:"data"`
	}
	if err := c.RunJSON(ctx, args, &resp); err != nil {
		return nil, err
	}
	for i := range resp.BundleIDs {
		if resp.BundleIDs[i].Identifier == identifier {
			return &resp.BundleIDs[i], nil
		}
	}
	for _, item := range resp.Data {
		if item.Attributes.Identifier == identifier {
			return &PortalBundleID{
				ID:         item.ID,
				Identifier: item.Attributes.Identifier,
				Name:       item.Attributes.Name,
			}, nil
		}
	}
	return nil, fmt.Errorf("%w: portal bundle id %q", ErrNotFound, identifier)
}

// GetPortalBundleID fetches one Developer Portal Bundle ID including its capability associations.
func (c *Client) GetPortalBundleID(ctx context.Context, bundleResourceID string) (*PortalBundleID, error) {
	if err := c.RequireAuthMode(AuthModeWebSession); err != nil {
		return nil, err
	}
	args := c.appendWebCommonFlags([]string{
		"web", "bundle-ids", "view",
		"--bundle-id", bundleResourceID,
		"--output", "json",
	})
	var resp struct {
		PortalBundleID
		Data *struct {
			ID         string         `json:"id"`
			Attributes PortalBundleID `json:"attributes"`
		} `json:"data"`
		Included []struct {
			ID   string `json:"id"`
			Type string `json:"type"`
		} `json:"included"`
	}
	if err := c.RunJSON(ctx, args, &resp); err != nil {
		return nil, err
	}
	bundle := resp.PortalBundleID
	if resp.Data != nil {
		bundle = resp.Data.Attributes
		bundle.ID = resp.Data.ID
		for _, item := range resp.Included {
			switch item.Type {
			case "appGroups":
				bundle.AppGroupIDs = append(bundle.AppGroupIDs, item.ID)
			case "cloudContainers":
				bundle.CloudContainers = append(bundle.CloudContainers, item.ID)
			}
		}
	}
	if bundle.ID == "" {
		return nil, fmt.Errorf("%w: portal bundle id %q", ErrNotFound, bundleResourceID)
	}
	return &bundle, nil
}
