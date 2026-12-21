package provider_test

import (
	"testing"

	"github.com/hashicorp/terraform-plugin-testing/helper/resource"
)

func TestAccLANResource_routerAndAP(t *testing.T) {
	t.Parallel()
	router := newMockRouter()
	server := startMockServer(t, router)
	cfg := providerConfig(server.URL)

	resource.Test(t, resource.TestCase{
		ProtoV6ProviderFactories: TestAccProtoV6ProviderFactories,
		Steps: []resource.TestStep{
			{
				Config: cfg + `
resource "asuswrt_lan" "router" {
  proto               = "static"
  ip_address          = "192.168.1.1"
  netmask             = "255.255.255.0"
  gateway             = "0.0.0.0"
  dns_auto            = false
  stp_enabled         = true
  dhcp_enabled        = true
  dhcp_start          = "192.168.1.2"
  dhcp_end            = "192.168.1.254"
  dhcp_lease_seconds  = 86400
  dhcp_static_enabled = true
  dhcp_query_log      = true
}`,
				Check: resource.ComposeAggregateTestCheckFunc(
					resource.TestCheckResourceAttr("asuswrt_lan.router", "id", "lan"),
					resource.TestCheckResourceAttr("asuswrt_lan.router", "ip_address", "192.168.1.1"),
					resource.TestCheckResourceAttr("asuswrt_lan.router", "dhcp_lease_seconds", "86400"),
					resource.TestCheckResourceAttr("asuswrt_lan.router", "dhcp_static_enabled", "true"),
				),
			},
			// DHCP-only update restarts dnsmasq without net_and_phy.
			{
				Config: cfg + `
resource "asuswrt_lan" "router" {
  proto               = "static"
  ip_address          = "192.168.1.1"
  netmask             = "255.255.255.0"
  gateway             = "0.0.0.0"
  dns_auto            = false
  stp_enabled         = true
  dhcp_enabled        = true
  dhcp_start          = "192.168.1.2"
  dhcp_end            = "192.168.1.254"
  dhcp_lease_seconds  = 43200
  dhcp_static_enabled = true
  dhcp_query_log      = true
}`,
				Check: resource.TestCheckResourceAttr("asuswrt_lan.router", "dhcp_lease_seconds", "43200"),
			},
			{
				ResourceName:      "asuswrt_lan.router",
				ImportState:       true,
				ImportStateId:     "lan",
				ImportStateVerify: true,
			},
		},
	})

	router.mu.Lock()
	defer router.mu.Unlock()
	if len(router.services) < 2 || router.services[len(router.services)-1] != "restart_dnsmasq" {
		t.Errorf("expected DHCP-only update to trigger restart_dnsmasq only, got %v", router.services)
	}
}
