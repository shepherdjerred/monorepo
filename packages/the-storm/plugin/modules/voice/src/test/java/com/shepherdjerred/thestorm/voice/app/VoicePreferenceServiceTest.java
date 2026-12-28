package com.shepherdjerred.thestorm.voice.app;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.voice.domain.VoiceAudience;
import com.shepherdjerred.thestorm.voice.domain.VoicePreference;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import org.junit.jupiter.api.Test;

final class VoicePreferenceServiceTest {

  private static final class GatedVoiceStore implements VoiceStore {
    final Map<UUID, VoicePreference> persisted = new ConcurrentHashMap<>();
    final List<CompletableFuture<Void>> gates = new ArrayList<>();
    final List<VoicePreference> writeOrder = new ArrayList<>();

    @Override
    public CompletableFuture<Map<UUID, VoicePreference>> loadAll() {
      return CompletableFuture.completedFuture(Map.of());
    }

    @Override
    public CompletableFuture<Void> save(UUID player, VoicePreference preference) {
      var gate = new CompletableFuture<Void>();
      gates.add(gate);
      writeOrder.add(preference);
      return gate.thenRun(() -> persisted.put(player, preference));
    }

    @Override
    public CompletableFuture<Void> delete(UUID player) {
      var gate = new CompletableFuture<Void>();
      gates.add(gate);
      return gate.thenRun(() -> persisted.remove(player));
    }
  }

  @Test
  void serializesNoticeSeenAndAudienceWritesInCacheOrder() {
    var store = new GatedVoiceStore();
    var service = new VoicePreferenceService(store, e -> {});
    service.load().join();

    var player = UUID.randomUUID();
    assertThat(service.markNoticeSeenIfFirst(player)).isTrue();
    var audienceSave = service.setAudience(player, VoiceAudience.OFF);

    // Only the first write has been submitted while it is still in flight.
    assertThat(store.gates).hasSize(1);
    assertThat(store.writeOrder).containsExactly(new VoicePreference(VoiceAudience.EVERYONE, true));

    // Completing the first write triggers the second write carrying both mutations.
    store.gates.getFirst().complete(null);
    assertThat(store.gates).hasSize(2);
    assertThat(store.writeOrder)
        .containsExactly(
            new VoicePreference(VoiceAudience.EVERYONE, true),
            new VoicePreference(VoiceAudience.OFF, true));

    store.gates.get(1).complete(null);
    assertThat(audienceSave.join().isOk()).isTrue();
    assertThat(service.preference(player)).isEqualTo(new VoicePreference(VoiceAudience.OFF, true));
    assertThat(store.persisted.get(player)).isEqualTo(new VoicePreference(VoiceAudience.OFF, true));
  }

  @Test
  void serializesAudienceChangeBeforeNoticeSeenAndReset() {
    var store = new GatedVoiceStore();
    var service = new VoicePreferenceService(store, e -> {});
    service.load().join();

    var player = UUID.randomUUID();
    var audienceSave = service.setAudience(player, VoiceAudience.OFF);
    assertThat(service.markNoticeSeenIfFirst(player)).isTrue();
    var reset = service.resetPlayer(player);

    assertThat(store.gates).hasSize(1);
    store.gates.getFirst().complete(null);
    assertThat(audienceSave.join().isOk()).isTrue();

    assertThat(store.gates).hasSize(2);
    assertThat(store.writeOrder.get(1)).isEqualTo(new VoicePreference(VoiceAudience.OFF, true));
    store.gates.get(1).complete(null);

    assertThat(store.gates).hasSize(3);
    store.gates.get(2).complete(null);
    reset.join();

    assertThat(service.preference(player)).isEqualTo(VoicePreference.DEFAULT);
    assertThat(store.persisted).doesNotContainKey(player);
  }
}
