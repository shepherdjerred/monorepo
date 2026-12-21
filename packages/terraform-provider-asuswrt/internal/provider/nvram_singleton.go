package provider

import (
	"context"
	"fmt"
	"strconv"
	"strings"

	"github.com/hashicorp/terraform-plugin-framework/diag"
	"github.com/hashicorp/terraform-plugin-framework/resource"
	"github.com/hashicorp/terraform-plugin-framework/types"

	"github.com/shepherdjerred/monorepo/packages/terraform-provider-asuswrt/internal/client"
)

type nvramFieldKind int

const (
	nvramKindString nvramFieldKind = iota
	nvramKindInt64
	nvramKindBoolFlag
)

// nvramFieldBinding maps one Optional+Computed Terraform model field to its
// backing NVRAM key and the rc_service required when the key changes.
type nvramFieldBinding struct {
	kind       nvramFieldKind
	strPtr     *types.String
	intPtr     *types.Int64
	boolPtr    *types.Bool
	configured bool
	nvramKey   string
	service    string
}

func strField(target *types.String, cfg types.String, nvramKey, service string) nvramFieldBinding {
	return nvramFieldBinding{
		kind:       nvramKindString,
		strPtr:     target,
		configured: !cfg.IsNull(),
		nvramKey:   nvramKey,
		service:    service,
	}
}

func intField(target *types.Int64, cfg types.Int64, nvramKey, service string) nvramFieldBinding {
	return nvramFieldBinding{
		kind:       nvramKindInt64,
		intPtr:     target,
		configured: !cfg.IsNull(),
		nvramKey:   nvramKey,
		service:    service,
	}
}

func boolField(target *types.Bool, cfg types.Bool, nvramKey, service string) nvramFieldBinding {
	return nvramFieldBinding{
		kind:       nvramKindBoolFlag,
		boolPtr:    target,
		configured: !cfg.IsNull(),
		nvramKey:   nvramKey,
		service:    service,
	}
}

func (b *nvramFieldBinding) encodePlanned() (string, bool) {
	switch b.kind {
	case nvramKindString:
		return encodeStringValue(*b.strPtr)
	case nvramKindInt64:
		return encodeInt64Value(*b.intPtr)
	case nvramKindBoolFlag:
		return encodeBoolFlagValue(*b.boolPtr)
	default:
		return "", false
	}
}

func encodeStringValue(v types.String) (string, bool) {
	if v.IsNull() || v.IsUnknown() {
		return "", false
	}

	return v.ValueString(), true
}

func encodeInt64Value(v types.Int64) (string, bool) {
	if v.IsNull() || v.IsUnknown() {
		return "", false
	}

	return strconv.FormatInt(v.ValueInt64(), 10), true
}

func encodeBoolFlagValue(v types.Bool) (string, bool) {
	if v.IsNull() || v.IsUnknown() {
		return "", false
	}

	return boolToFlag(v.ValueBool()), true
}

func (b *nvramFieldBinding) readFrom(result map[string]string) error {
	switch b.kind {
	case nvramKindString:
		readOptionalString(b.strPtr, result, b.nvramKey)

		return nil
	case nvramKindInt64:
		return readOptionalInt64FromString(b.intPtr, result, b.nvramKey)
	case nvramKindBoolFlag:
		return readOptionalBoolFromFlag(b.boolPtr, result, b.nvramKey)
	default:
		return fmt.Errorf("unsupported NVRAM binding kind %d for %s", b.kind, b.nvramKey)
	}
}

func bindingKeys(bindings []nvramFieldBinding) []string {
	keys := make([]string, len(bindings))
	for i := range bindings {
		keys[i] = bindings[i].nvramKey
	}

	return keys
}

// collectBindingChanges mirrors collectSystemChanges for typed NVRAM resources:
// on Create every known value is written; on Update only configured fields
// whose planned value differs from live router NVRAM are written, and only the
// affected services are restarted.
func collectBindingChanges(
	bindings []nvramFieldBinding,
	live map[string]string,
	isUpdate bool,
) (values map[string]string, services []string) {
	values = make(map[string]string)
	seen := make(map[string]bool)

	for i := range bindings {
		b := &bindings[i]

		encoded, ok := b.encodePlanned()
		if !ok {
			continue
		}

		if isUpdate && skipBindingOnUpdate(b, encoded, live) {
			continue
		}

		values[b.nvramKey] = encoded

		if b.service == "" || seen[b.service] {
			continue
		}

		seen[b.service] = true
		services = append(services, b.service)
	}

	return values, services
}

func skipBindingOnUpdate(b *nvramFieldBinding, encoded string, live map[string]string) bool {
	if !b.configured {
		return true
	}

	current, ok := live[b.nvramKey]

	return ok && current == encoded
}

func readNvramBindings(
	ctx context.Context,
	c *client.Client,
	label string,
	bindings []nvramFieldBinding,
) diag.Diagnostics {
	var diags diag.Diagnostics

	result, err := c.NvramGet(ctx, bindingKeys(bindings))
	if err != nil {
		diags.AddError("Failed to read "+label+" settings", err.Error())

		return diags
	}

	for i := range bindings {
		if err := bindings[i].readFrom(result); err != nil {
			diags.AddError("Invalid "+label+" NVRAM encoding", err.Error())

			return diags
		}
	}

	return diags
}

func applyNvramBindings(
	ctx context.Context,
	c *client.Client,
	label string,
	bindings []nvramFieldBinding,
	isUpdate bool,
) diag.Diagnostics {
	var diags diag.Diagnostics

	var live map[string]string

	if isUpdate {
		var err error

		live, err = c.NvramGet(ctx, bindingKeys(bindings))
		if err != nil {
			diags.AddError("Failed to read "+label+" settings", err.Error())

			return diags
		}
	}

	values, services := collectBindingChanges(bindings, live, isUpdate)
	if len(values) == 0 {
		return diags
	}

	if err := c.NvramSet(ctx, values, strings.Join(services, ";")); err != nil {
		diags.AddError("Failed to apply "+label+" settings", err.Error())
	}

	return diags
}

func configureClient(req resource.ConfigureRequest, resp *resource.ConfigureResponse) *client.Client {
	if req.ProviderData == nil {
		return nil
	}

	c, ok := req.ProviderData.(*client.Client)
	if !ok {
		resp.Diagnostics.AddError(
			"Unexpected provider data type",
			fmt.Sprintf("Expected *client.Client, got %T", req.ProviderData),
		)

		return nil
	}

	return c
}
