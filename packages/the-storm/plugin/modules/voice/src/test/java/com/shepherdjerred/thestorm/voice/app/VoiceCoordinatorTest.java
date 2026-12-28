package com.shepherdjerred.thestorm.voice.app;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.analytics.ProductAnalytics;
import com.shepherdjerred.thestorm.core.metrics.GameMetrics;
import com.shepherdjerred.thestorm.voice.domain.VoiceAudience;
import com.shepherdjerred.thestorm.voice.domain.VoiceCopy;
import com.shepherdjerred.thestorm.voice.domain.VoiceGroupKind;
import com.shepherdjerred.thestorm.voice.domain.VoicePreference;
import java.time.Instant;
import java.time.InstantSource;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.Test;

final class VoiceCoordinatorTest {

  private static final class MemoryVoiceStore implements VoiceStore {
    private final Map<UUID, VoicePreference> stored = new ConcurrentHashMap<>();

    @Override
    public CompletableFuture<Map<UUID, VoicePreference>> loadAll() {
      return CompletableFuture.completedFuture(Map.copyOf(stored));
    }

    @Override
    public CompletableFuture<Void> save(UUID player, VoicePreference preference) {
      stored.put(player, preference);
      return CompletableFuture.completedFuture(null);
    }

    @Override
    public CompletableFuture<Void> delete(UUID player) {
      stored.remove(player);
      return CompletableFuture.completedFuture(null);
    }
  }

  private static final class RecordingAnalytics implements ProductAnalytics {
    private final List<Action> actions = new ArrayList<>();
    private final List<Map.Entry<GameEvent, Map<String, Object>>> events = new ArrayList<>();

    @Override
    public void interaction(UUID player, Action action) {
      actions.add(action);
    }

    @Override
    public void game(UUID player, GameEvent event, Map<String, Object> properties) {
      events.add(Map.entry(event, Map.copyOf(properties)));
    }

    @Override
    public void mode(UUID player, Mode mode) {}

    @Override
    public void afk(UUID player, boolean away) {}
  }

  private static final class Fixture {
    final UUID alice = UUID.randomUUID();
    final UUID bob = UUID.randomUUID();
    final UUID townId = UUID.randomUUID();
    final VoicePreferenceService prefs =
        new VoicePreferenceService(new MemoryVoiceStore(), e -> {});
    final AtomicReference<Instant> now =
        new AtomicReference<>(Instant.parse("2026-12-26T20:00:00Z"));
    final AtomicBoolean muted = new AtomicBoolean(false);
    final AtomicBoolean ignored = new AtomicBoolean(false);
    final AtomicBoolean vanished = new AtomicBoolean(false);
    final AtomicBoolean enabled = new AtomicBoolean(true);
    final AtomicReference<VoiceSocialSnapshot> social =
        new AtomicReference<>(
            new VoiceSocialSnapshot(
                Map.of(),
                Map.of(alice, townId, bob, townId),
                VoiceSocialSnapshot.Games.EMPTY,
                Set.of()));
    final RecordingAnalytics analytics = new RecordingAnalytics();
    final GameMetrics metrics = new GameMetrics();
    final List<Map.Entry<UUID, String>> notices = new ArrayList<>();
    final VoiceCoordinator coordinator;

    Fixture() {
      prefs.load().join();
      InstantSource clock = now::get;
      this.coordinator =
          new VoiceCoordinator(
              new VoiceCoordinator.Dependencies(
                  new VoiceCoordinator.Access(
                      prefs,
                      social::get,
                      player -> player.equals(alice) && muted.get(),
                      (recipient, sender) ->
                          recipient.equals(bob) && sender.equals(alice) && ignored.get()),
                  new VoiceCoordinator.Gates(
                      player -> player.equals(alice) && vanished.get(),
                      enabled::get,
                      () -> 2,
                      (player, message) -> notices.add(Map.entry(player, message))),
                  new VoiceCoordinator.Telemetry(analytics, metrics, clock)));
    }

    Map<List<String>, Long> blockedCounts() {
      return metrics.counters().stream()
          .filter(c -> c.name().equals("thestorm_voice_packets_blocked_total"))
          .findFirst()
          .orElseThrow()
          .values();
    }
  }

