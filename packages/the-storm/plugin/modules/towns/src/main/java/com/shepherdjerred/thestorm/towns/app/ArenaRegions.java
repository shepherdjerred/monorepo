package com.shepherdjerred.thestorm.towns.app;

import com.shepherdjerred.thestorm.towns.domain.protection.Action;
import com.shepherdjerred.thestorm.towns.domain.region.AdminRegion;
import com.shepherdjerred.thestorm.towns.domain.region.BlockCorner;
import com.shepherdjerred.thestorm.towns.domain.region.RegionIndex;
import com.shepherdjerred.thestorm.towns.domain.region.RegionProfile;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import java.util.function.BiPredicate;
import java.util.function.Predicate;

/** Protected arenas where a match can grant its opponents consent to fight. Main thread only. */
public final class ArenaRegions {
  public record Corner(int x, int y, int z) {
    private Corner(BlockCorner block) {
      this(block.x(), block.y(), block.z());
    }
  }

  /** Inclusive block coordinates from the same region used for protection. */
  public record Bounds(String world, Corner min, Corner max) {}

  private final RegionIndex regions;

  private record Match(BiPredicate<UUID, UUID> opponents, Predicate<UUID> fighting) {}

  private final Map<AdminRegion, Match> matches = new HashMap<>();

  public ArenaRegions(RegionIndex regions) {
    this.regions = regions;
  }

  public Bounds require(String id) {
    var box = arena(id).areas().cuboids().getFirst();
    return new Bounds(box.world(), new Corner(box.from()), new Corner(box.to()));
  }

  public void bind(String id, BiPredicate<UUID, UUID> opponents) {
    bind(id, opponents, player -> false);
  }

  public void bind(String id, BiPredicate<UUID, UUID> opponents, Predicate<UUID> fighting) {
    if (matches.putIfAbsent(arena(id), new Match(opponents, fighting)) != null) {
      throw new IllegalStateException("Arena already bound: " + id);
    }
  }

  public void unbind(String id) {
    matches.remove(arena(id));
  }

  public boolean opponents(AdminRegion region, UUID attacker, UUID victim) {
    var match = matches.get(region);
    return match != null && !attacker.equals(victim) && match.opponents().test(attacker, victim);
  }

  public boolean bound(AdminRegion region) {
    return matches.containsKey(region);
  }

  public boolean fighting(AdminRegion region, UUID player) {
    var match = matches.get(region);
    return match != null && match.fighting().test(player);
  }

  private AdminRegion arena(String id) {
    var region =
        regions.byId(id).orElseThrow(() -> new IllegalStateException("Missing arena: " + id));
    if (region.profile() != RegionProfile.ARENA
        || !region.areas().chunks().isEmpty()
        || region.areas().cuboids().size() != 1
        || region.allow().stream().anyMatch(rule -> rule.action() == Action.ATTACK_PLAYER)) {
      throw new IllegalStateException(
          id + " must be a single ARENA cuboid without an ATTACK_PLAYER allowance");
    }
    return region;
  }
}
