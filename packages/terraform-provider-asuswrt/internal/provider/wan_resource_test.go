package provider_test

import (
	"regexp"
	"testing"

	"github.com/hashicorp/terraform-plugin-testing/helper/resource"
)

func TestAccWANResource_basicAndImport(t *testing.T) {
	t.Parallel()
	router := newMockRouter()
	server := startMockServer(t, router)
	cfg := providerConfig(server.URL)

	resource.Test(t, resource.TestCase{
		ProtoV6ProviderFactories: TestAccProtoV6ProviderFactories,
		Steps: []resource.TestStep{
			{
				Config: cfg + `
resource "asuswrt_wan" "router" {
  enabled              = true
  proto                = "dhcp"
  mtu                  = 1500
  nat_enabled          = true
  nat_type             = 0
  upnp_enabled         = true
  upnp_secure          = true
  upnp_min_port_int    = 1024
  upnp_max_port_int    = 65535
  upnp_min_port_ext    = 1
  upnp_max_port_ext    = 65535
  dns_auto             = false
  dns_1                = "45.90.28.219"
  dns_2                = "45.90.30.219"
  dns_over_tls_enabled = false
  dns_over_tls_profile = 1
  dnssec_enabled       = false
  dhcp_query_enabled   = true
  dualwan_mode         = "wan none"
}`,
				Check: resource.ComposeAggregateTestCheckFunc(
					resource.TestCheckResourceAttr("asuswrt_wan.router", "id", "wan"),
					resource.TestCheckResourceAttr("asuswrt_wan.router", "proto", "dhcp"),
					resource.TestCheckResourceAttr("asuswrt_wan.router", "mtu", "1500"),
					resource.TestCheckResourceAttr("asuswrt_wan.router", "dns_1", "45.90.28.219"),
					resource.TestCheckResourceAttr("asuswrt_wan.router", "dns_2", "45.90.30.219"),
				),
			},
			// WAN DNS update activates resolvers via restart_wan.
			{
				Config: cfg + `
resource "asuswrt_wan" "router" {
  enabled              = true
  proto                = "dhcp"
  mtu                  = 1500
  nat_enabled          = true
  nat_type             = 0
  upnp_enabled         = true
  upnp_secure          = true
  upnp_min_port_int    = 1024
  upnp_max_port_int    = 65535
  upnp_min_port_ext    = 1
  upnp_max_port_ext    = 65535
  dns_auto             = false
  dns_1                = "1.1.1.1"
  dns_2                = "45.90.30.219"
  dns_over_tls_enabled = false
  dns_over_tls_profile = 1
  dnssec_enabled       = false
  dhcp_query_enabled   = true
  dualwan_mode         = "wan none"
}`,
				Check: resource.TestCheckResourceAttr("asuswrt_wan.router", "dns_1", "1.1.1.1"),
			},
			// DNSSEC-only update restarts dnsmasq without bouncing WAN.
			{
				Config: cfg + `
resource "asuswrt_wan" "router" {
  enabled              = true
  proto                = "dhcp"
  mtu                  = 1500
  nat_enabled          = true
  nat_type             = 0
  upnp_enabled         = true
  upnp_secure          = true
  upnp_min_port_int    = 1024
  upnp_max_port_int    = 65535
  upnp_min_port_ext    = 1
  upnp_max_port_ext    = 65535
  dns_auto             = false
  dns_1                = "1.1.1.1"
  dns_2                = "45.90.30.219"
  dns_over_tls_enabled = false
  dns_over_tls_profile = 1
  dnssec_enabled       = true
  dhcp_query_enabled   = true
  dualwan_mode         = "wan none"
}`,
				Check: resource.TestCheckResourceAttr("asuswrt_wan.router", "dnssec_enabled", "true"),
			},
			{
				ResourceName:      "asuswrt_wan.router",
				ImportState:       true,
				ImportStateId:     "wan",
				ImportStateVerify: true,
			},
		},
	})

	router.mu.Lock()
	defer router.mu.Unlock()
	if len(router.services) < 3 ||
		router.services[len(router.services)-2] != "restart_wan" ||
		router.services[len(router.services)-1] != "restart_dnsmasq" {
		t.Errorf("expected WAN DNS update -> restart_wan then DNSSEC update -> restart_dnsmasq, got %v", router.services)
	}
}

func TestAccWANResource_rejectsInvalidDNS(t *testing.T) {
	t.Parallel()
	router := newMockRouter()
	server := startMockServer(t, router)
	cfg := providerConfig(server.URL)

	resource.Test(t, resource.TestCase{
		ProtoV6ProviderFactories: TestAccProtoV6ProviderFactories,
		Steps: []resource.TestStep{
			{
				Config: cfg + `
resource "asuswrt_wan" "bad" {
  dns_1 = "not-an-ip"
}`,
				ExpectError: regexp.MustCompile(`Invalid IPv4 address`),
			},
		},
	})
}