  @Test
  void sendsOneTimeWelcomeAndTracksSessionsAndGroups() {
    var fixture = new Fixture();

    fixture.coordinator.onConnected(fixture.alice);
    assertThat(fixture.notices)
        .containsExactly(Map.entry(fixture.alice, VoiceCopy.noticeWelcome()));
    assertThat(fixture.coordinator.snapshot().connectedPlayers()).isEqualTo(1);
    assertThat(fixture.coordinator.snapshot().activeGroups()).isEqualTo(2);

    assertThat(fixture.coordinator.allowMicrophone(fixture.alice, false)).isTrue();
    assertThat(fixture.analytics.actions).containsExactly(ProductAnalytics.Action.VOICE_CONNECTED);
    assertThat(fixture.coordinator.allowMicrophone(fixture.alice, true)).isTrue();
    assertThat(fixture.coordinator.allowMicrophone(fixture.alice, true)).isTrue();
    assertThat(fixture.analytics.actions)
        .containsExactly(
            ProductAnalytics.Action.VOICE_CONNECTED, ProductAnalytics.Action.VOICE_SPOKE);

    fixture.coordinator.onGroupCreated(fixture.alice, VoiceGroupKind.ISOLATED, true);
    fixture.now.set(fixture.now.get().plusSeconds(60));
    fixture.coordinator.onDisconnected(fixture.alice);

    fixture.coordinator.onConnected(fixture.alice);
    assertThat(fixture.notices).hasSize(1);
    assertThat(fixture.analytics.events.stream().map(Map.Entry::getKey))
        .contains(
            ProductAnalytics.GameEvent.STORM_VOICE_CONNECTED,
            ProductAnalytics.GameEvent.STORM_VOICE_GROUP_CREATED,
            ProductAnalytics.GameEvent.STORM_VOICE_SESSION_ENDED);
  }

  @Test
  void enforcesMuteAndFeatureFlagOnMicrophone() {
    var fixture = new Fixture();

    fixture.muted.set(true);
    assertThat(fixture.coordinator.allowMicrophone(fixture.alice, true)).isFalse();
    assertThat(fixture.coordinator.allowMicrophone(fixture.alice, true)).isFalse();
    assertThat(fixture.notices).containsExactly(Map.entry(fixture.alice, VoiceCopy.noticeMuted()));

    fixture.muted.set(false);
    fixture.enabled.set(false);
    assertThat(fixture.coordinator.allowMicrophone(fixture.alice, true)).isFalse();

    assertThat(fixture.blockedCounts())
        .containsEntry(List.of("muted"), 2L)
        .containsEntry(List.of("disabled"), 1L);
  }

  @Test
  void enforcesAudienceGameIgnoreVanishAndFeatureFlagOnDelivery() {
    var fixture = new Fixture();

    fixture.prefs.setAudience(fixture.bob, VoiceAudience.TOWN_AND_FRIENDS).join();
    assertThat(fixture.coordinator.allowDelivery(fixture.alice, fixture.bob)).isTrue();
    fixture.prefs.setAudience(fixture.bob, VoiceAudience.FRIENDS).join();
    assertThat(fixture.coordinator.allowDelivery(fixture.alice, fixture.bob)).isFalse();

    fixture.social.set(
        new VoiceSocialSnapshot(
            Map.of(),
            Map.of(),
            new VoiceSocialSnapshot.Games(
                Map.of(fixture.alice, "settlement", fixture.bob, "settlement"), Set.of()),
            Set.of()));
    assertThat(fixture.coordinator.allowDelivery(fixture.alice, fixture.bob)).isTrue();

    fixture.ignored.set(true);
    assertThat(fixture.coordinator.allowDelivery(fixture.alice, fixture.bob)).isFalse();
    fixture.ignored.set(false);

    fixture.vanished.set(true);
    assertThat(fixture.coordinator.allowDelivery(fixture.alice, fixture.bob)).isFalse();
    fixture.vanished.set(false);

    fixture.enabled.set(false);
    assertThat(fixture.coordinator.allowDelivery(fixture.alice, fixture.bob)).isFalse();

    assertThat(fixture.blockedCounts())
        .containsEntry(List.of("audience"), 1L)
        .containsEntry(List.of("ignored"), 1L)
        .containsEntry(List.of("vanished"), 1L)
        .containsEntry(List.of("disabled"), 1L);
  }
}
