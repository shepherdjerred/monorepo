package ascrunner

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
)

// CloudKitSchemaDeployResult captures the receipt from `asc cloudkit schema deploy`.
type CloudKitSchemaDeployResult struct {
	TeamID                string `json:"teamId"`
	DevelopmentSchemaUUID string `json:"developmentSchemaUUID"`
	ProductionSchemaUUID  string `json:"productionSchemaUUID"`
	Deployed              bool   `json:"deployed"`
	Verified              bool   `json:"verified"`
	Error                 string `json:"error,omitempty"`
}

func (c *Client) appendCloudKitTeamFlag(args []string) []string {
	if c.cfg.TeamID != "" {
		return append(args, "--team-id", c.cfg.TeamID)
	}
	return args
}

// ExportCloudKitSchema exports a container's .ckdb schema from development or production.
func (c *Client) ExportCloudKitSchema(ctx context.Context, containerID, environment string) (string, error) {
	if err := c.RequireAuthMode(AuthModeWebSession); err != nil {
		return "", err
	}
	dir, err := os.MkdirTemp("", "tf-apple-ckdb-*")
	if err != nil {
		return "", fmt.Errorf("create temp dir for ckdb export: %w", err)
	}
	defer func() { _ = os.RemoveAll(dir) }()

	outPath := filepath.Join(dir, "schema.ckdb")
	args := c.appendCloudKitTeamFlag([]string{
		"cloudkit", "schema", "export",
		"--container", containerID,
		"--environment", environment,
		"--out", outPath,
	})
	if _, err := c.Run(ctx, args); err != nil {
		return "", err
	}
	raw, err := readFileInDir(dir, "schema.ckdb")
	if err != nil {
		return "", fmt.Errorf("read exported ckdb schema: %w", err)
	}
	return string(raw), nil
}

// ValidateCloudKitSchema checks that schemaCKDB parses and validates against development.
func (c *Client) ValidateCloudKitSchema(ctx context.Context, containerID, schemaCKDB string) error {
	if err := c.RequireAuthMode(AuthModeWebSession); err != nil {
		return err
	}
	filePath, cleanup, err := writeEphemeralFile("schema.ckdb", schemaCKDB)
	if err != nil {
		return fmt.Errorf("stage ckdb schema: %w", err)
	}
	defer cleanup()

	args := c.appendCloudKitTeamFlag([]string{
		"cloudkit", "schema", "validate",
		"--container", containerID,
		"--file", filePath,
		"--output", "json",
	})
	_, err = c.Run(ctx, args)
	return err
}

// ImportCloudKitSchema imports schemaCKDB into the container's development environment.
func (c *Client) ImportCloudKitSchema(ctx context.Context, containerID, schemaCKDB string, allowDeletions bool) error {
	if err := c.RequireAuthMode(AuthModeWebSession); err != nil {
		return err
	}
	filePath, cleanup, err := writeEphemeralFile("schema.ckdb", schemaCKDB)
	if err != nil {
		return fmt.Errorf("stage ckdb schema: %w", err)
	}
	defer cleanup()

	args := c.appendCloudKitTeamFlag([]string{
		"cloudkit", "schema", "import",
		"--container", containerID,
		"--file", filePath,
		"--output", "json",
	})
	if allowDeletions {
		args = append(args, "--allow-deletions", "--confirm")
	}
	_, err = c.Run(ctx, args)
	return err
}

// DeployCloudKitSchema promotes development schema to production via CloudKit Console web session.
func (c *Client) DeployCloudKitSchema(ctx context.Context, containerID string, failOnBreaking bool) (*CloudKitSchemaDeployResult, error) {
	if err := c.RequireAuthMode(AuthModeWebSession); err != nil {
		return nil, err
	}
	args := c.appendCloudKitTeamFlag([]string{
		"cloudkit", "schema", "deploy",
		"--container", containerID,
		"--confirm",
		"--output", "json",
	})
	if failOnBreaking {
		args = append(args, "--fail-on-breaking")
	}
	if c.cfg.AppleID != "" {
		args = append(args, "--apple-id", c.cfg.AppleID)
	}
	var result CloudKitSchemaDeployResult
	if err := c.RunJSON(ctx, args, &result); err != nil {
		return nil, err
	}
	if result.Error != "" {
		return nil, fmt.Errorf("cloudkit schema deploy failed: %s", result.Error)
	}
	return &result, nil
}
