package com.shepherdjerred.thestorm.returning.app;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.returning.domain.LegacyGrant;
import com.shepherdjerred.thestorm.returning.domain.LegacyRoster;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import org.junit.jupiter.api.Test;

final class LegacyRegistryTest {

  private static final UUID ARCHIVED = UUID.fromString("455dad50-64e1-45ce-a45e-550b90c1d7b0");
  private static final LegacyRoster ROSTER =
      LegacyRoster.parse(
          LegacyRoster.COLUMNS + "\n" + ARCHIVED + ",RiotShielder,main-map1-2015-07-09,\n");
  private static final Instant AT = Instant.parse("2026-12-01T00:00:00Z");

  /** An in-memory store that counts calls, so tests can prove reads never reach it. */
  private static final class MemoryGrants implements LegacyGrants {
    final Map<UUID, LegacyGrant> rows = new ConcurrentHashMap<>();
    final List<String> calls = new ArrayList<>();
    boolean failSaves;

    @Override
    public CompletableFuture<List<LegacyGrant>> all() {
      calls.add("all");
      return CompletableFuture.completedFuture(List.copyOf(rows.values()));
    }

    @Override
    public CompletableFuture<Boolean> grant(LegacyGrant grant) {
      calls.add("grant");
      if (failSaves) {
        return CompletableFuture.failedFuture(new IllegalStateException("disk full"));
      }
      return CompletableFuture.completedFuture(rows.putIfAbsent(grant.player(), grant) == null);
    }

    @Override
    public CompletableFuture<Boolean> revoke(UUID player) {
      calls.add("revoke");
      return CompletableFuture.completedFuture(rows.remove(player) != null);
    }
  }

  private static LegacyGrant grant(UUID player) {
    return new LegacyGrant(player, "Missed", Optional.of("forum post"), "console", AT);
  }

  @Test
  void rosterAndLoadedGrantsAreLegacyWithoutTouchingTheStore() {
    var store = new MemoryGrants();
    var granted = UUID.randomUUID();
    var registry = new LegacyRegistry(ROSTER, store, List.of(grant(granted)));

    assertThat(registry.isLegacy(ARCHIVED)).isTrue();
    assertThat(registry.profile(ARCHIVED).orElseThrow().name()).isEqualTo("RiotShielder");
    assertThat(registry.grant(ARCHIVED)).isEmpty();
    assertThat(registry.isLegacy(granted)).isTrue();
    assertThat(registry.profile(granted)).isEmpty();
    assertThat(registry.grant(granted)).contains(grant(granted));
    assertThat(registry.isLegacy(UUID.randomUUID())).isFalse();
    assertThat(store.calls).isEmpty();
  }

  @Test
  void addingAGrantPersistsItThenCachesIt() {
    var store = new MemoryGrants();
    var registry = new LegacyRegistry(ROSTER, store, List.of());
    var missed = UUID.randomUUID();

    assertThat(registry.add(grant(missed)).join()).isEqualTo(LegacyRegistry.Granted.GRANTED);
    assertThat(registry.isLegacy(missed)).isTrue();
    assertThat(store.rows).containsKey(missed);
    assertThat(registry.add(grant(missed)).join())
        .isEqualTo(LegacyRegistry.Granted.ALREADY_GRANTED);
    assertThat(registry.add(grant(ARCHIVED)).join()).isEqualTo(LegacyRegistry.Granted.ON_ROSTER);
    assertThat(store.calls).containsExactly("grant");
  }

  @Test
  void removingAGrantRevokesOnlyStaffGrants() {
    var store = new MemoryGrants();
    var missed = UUID.randomUUID();
    store.rows.put(missed, grant(missed));
    var registry = new LegacyRegistry(ROSTER, store, List.of(grant(missed)));

    assertThat(registry.remove(ARCHIVED).join()).isEqualTo(LegacyRegistry.Revoked.ON_ROSTER);
    assertThat(registry.remove(missed).join()).isEqualTo(LegacyRegistry.Revoked.REVOKED);
    assertThat(registry.isLegacy(missed)).isFalse();
    assertThat(registry.remove(missed).join()).isEqualTo(LegacyRegistry.Revoked.NOT_GRANTED);
    assertThat(store.calls).containsExactly("revoke");
  }

  @Test
  void aFailedSaveLeavesThePlayerUnchanged() {
    var store = new MemoryGrants();
    store.failSaves = true;
    var registry = new LegacyRegistry(ROSTER, store, List.of());
    var missed = UUID.randomUUID();

    assertThat(registry.add(grant(missed))).isCompletedExceptionally();
    assertThat(registry.isLegacy(missed)).isFalse();
  }

  @Test
  void duplicateLoadedGrantsFailStartup() {
    var missed = UUID.randomUUID();
    assertThatThrownBy(() ->
            new LegacyRegistry(ROSTER, new MemoryGrants(), List.of(grant(missed), grant(missed))))
        .isInstanceOf(IllegalStateException.class);
  }
}
