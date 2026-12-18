package com.shepherdjerred.thestorm.essentials.paper;

import static com.shepherdjerred.thestorm.essentials.testing.PaperHarness.messages;
import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.moderation.StaffWarningAlerts;
import com.shepherdjerred.thestorm.essentials.adapter.db.JooqModerationLogStore;
import com.shepherdjerred.thestorm.essentials.domain.moderation.LoggedEntry;
import com.shepherdjerred.thestorm.essentials.domain.moderation.ModerationAction;
import com.shepherdjerred.thestorm.essentials.testing.FakeWallets;
import com.shepherdjerred.thestorm.essentials.testing.PaperHarness;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CopyOnWriteArrayList;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

/**
 * {@code /warn} tells the owner through {@link StaffWarningAlerts}, and an alert that cannot be
 * sent never undoes or hides the warning.
 */
final class WarningAlertsTest {

  static final String METRIC = "thestorm_warning_owner_alerts_total";

  @TempDir Path directory;
  PaperHarness harness;
  final List<StaffWarningAlerts.Alert> sent = new CopyOnWriteArrayList<>();

  @AfterEach
  void stop() {
    if (harness != null) {
      harness.close();
    }
  }

  void start(StaffWarningAlerts alerts) {
    harness =
        PaperHarness.start(
            directory,
            new FakeWallets(),
            services -> services.provide(StaffWarningAlerts.class, alerts));
  }

  List<LoggedEntry> logged(UUID player) {
    return new JooqModerationLogStore(harness.database).history(player, 10).join();
  }

  long outcomes(String outcome) {
    return harness.metrics.counters().stream()
        .filter(counter -> counter.name().equals(METRIC))
        .findFirst()
        .map(counter -> counter.values().getOrDefault(List.of(outcome), 0L))
        .orElse(0L);
  }

  List<String> awaitLine(PlayerMock player, String text) {
    var seen = new ArrayList<String>();
    harness.until(() -> {
      seen.addAll(messages(player));
      return seen.stream().anyMatch(line -> line.contains(text));
    });
    return seen;
  }

  @Test
  void theOwnerHearsOfOnlineAndOfflineWarnings() {
    start(alert -> {
      sent.add(alert);
      return CompletableFuture.completedFuture(null);
    });
    var moderator = harness.server.addPlayer("Moderator");
    moderator.setOp(true);
    var rowdy = harness.server.addPlayer("Rowdy");
    var wanderer = harness.server.addPlayer("Wanderer");
    wanderer.disconnect();

    moderator.performCommand("warn Rowdy spamming caps");
    harness.until(() -> sent.size() == 1);
    harness.server.dispatchCommand(
        harness.server.getConsoleSender(), "warn Wanderer griefing near spawn");
    harness.until(() -> sent.size() == 2);

    assertThat(sent)
        .containsExactly(
            new StaffWarningAlerts.Alert("Rowdy", "Moderator", "spamming caps", true),
            new StaffWarningAlerts.Alert("Wanderer", "Console", "griefing near spawn", false));
    harness.until(() -> outcomes("sent") == 2);
    assertThat(outcomes("failed")).isZero();
    awaitLine(rowdy, "spamming caps");
  }

  @Test
  void aFailedAlertLeavesTheWarningRecordedAndShown() {
    start(alert -> {
      sent.add(alert);
      if (alert.target().equals("Rowdy")) {
        return CompletableFuture.failedFuture(new IllegalStateException("Discord refused the DM"));
      }
      throw new IllegalStateException("Discord is restarting");
    });
    var moderator = harness.server.addPlayer("Moderator");
    moderator.setOp(true);
    var rowdy = harness.server.addPlayer("Rowdy");
    var wanderer = harness.server.addPlayer("Wanderer");
    wanderer.disconnect();
    messages(moderator);

    moderator.performCommand("warn Rowdy spamming caps");
    moderator.performCommand("warn Wanderer griefing near spawn");

    awaitLine(rowdy, "Staff warned you: spamming caps");
    harness.until(() -> outcomes("failed") == 2);
    assertThat(sent).hasSize(2);
    assertThat(logged(rowdy.getUniqueId()))
        .singleElement()
        .satisfies(logged -> assertThat(logged.entry().action()).isEqualTo(ModerationAction.WARN));
    assertThat(logged(wanderer.getUniqueId())).hasSize(1);
    assertThat(messages(moderator)).noneMatch(line -> line.contains("NOT recorded"));
  }

  @Test
  void withoutDiscordTheWarningStandsAndTheMissingAlertIsCounted() {
    harness = PaperHarness.start(directory, new FakeWallets());
    var moderator = harness.server.addPlayer("Moderator");
    moderator.setOp(true);
    var rowdy = harness.server.addPlayer("Rowdy");

    moderator.performCommand("warn Rowdy spamming caps");

    awaitLine(rowdy, "Staff warned you: spamming caps");
    harness.until(() -> outcomes("unavailable") == 1);
    assertThat(logged(rowdy.getUniqueId())).hasSize(1);
  }
}
