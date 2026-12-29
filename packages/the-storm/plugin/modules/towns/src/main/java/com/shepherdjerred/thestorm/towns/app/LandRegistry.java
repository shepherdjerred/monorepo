package com.shepherdjerred.thestorm.towns.app;

import com.shepherdjerred.thestorm.towns.domain.claiming.OutpostSlots;
import com.shepherdjerred.thestorm.towns.domain.land.ChunkPos;
import com.shepherdjerred.thestorm.towns.domain.town.LandEdit;
import com.shepherdjerred.thestorm.towns.domain.town.LandZone;
import com.shepherdjerred.thestorm.towns.domain.town.Nation;
import com.shepherdjerred.thestorm.towns.domain.town.TownCharter;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

/** Main-thread index of settlement metadata. Rebuilt from the same snapshot as claims. */
public final class LandRegistry {
  private final Map<UUID, ChunkPos> centers = new HashMap<>();

  private final Map<OutpostSlots.Holding, Integer> paid = new HashMap<>();

  private final Map<UUID, TownCharter> charters = new HashMap<>();
  private final Map<ChunkPos, LandZone> zones = new HashMap<>();

  private final NationBook nations = new NationBook();
  private final LandGrants grants = new LandGrants();

  public LandGrants grants() {
    return grants;
  }

  public NationBook nations() {
    return nations;
  }

  public record Geography(Map<UUID, ChunkPos> centers, Map<OutpostSlots.Holding, Integer> paid) {
    public Geography {
      centers = Map.copyOf(centers);
      paid = Map.copyOf(paid);
    }
  }

  public record Rules(Map<UUID, TownCharter> charters, Map<ChunkPos, LandZone> zones) {
    public Rules {
      charters = Map.copyOf(charters);
      zones = Map.copyOf(zones);
    }
  }

  public record Snapshot(
      Geography geography, Rules rules, List<Nation> nations, List<LandReceipt> grants) {
    static final Snapshot EMPTY =
        new Snapshot(
            new Geography(Map.of(), Map.of()), new Rules(Map.of(), Map.of()), List.of(), List.of());

    public Snapshot {
      nations = List.copyOf(nations);
      grants = List.copyOf(grants);
    }
  }

  void load(Snapshot snapshot) {
    centers.clear();
    centers.putAll(snapshot.geography().centers());
    paid.clear();
    paid.putAll(snapshot.geography().paid());
    charters.clear();
    charters.putAll(snapshot.rules().charters());
    zones.clear();
    zones.putAll(snapshot.rules().zones());
    nations.load(snapshot.nations());
    grants.load(snapshot.grants());
  }

  public TownCharter charter(UUID town) {
    return charters.getOrDefault(town, TownCharter.Preset.STANDARD.charter());
  }

  public LandZone zone(ChunkPos chunk) {
    return zones.getOrDefault(chunk, LandZone.OPEN);
  }

  void clearZone(ChunkPos chunk) {
    zones.remove(chunk);
  }

  void apply(LandEdit edit) {
    switch (edit) {
      case LandEdit.Diplomacy change -> nations.apply(change);
      case LandEdit.Settings settings -> charters.put(settings.town(), settings.after());
      case LandEdit.Zone zone -> {
        if (zone.after() == LandZone.OPEN) clearZone(zone.chunk());
        else zones.put(zone.chunk(), zone.after());
      }
    }
  }

  public int paid(UUID town, String world) {
    return paid.getOrDefault(new OutpostSlots.Holding(town, world), 0);
  }

  void purchased(UUID town, String world, int count) {
    paid.put(new OutpostSlots.Holding(town, world), count);
  }

  public Optional<ChunkPos> core(UUID town) {
    return Optional.ofNullable(centers.get(town));
  }

  void anchor(UUID town, ChunkPos center) {
    centers.putIfAbsent(town, center);
  }

  void forget(UUID town) {
    centers.remove(town);
    charters.remove(town);
    nations.forget(town);
    grants.forget(town);
    paid.keySet().removeIf(key -> key.town().equals(town));
  }
}
