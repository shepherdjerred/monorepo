package com.shepherdjerred.thestorm.skylands.domain.isles;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Deque;
import java.util.EnumMap;
import java.util.List;
import java.util.Map;

/** Places the lands and deals them their biomes. */
final class LandPlanner {
  /** Four sizes of land: how many there are, and how large. */
  private static final int[] COUNT = {13, 26, 46, 70};

  private static final double[] LARGEST = {310, 190, 125, 82};
  private static final double[] SMALLEST = {200, 125, 82, 52};
  private static final int TRIES = 900;
  private static final int MUSHROOMS = 5;
  private static final List<Family> SECTORS =
      List.of(Family.STORM, Family.GROWTH, Family.FROST, Family.RUINS);

  private final Draft draft;
  private final Maker maker;

  LandPlanner(Draft draft, Maker maker) {
    this.draft = draft;
    this.maker = maker;
  }

  void place() {
    maker.land(new Vec(0, 120, 0), 210);
    for (var tier = 0; tier < COUNT.length; tier++) {
      var placed = 0;
      for (var t = 0; t < TRIES && placed < COUNT[tier]; t++) if (land(tier)) placed++;
    }
  }

  private boolean land(int tier) {
    var size = Noise.lerp(SMALLEST[tier], LARGEST[tier], draft.roll());
    var a = draft.roll() * Math.PI * 2;
    var q = Math.sqrt(draft.roll()) * (Draft.LIMIT - size);
    var x = Math.cos(a) * q;
    var z = Math.sin(a) * q;
    for (var l : draft.lands) {
      var apart = (l.r + size) * .95 + (tier == 0 ? 330 : 48);
      if (Math.hypot(l.x - x, l.z - z) < apart) return false;
    }
    var hills = 122 + 125 * draft.noise.at(x / 900, z / 900, 41);
    var y = Math.clamp(hills + (draft.roll() - .5) * 44, 28, 212);
    maker.land(new Vec(x, y, z), size);
    return true;
  }

  private Family sector(double x, double z) {
    if (Math.hypot(x, z) < 420) return Family.TEMPERATE;
    var a = Math.atan2(z, x) + .55 * draft.noise.at(x / 700, z / 700, 91);
    return SECTORS.get(Math.floorMod((int) Math.floor(a / (Math.PI / 2)), 4));
  }

  /**
   * Every fifth land is temperate. Biomes are dealt like cards, so each one turns up on several
   * lands.
   */
  void deal() {
    var decks = new EnumMap<Family, Deque<IsleBiome>>(Family.class);
    var turn = 0;
    var small = new ArrayList<Island>();
    for (var l : draft.lands) {
      l.family = sector(l.x, l.z);
      if (l.family != Family.TEMPERATE && turn++ % 5 == 2) l.family = Family.TEMPERATE;
      var want = biomes(l.r);
      l.biomes = hand(decks, l.family, want);
      if (want == 1) small.add(l);
      l.lava =
          l.family == Family.STORM
              && !l.biomes.contains(IsleBiome.PALE_GARDEN)
              && !l.biomes.contains(IsleBiome.WINDSWEPT_FOREST)
              && draft.dice().nextInt(4) > 0;
    }
    Collections.shuffle(small, draft.dice());
    for (var l : small.subList(0, MUSHROOMS)) {
      l.biomes = List.of(IsleBiome.MUSHROOM_FIELDS);
      l.lava = false;
    }
  }

  private static int biomes(double r) {
    if (r > 190) return 4;
    if (r > 128) return 3;
    return r > 96 ? 2 : 1;
  }

  private List<IsleBiome> hand(Map<Family, Deque<IsleBiome>> decks, Family family, int want) {
    var got = new ArrayList<IsleBiome>();
    var deck = decks.computeIfAbsent(family, k -> new ArrayDeque<>());
    while (got.size() < want) {
      if (deck.isEmpty()) {
        var all = new ArrayList<>(IsleBiome.of(family));
        Collections.shuffle(all, draft.dice());
        deck.addAll(all);
      }
      var biome = deck.remove();
      if (!got.contains(biome)) got.add(biome);
    }
    return List.copyOf(got);
  }
}
