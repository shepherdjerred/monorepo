// Package providerutil provides shared Terraform Plugin Framework helpers for
// resource packages in terraform-provider-apple.
package providerutil

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"

	"github.com/hashicorp/terraform-plugin-framework/diag"
	"github.com/hashicorp/terraform-plugin-framework/types"

	"github.com/shepherdjerred/monorepo/packages/terraform-provider-apple/internal/ascrunner"
)

// ExtractClient validates and extracts *ascrunner.Client from ProviderData.
func ExtractClient(providerData any, diags *diag.Diagnostics) *ascrunner.Client {
	if providerData == nil {
		return nil
	}
	client, ok := providerData.(*ascrunner.Client)
	if !ok {
		diags.AddError(
			"Unexpected Provider Configure Type",
			fmt.Sprintf("Expected *ascrunner.Client, got %T. Report this bug in terraform-provider-apple.", providerData),
		)
		return nil
	}
	return client
}

// CanonicalJSON normalizes a JSON string to deterministic compact JSON.
func CanonicalJSON(raw string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", nil
	}
	var parsed any
	if err := json.Unmarshal([]byte(trimmed), &parsed); err != nil {
		return "", fmt.Errorf("invalid JSON value: %w", err)
	}
	normalized, err := json.Marshal(parsed)
	if err != nil {
		return "", fmt.Errorf("canonicalize JSON value: %w", err)
	}
	return string(normalized), nil
}

// StringValueOrNull returns types.StringNull for empty strings and types.StringValue otherwise.
func StringValueOrNull(s string) types.String {
	if s == "" {
		return types.StringNull()
	}
	return types.StringValue(s)
}

// ExtractStringSet converts a Terraform Set of strings to a Go string slice.
func ExtractStringSet(ctx context.Context, setVal types.Set, diags *diag.Diagnostics) ([]string, bool) {
	if setVal.IsNull() || setVal.IsUnknown() {
		return nil, true
	}
	var out []string
	diags.Append(setVal.ElementsAs(ctx, &out, false)...)
	if diags.HasError() {
		return nil, false
	}
	return out, true
}
