package com.shepherdjerred.thestorm.tickets.adapter.http;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.tickets.adapter.http.SupportTicketClient.Environment;
import com.shepherdjerred.thestorm.tickets.adapter.http.SupportTicketRuntime.Settings;
import com.shepherdjerred.thestorm.tickets.app.SupportTicketWriter;
import com.shepherdjerred.thestorm.tickets.app.TicketConfig;
import java.util.Map;
import java.util.Optional;
import org.junit.jupiter.api.Test;

final class SupportTicketRuntimeTest {
  private static final TicketConfig TICKETS = new TicketConfig(10, "survival");

  @Test
  void validatesAuthorityAgainstTheBootstrapStageAndServer() {
    var env =
        Map.of(
            "FLAGS_DEPLOYMENT", "minecraft/tsmc",
            "TSMC_SUPPORT_ORIGIN", "http://localhost:7486",
            "TSMC_SUPPORT_INTAKE_TOKEN", "i".repeat(32),
            "TSMC_SUPPORT_STAFF_TOKEN", "s".repeat(32),
            "TSMC_SUPPORT_ERASE_TOKEN", "e".repeat(32));
    var settings =
        Settings.from(
            new SupportTicketWriter("prod", "survival"),
            TICKETS,
            name -> Optional.ofNullable(env.get(name)));
    assertThat(settings.environment()).isEqualTo(Environment.PRODUCTION);
    assertThat(settings.toString()).doesNotContain("i".repeat(32), "s".repeat(32), "e".repeat(32));
    assertThatThrownBy(() ->
            Settings.from(
                new SupportTicketWriter("beta", "survival"),
                TICKETS,
                name -> Optional.ofNullable(env.get(name))))
        .hasMessage("The Support receipt does not match this Paper environment");
    assertThatThrownBy(() ->
            Settings.from(
                new SupportTicketWriter("prod", "other"),
                TICKETS,
                name -> Optional.ofNullable(env.get(name))))
        .hasMessage("The Support receipt does not match this Paper environment");
  }

  @Test
  void rejectsReusingOneCredentialAcrossRoles() {
    assertThatThrownBy(() ->
            new SupportTicketRuntime.Credentials(
                "fixture".repeat(5), "fixture".repeat(5), "erase".repeat(7)))
        .hasMessage("Paper Support roles require distinct credentials");
  }
}
