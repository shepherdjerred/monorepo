package provider_test

import (
	"testing"

	"github.com/hashicorp/terraform-plugin-testing/helper/resource"
)

// TestAccWirelessNetworkResource_sdnSubunitAndRadioOnly covers the Merlin 3006
// RT-BE86U SDN layout: root band wl0 holds a hidden backhaul SSID (which must
// stay untouched when only radio fields are configured), while wl0.1 holds the
// user-facing "Jerred" fronthaul.
func TestAccWirelessNetworkResource_sdnSubunitAndRadioOnly(t *testing.T) {
	t.Parallel()
	router := newMockRouter()
	router.nvram["wl0_ssid"] = "ECB4E26741B7F7A9F313C52259DC4B4E"
	router.nvram["wl0_auth_mode_x"] = "psk2sae"
	router.nvram["wl0_crypto"] = "aes+gcmp256"
	router.nvram["wl0_closed"] = "1"
	server := startMockServer(t, router)
	cfg := providerConfig(server.URL)

	resource.Test(t, resource.TestCase{
		ProtoV6ProviderFactories: TestAccProtoV6ProviderFactories,
		Steps: []resource.TestStep{
			{
				Config: cfg + `
resource "asuswrt_wireless_network" "be86u_wl0" {
  band                 = 0
  enabled              = true
  channel              = 0
  bandwidth            = 0
  bandwidth_160        = false
  acs_dfs              = false
  wifi6_enabled        = true
  wifi7_enabled        = true
  roaming_rssi         = -70
  tx_power             = 100
  country_code         = "US"
  beacon_interval      = 100
  dtim_interval        = 1
  beamforming          = true
  implicit_beamforming = false
  mu_mimo              = false
  mbo_enabled          = false
  mac_filter_mode      = "disabled"
}

resource "asuswrt_wireless_network" "be86u_wl0_1" {
  band        = 0
  subunit     = 1
  enabled     = true
  bss_enabled = true
  ssid        = "Jerred"
  auth_mode   = "psk2sae"
  crypto      = "aes"
  mfp         = 1
  hidden      = false
  ap_isolate  = false
  lan_access  = "off"
}`,
				Check: resource.ComposeAggregateTestCheckFunc(
					resource.TestCheckResourceAttr("asuswrt_wireless_network.be86u_wl0", "id", "wl0"),
					resource.TestCheckResourceAttr("asuswrt_wireless_network.be86u_wl0", "wifi7_enabled", "true"),
					resource.TestCheckResourceAttr("asuswrt_wireless_network.be86u_wl0", "roaming_rssi", "-70"),
					resource.TestCheckResourceAttr("asuswrt_wireless_network.be86u_wl0", "ssid", "ECB4E26741B7F7A9F313C52259DC4B4E"),
					resource.TestCheckResourceAttr("asuswrt_wireless_network.be86u_wl0_1", "id", "wl0.1"),
					resource.TestCheckResourceAttr("asuswrt_wireless_network.be86u_wl0_1", "subunit", "1"),
					resource.TestCheckResourceAttr("asuswrt_wireless_network.be86u_wl0_1", "ssid", "Jerred"),
					resource.TestCheckResourceAttr("asuswrt_wireless_network.be86u_wl0_1", "mfp", "1"),
					resource.TestCheckResourceAttr("asuswrt_wireless_network.be86u_wl0_1", "bss_enabled", "true"),
				),
			},
			{
				ResourceName:      "asuswrt_wireless_network.be86u_wl0_1",
				ImportState:       true,
				ImportStateId:     "0.1",
				ImportStateVerify: true,
			},
		},
	})

	router.mu.Lock()
	defer router.mu.Unlock()
	if got := router.nvram["wl0_ssid"]; got != "ECB4E26741B7F7A9F313C52259DC4B4E" {
		t.Errorf("expected SDN backhaul wl0_ssid untouched, got %q", got)
	}
	if got := router.nvram["wl0.1_ssid"]; got != "Jerred" {
		t.Errorf("expected SDN fronthaul wl0.1_ssid = Jerred, got %q", got)
	}
}
