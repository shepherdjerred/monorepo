package com.shepherdjerred.thestorm.essentials.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.essentials.testing.FakeWallets;
import com.shepherdjerred.thestorm.essentials.testing.PaperHarness;
import com.shepherdjerred.thestorm.returning.app.LegacyPlayers;
import com.shepherdjerred.thestorm.returning.domain.LegacyGrant;
import com.shepherdjerred.thestorm.returning.domain.LegacyProfile;
import java.nio.file.Path;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.locks.LockSupport;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

/**
 * The generic "Welcome back!" line goes to returning players essentials has not seen, except legacy
 * players, whom the returning module welcomes back itself.
 */
final class ReturningLineTest {

  private static final String LINE = "Welcome back! Use /homes";
  private static final UUID LEGACY = UUID.fromString("00d48bd1-aee1-4a79-9ddb-b6f098613806");

  @TempDir Path directory;

  @Test
  void onlyReturningPlayersWhoAreNotLegacyGetTheGenericLine() {
    try (var harness =
        PaperHarness.start(
            directory,
            new FakeWallets(),
            services -> services.provide(LegacyPlayers.class, new OneLegacyPlayer()))) {
      var other = UUID.randomUUID();
      harness.server.getPlayerList().setFirstPlayed(LEGACY, 1L);
      harness.server.getPlayerList().setFirstPlayed(other, 1L);

      // The legacy player joins first, so their join is recorded before the other's line arrives.
      var legacy = new PlayerMock(harness.server, "Miksuu", LEGACY);
      harness.server.addPlayer(legacy);
      var returning = new PlayerMock(harness.server, "Back", other);
      harness.server.addPlayer(returning);
      harness.awaitMessage(returning, LINE);
      for (int tick = 0; tick < 20; tick++) {
        harness.server.getScheduler().performOneTick();
        LockSupport.parkNanos(5_000_000L);
      }
      assertThat(PaperHarness.messages(legacy)).noneMatch(message -> message.contains(LINE));
    }
  }

  private static final class OneLegacyPlayer implements LegacyPlayers {
    @Override
    public boolean isLegacy(UUID player) {
      return LEGACY.equals(player);
    }

    @Override
    public Optional<LegacyProfile> profile(UUID player) {
      return Optional.empty();
    }

    @Override
    public Optional<LegacyGrant> grant(UUID player) {
      return Optional.empty();
    }
  }
}
