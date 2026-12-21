package provider_test

import (
	"regexp"
	"testing"

	"github.com/hashicorp/terraform-plugin-testing/helper/resource"
)

func TestAccFirewallResource_basicAndImport(t *testing.T) {
	t.Parallel()
	router := newMockRouter()
	server := startMockServer(t, router)
	cfg := providerConfig(server.URL)

	resource.Test(t, resource.TestCase{
		ProtoV6ProviderFactories: TestAccProtoV6ProviderFactories,
		Steps: []resource.TestStep{
			{
				Config: cfg + `
resource "asuswrt_firewall" "router" {
  enabled                 = true
  dos_protection          = false
  log_mode                = "none"
  respond_wan_ping        = false
  port_forwarding_enabled = true
  port_trigger_enabled    = false
  passthrough_pptp        = true
  passthrough_l2tp        = true
  passthrough_ipsec       = true
  passthrough_rtsp        = true
  passthrough_h323        = true
  passthrough_sip         = true
}`,
				Check: resource.ComposeAggregateTestCheckFunc(
					resource.TestCheckResourceAttr("asuswrt_firewall.router", "id", "firewall"),
					resource.TestCheckResourceAttr("asuswrt_firewall.router", "enabled", "true"),
					resource.TestCheckResourceAttr("asuswrt_firewall.router", "log_mode", "none"),
					resource.TestCheckResourceAttr("asuswrt_firewall.router", "port_forwarding_enabled", "true"),
				),
			},
			{
				Config: cfg + `
resource "asuswrt_firewall" "router" {
  enabled                 = true
  dos_protection          = true
  log_mode                = "drop"
  respond_wan_ping        = false
  port_forwarding_enabled = true
  port_trigger_enabled    = false
  passthrough_pptp        = true
  passthrough_l2tp        = true
  passthrough_ipsec       = true
  passthrough_rtsp        = true
  passthrough_h323        = true
  passthrough_sip         = true
}`,
				Check: resource.ComposeAggregateTestCheckFunc(
					resource.TestCheckResourceAttr("asuswrt_firewall.router", "dos_protection", "true"),
					resource.TestCheckResourceAttr("asuswrt_firewall.router", "log_mode", "drop"),
				),
			},
			{
				ResourceName:      "asuswrt_firewall.router",
				ImportState:       true,
				ImportStateId:     "firewall",
				ImportStateVerify: true,
			},
		},
	})
}

func TestAccFirewallResource_rejectsInvalidLogMode(t *testing.T) {
	t.Parallel()
	router := newMockRouter()
	server := startMockServer(t, router)
	cfg := providerConfig(server.URL)

	resource.Test(t, resource.TestCase{
		ProtoV6ProviderFactories: TestAccProtoV6ProviderFactories,
		Steps: []resource.TestStep{
			{
				Config: cfg + `
resource "asuswrt_firewall" "bad" {
  log_mode = "verbose"
}`,
				ExpectError: regexp.MustCompile(`Invalid firewall log mode`),
			},
		},
	})
}
