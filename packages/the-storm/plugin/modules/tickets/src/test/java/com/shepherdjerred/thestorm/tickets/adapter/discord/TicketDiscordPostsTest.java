package com.shepherdjerred.thestorm.tickets.adapter.discord;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.players.KnownPlayer;
import com.shepherdjerred.thestorm.core.players.PlayerDirectory;
import com.shepherdjerred.thestorm.discord.app.TicketDetails;
import com.shepherdjerred.thestorm.tickets.app.LocationSnapshot;
import com.shepherdjerred.thestorm.tickets.app.TicketSnapshot;
import java.time.Instant;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import net.kyori.adventure.text.logger.slf4j.ComponentLogger;
import org.junit.jupiter.api.Test;

final class TicketDiscordPostsTest {

  private static TicketSnapshot ticket(Optional<LocationSnapshot> location) {
    return new TicketSnapshot(
        12,
        UUID.fromString("455dad50-64e1-45ce-a45e-550b90c1d7b0"),
        "grief",
        "open",
        "urgent",
        "Someone took my chest",
        location,
        Instant.EPOCH,
        Instant.EPOCH,
        Optional.empty(),
        Optional.empty(),
        "survival");
  }

  @Test
  void carriesTheReportTextAndLocationToTheOwnerDm() {
    var details =
        TicketDiscordPosts.details(
            ticket(Optional.of(new LocationSnapshot("world", 10, 64, -20))), "cool_guy");

    assertThat(details)
        .isEqualTo(
            new TicketDetails(
                12,
                "survival",
                "grief",
                "urgent",
                "cool_guy",
                "Someone took my chest",
                Optional.of(new TicketDetails.Location("world", 10, 64, -20))));
  }

  @Test
  void leavesTheLocationOutWhenNoneWasCaptured() {
    assertThat(TicketDiscordPosts.details(ticket(Optional.empty()), "cool_guy").location())
        .isEmpty();
  }

  @Test
  void stillNamesTheReporterWithoutExposingTheirIdWhenTheirLookupFails() {
    var outage =
        new PlayerDirectory() {
          @Override
          public CompletableFuture<Optional<KnownPlayer>> byName(String name) {
            return CompletableFuture.failedFuture(new IllegalStateException("database down"));
          }

          @Override
          public CompletableFuture<Optional<KnownPlayer>> byId(UUID uuid) {
            return CompletableFuture.failedFuture(new IllegalStateException("database down"));
          }
        };

    var name =
        TicketDiscordPosts.reporterName(
                outage, ticket(Optional.empty()), ComponentLogger.logger("test"))
            .join();

    assertThat(name).isEqualTo("Unknown player");
  }
}
