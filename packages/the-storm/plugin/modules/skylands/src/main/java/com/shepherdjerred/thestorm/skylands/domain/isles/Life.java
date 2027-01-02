package com.shepherdjerred.thestorm.skylands.domain.isles;

import com.shepherdjerred.thestorm.skylands.domain.Lcg48;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/** Who lives in a chunk from the start. The server's own spawning does the rest. */
public final class Life {
  /** How far in front of a giant hive its bees are let out, and how high above its foot. */
  private static final int AHEAD = 11;

  private static final int ABOVE = 5;

  private final Ground ground;
  private final Map<Long, List<Spot>> people = new HashMap<>();
  private final Map<Long, List<Spot>> hives = new HashMap<>();

  Life(Ground ground, List<Structure> structures) {
    this.ground = ground;
    for (var s : structures) {
      for (var p : s.people()) add(people, p);
      var site = s.site();
      if (site.kind() != Kind.GIANT_BEEHIVE) continue;
      var x = site.x() + Turn.dx(site.turn()) * AHEAD;
      var z = site.z() + Turn.dz(site.turn()) * AHEAD;
      add(hives, new Spot(x, site.y() + ABOVE, z));
    }
  }

  private static void add(Map<Long, List<Spot>> to, Spot at) {
    to.computeIfAbsent(Grid.key(at.x() >> 4, at.z() >> 4), k -> new ArrayList<>()).add(at);
  }

  /** Where villagers stand. */
  public List<Spot> people(int cx, int cz) {
    return List.copyOf(people.getOrDefault(Grid.key(cx, cz), List.of()));
  }

  /** In front of a giant hive: the lowest height at which its bees may fly. */
  public List<Spot> hives(int cx, int cz) {
    return List.copyOf(hives.getOrDefault(Grid.key(cx, cz), List.of()));
  }

  /** Lake fish that these biomes never spawn by themselves. */
  public enum Fish {
    COD,
    SALMON,
    TROPICAL_FISH
  }

  /** A few fish in one place. */
  public record Shoal(Spot at, Fish fish) {}

  /** The fish of one chunk in three, if it has a lake deep enough. */
  public @Nullable Shoal shoal(int cx, int cz) {
    var dice = new Lcg48(cx * 341873128712L + cz * 132897987541L);
    if (dice.nextInt(3) > 0) return null;
    var x = cx * 16 + 4 + dice.nextInt(8);
    var z = cz * 16 + 4 + dice.nextInt(8);
    var s = ground.column(x, z).stream().max(Comparator.comparingInt(Span::top)).orElse(null);
    if (s == null || !s.wet() || s.island().lava) return null;
    if (s.water() >= BlockChunk.HIGH || s.water() - s.top() < 3) return null;
    return new Shoal(new Spot(x, s.water() - 1, z), fish(s, new Spot(x, s.top(), z), dice));
  }

  private Fish fish(Span lake, Spot bed, Lcg48 dice) {
    var family = ground.biomes.biome(lake.island(), bed.x(), bed.z()).family();
    if (family == Family.GROWTH) return Fish.TROPICAL_FISH;
    if (family == Family.FROST) return Fish.SALMON;
    return dice.nextInt(3) == 0 ? Fish.SALMON : Fish.COD;
  }
}
