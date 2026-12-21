package provider_test

import (
	"testing"

	"github.com/hashicorp/terraform-plugin-testing/helper/resource"
)

func TestAccAdminResource_basicAndImport(t *testing.T) {
	t.Parallel()
	router := newMockRouter()
	server := startMockServer(t, router)
	cfg := providerConfig(server.URL)

	resource.Test(t, resource.TestCase{
		ProtoV6ProviderFactories: TestAccProtoV6ProviderFactories,
		Steps: []resource.TestStep{
			{
				Config: cfg + `
resource "asuswrt_admin" "router" {
  http_enable              = 1
  http_lan_port            = 80
  https_lan_port           = 8443
  http_auto_logout_minutes = 30
  https_cert_save          = true
  wan_web_access           = false
  sshd_enable              = 0
  sshd_port                = 22
  sshd_password_auth       = true
  sshd_port_forwarding     = false
  telnetd_enable           = false
  jffs_enabled             = true
  wps_enabled              = false
  samba_enabled            = true
  ftp_enabled              = false
  dlna_enabled             = true
  ddns_enabled             = false
  log_level                = 6
  console_log_level        = 5
  reboot_schedule_enabled  = false
  reboot_schedule          = "00000000000"
  qos_enabled              = false
  flow_cache_disabled      = false
  runner_disabled          = false
  wireguard_server_enabled = false
  wireguard_client_enabled = false
  smart_connect            = 0
}`,
				Check: resource.ComposeAggregateTestCheckFunc(
					resource.TestCheckResourceAttr("asuswrt_admin.router", "id", "admin"),
					resource.TestCheckResourceAttr("asuswrt_admin.router", "http_enable", "1"),
					resource.TestCheckResourceAttr("asuswrt_admin.router", "wps_enabled", "false"),
					resource.TestCheckResourceAttr("asuswrt_admin.router", "log_level", "6"),
				),
			},
			{
				Config: cfg + `
resource "asuswrt_admin" "router" {
  http_enable              = 1
  http_lan_port            = 80
  https_lan_port           = 8443
  http_auto_logout_minutes = 30
  https_cert_save          = true
  wan_web_access           = false
  sshd_enable              = 0
  sshd_port                = 22
  sshd_password_auth       = true
  sshd_port_forwarding     = false
  telnetd_enable           = false
  jffs_enabled             = true
  wps_enabled              = false
  samba_enabled            = false
  ftp_enabled              = false
  dlna_enabled             = true
  ddns_enabled             = false
  log_level                = 6
  console_log_level        = 5
  reboot_schedule_enabled  = false
  reboot_schedule          = "00000000000"
  qos_enabled              = false
  flow_cache_disabled      = false
  runner_disabled          = false
  wireguard_server_enabled = false
  wireguard_client_enabled = false
  smart_connect            = 0
}`,
				Check: resource.TestCheckResourceAttr("asuswrt_admin.router", "samba_enabled", "false"),
			},
			{
				ResourceName:      "asuswrt_admin.router",
				ImportState:       true,
				ImportStateId:     "admin",
				ImportStateVerify: true,
			},
		},
	})

	router.mu.Lock()
	defer router.mu.Unlock()
	if len(router.services) < 2 || router.services[len(router.services)-1] != "restart_ftpsamba" {
		t.Errorf("expected samba-only update to trigger restart_ftpsamba only, got %v", router.services)
	}
}
