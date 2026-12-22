package provider_test

import (
	"regexp"
	"testing"

	"github.com/hashicorp/terraform-plugin-testing/helper/resource"
)

func TestAccIPv6Resource_sixrdAndImport(t *testing.T) {
	t.Parallel()
	router := newMockRouter()
	router.nvram["ipv6_service"] = "6rd"
	router.nvram["ipv6_tun_mtu"] = "1280"
	server := startMockServer(t, router)
	cfg := providerConfig(server.URL)

	resource.Test(t, resource.TestCase{
		ProtoV6ProviderFactories: TestAccProtoV6ProviderFactories,
		Steps: []resource.TestStep{
			{
				Config: cfg + `
resource "asuswrt_ipv6" "router" {
  service                = "6rd"
  interface_dev          = "ppp"
  dhcp_pd                = true
  sixrd_dhcp             = false
  sixrd_router           = "205.171.2.64"
  sixrd_prefix           = "2602::"
  sixrd_prefix_length    = 24
  sixrd_ipv4_mask_length = 0
  tunnel_mtu             = 1480
  tunnel_ttl             = 255
  radvd                  = true
  autoconf_type          = 0
  dns_auto               = true
  dhcp_lifetime          = 86400
  accept_default_router  = true
  firewall_enabled       = true
  drop_ns                = false
}`,
				Check: resource.ComposeAggregateTestCheckFunc(
					resource.TestCheckResourceAttr("asuswrt_ipv6.router", "id", "ipv6"),
					resource.TestCheckResourceAttr("asuswrt_ipv6.router", "service", "6rd"),
					resource.TestCheckResourceAttr("asuswrt_ipv6.router", "sixrd_router", "205.171.2.64"),
					resource.TestCheckResourceAttr("asuswrt_ipv6.router", "sixrd_prefix", "2602::"),
					resource.TestCheckResourceAttr("asuswrt_ipv6.router", "tunnel_mtu", "1480"),
					resource.TestCheckResourceAttr("asuswrt_ipv6.router", "firewall_enabled", "true"),
				),
			},
			// Update only firewall_enabled: should restart_firewall without restart_net.
			{
				Config: cfg + `
resource "asuswrt_ipv6" "router" {
  service                = "6rd"
  interface_dev          = "ppp"
  dhcp_pd                = true
  sixrd_dhcp             = false
  sixrd_router           = "205.171.2.64"
  sixrd_prefix           = "2602::"
  sixrd_prefix_length    = 24
  sixrd_ipv4_mask_length = 0
  tunnel_mtu             = 1480
  tunnel_ttl             = 255
  radvd                  = true
  autoconf_type          = 0
  dns_auto               = true
  dhcp_lifetime          = 86400
  accept_default_router  = true
  firewall_enabled       = false
  drop_ns                = false
}`,
				Check: resource.TestCheckResourceAttr("asuswrt_ipv6.router", "firewall_enabled", "false"),
			},
			{
				ResourceName:      "asuswrt_ipv6.router",
				ImportState:       true,
				ImportStateId:     "ipv6",
				ImportStateVerify: true,
			},
		},
	})

	router.mu.Lock()
	defer router.mu.Unlock()
	if len(router.services) < 2 || router.services[len(router.services)-1] != "restart_firewall" {
		t.Errorf("expected last rc_service to be restart_firewall only, got %v", router.services)
	}
}

func TestAccIPv6Resource_rejectsInvalidMTU(t *testing.T) {
	t.Parallel()
	router := newMockRouter()
	server := startMockServer(t, router)
	cfg := providerConfig(server.URL)

	resource.Test(t, resource.TestCase{
		ProtoV6ProviderFactories: TestAccProtoV6ProviderFactories,
		Steps: []resource.TestStep{
			{
				Config: cfg + `
resource "asuswrt_ipv6" "bad" {
  service    = "6rd"
  tunnel_mtu = 1200
}`,
				ExpectError: regexp.MustCompile(`Invalid IPv6 tunnel MTU`),
			},
		},
	})
}
