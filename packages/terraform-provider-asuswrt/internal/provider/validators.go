package provider

import (
	"context"
	"fmt"
	"net/netip"
	"slices"
	"strings"

	"github.com/hashicorp/terraform-plugin-framework/schema/validator"
)

type stringOneOfValidator struct {
	allowed []string
	summary string
}

func (v stringOneOfValidator) Description(_ context.Context) string {
	return "value must be one of: " + strings.Join(v.allowed, ", ")
}

func (v stringOneOfValidator) MarkdownDescription(ctx context.Context) string {
	return v.Description(ctx)
}

func (v stringOneOfValidator) ValidateString(
	_ context.Context,
	req validator.StringRequest,
	resp *validator.StringResponse,
) {
	if req.ConfigValue.IsNull() || req.ConfigValue.IsUnknown() {
		return
	}

	got := req.ConfigValue.ValueString()
	if !slices.Contains(v.allowed, got) {
		resp.Diagnostics.AddAttributeError(
			req.Path,
			v.summary,
			fmt.Sprintf("Value must be one of [%s]; got %q.", strings.Join(v.allowed, ", "), got),
		)
	}
}

type ipv4Validator struct {
	allowEmpty bool
}

func (v ipv4Validator) Description(_ context.Context) string {
	if v.allowEmpty {
		return "value must be a valid IPv4 address or empty string"
	}

	return "value must be a valid IPv4 address"
}

func (v ipv4Validator) MarkdownDescription(ctx context.Context) string {
	return v.Description(ctx)
}

func (v ipv4Validator) ValidateString(
	_ context.Context,
	req validator.StringRequest,
	resp *validator.StringResponse,
) {
	if req.ConfigValue.IsNull() || req.ConfigValue.IsUnknown() {
		return
	}

	got := req.ConfigValue.ValueString()
	if got == "" && v.allowEmpty {
		return
	}

	addr, err := netip.ParseAddr(got)
	if err != nil || !addr.Is4() {
		resp.Diagnostics.AddAttributeError(
			req.Path,
			"Invalid IPv4 address",
			fmt.Sprintf("Value must be a valid IPv4 address; got %q.", got),
		)
	}
}

type ipv6Validator struct {
	allowEmpty bool
}

func (v ipv6Validator) Description(_ context.Context) string {
	if v.allowEmpty {
		return "value must be a valid IPv6 address or empty string"
	}

	return "value must be a valid IPv6 address"
}

func (v ipv6Validator) MarkdownDescription(ctx context.Context) string {
	return v.Description(ctx)
}

func (v ipv6Validator) ValidateString(
	_ context.Context,
	req validator.StringRequest,
	resp *validator.StringResponse,
) {
	if req.ConfigValue.IsNull() || req.ConfigValue.IsUnknown() {
		return
	}

	got := req.ConfigValue.ValueString()
	if got == "" && v.allowEmpty {
		return
	}

	addr, err := netip.ParseAddr(got)
	if err != nil || !addr.Is6() {
		resp.Diagnostics.AddAttributeError(
			req.Path,
			"Invalid IPv6 address",
			fmt.Sprintf("Value must be a valid IPv6 address; got %q.", got),
		)
	}
}

// tunnelMTUValidator allows 0 (automatic) or an IPv6 tunnel MTU in [1280, 1500].
type tunnelMTUValidator struct{}

func (v tunnelMTUValidator) Description(_ context.Context) string {
	return "value must be 0 (auto) or between 1280 and 1500 inclusive"
}

func (v tunnelMTUValidator) MarkdownDescription(ctx context.Context) string {
	return v.Description(ctx)
}

func (v tunnelMTUValidator) ValidateInt64(
	_ context.Context,
	req validator.Int64Request,
	resp *validator.Int64Response,
) {
	if req.ConfigValue.IsNull() || req.ConfigValue.IsUnknown() {
		return
	}

	got := req.ConfigValue.ValueInt64()
	if got != 0 && (got < 1280 || got > 1500) {
		resp.Diagnostics.AddAttributeError(
			req.Path,
			"Invalid IPv6 tunnel MTU",
			fmt.Sprintf("Value must be 0 (auto) or between 1280 and 1500 inclusive; got %d.", got),
		)
	}
}
