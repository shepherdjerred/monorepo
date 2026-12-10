package com.shepherdjerred.thestorm.stats.app;

import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import org.jspecify.annotations.Nullable;

/** Off-thread port for reading saved vanilla player stats and advancement JSON files. */
public interface VanillaPlayerData {

  record AdvancementCounts(int stormCount, int vanillaCount, Map<String, Integer> byTab) {

    public static final AdvancementCounts EMPTY = new AdvancementCounts(0, 0, Map.of());

    public AdvancementCounts {
      byTab = Map.copyOf(byTab);
    }
  }

  record SavedPlayerData(
      StatsWire.@Nullable PlayerVanillaStatsSnapshot vanillaStats,
      StatsWire.@Nullable PlayerResources resources,
      AdvancementCounts advancements) {

    public static final SavedPlayerData EMPTY =
        new SavedPlayerData(null, null, AdvancementCounts.EMPTY);
  }

  /** Lists all player UUIDs that have saved vanilla statistics files. */
  CompletableFuture<Set<UUID>> discoverPlayerUuids();

  /** Reads saved vanilla statistics and advancements for {@code playerUuid}. */
  CompletableFuture<SavedPlayerData> readPlayer(UUID playerUuid);

  static VanillaPlayerData empty() {
    return new VanillaPlayerData() {
      @Override
      public CompletableFuture<Set<UUID>> discoverPlayerUuids() {
        return CompletableFuture.completedFuture(Set.of());
      }

      @Override
      public CompletableFuture<SavedPlayerData> readPlayer(UUID playerUuid) {
        return CompletableFuture.completedFuture(SavedPlayerData.EMPTY);
      }
    };
  }
}
