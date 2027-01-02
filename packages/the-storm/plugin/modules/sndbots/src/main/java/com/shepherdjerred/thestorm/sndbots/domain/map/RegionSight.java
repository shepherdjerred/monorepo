package com.shepherdjerred.thestorm.sndbots.domain.map;

import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import java.util.BitSet;
import java.util.List;
import java.util.concurrent.atomic.AtomicLongArray;

/**
 * Works out which regions can see which: two do when an edge joins them, or when any eye of one has
 * a clear line to any of the other. Each pair is worked out when first asked about and then kept. A
 * battle asks about few of the millions of pairs in a town, and a stored map asks for them all.
 */
final class RegionSight implements RegionPairs {

  private static final long ASKED = 1;
  private static final long SEEN = 2;

  private final Sightlines sight;
  private final BitSet joined;
  private final int count;

  /** The first eye of each region, with the number of eyes at the end. */
  private final int[] first;

  /** Two bits a pair, {@link #ASKED} and {@link #SEEN}. Two threads can only store the same. */
  private final AtomicLongArray answers;

  /**
   * @param samples the eyes that stand for each region
   * @param joined bit {@code a * count + b} set for regions that see each other whatever the eyes
   *     say
   */
  RegionSight(VoxelGrid grid, List<List<Vec3>> samples, BitSet joined) {
    sight = new Sightlines(grid, samples.stream().flatMap(List::stream).toList());
    this.joined = (BitSet) joined.clone();
    count = samples.size();
    first = new int[count + 1];
    for (var region = 0; region < count; region++)
      first[region + 1] = first[region] + samples.get(region).size();
    answers = new AtomicLongArray((int) ((long) count * count / (Long.SIZE / 2)) + 1);
  }

  @Override
  public boolean canSee(int a, int b) {
    if (a == b || joined.get(a * count + b)) return true;
    // Always from the lower region to the higher: a ray back can pass an edge on its other side.
    var from = Math.min(a, b);
    var to = Math.max(a, b);
    var pair = from * count + to;
    var word = pair / (Long.SIZE / 2);
    var shift = pair % (Long.SIZE / 2) * 2;
    var answer = answers.get(word) >>> shift;
    if ((answer & ASKED) != 0) return (answer & SEEN) != 0;
    var seen = sees(sight.new Watch(), from, to);
    answers.getAndAccumulate(
        word, (seen ? ASKED | SEEN : ASKED) << shift, (known, found) -> known | found);
    return seen;
  }

  @Override
  public BitSet table() {
    var table = (BitSet) joined.clone();
    var watch = sight.new Watch();
    for (var a = 0; a < count; a++) {
      table.set(a * count + a);
      for (var b = a + 1; b < count; b++) {
        if (sees(watch, a, b)) {
          table.set(a * count + b);
          table.set(b * count + a);
        }
      }
    }
    return table;
  }

  private boolean sees(Sightlines.Watch watch, int a, int b) {
    for (var eye = first[a]; eye < first[a + 1]; eye++) {
      for (var other = first[b]; other < first[b + 1]; other++) {
        if (watch.clear(eye, other)) return true;
      }
    }
    return false;
  }
}
