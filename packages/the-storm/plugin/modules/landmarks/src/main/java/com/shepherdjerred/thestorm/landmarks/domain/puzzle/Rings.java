package com.shepherdjerred.thestorm.landmarks.domain.puzzle;

import java.util.ArrayList;
import java.util.List;
import java.util.random.RandomGenerator;

/**
 * Rings that have to show the same signs as the sky. Turning one turns the next one with it, so
 * they are set from the first to the last. Every puzzle can be solved.
 */
public final class Rings {

  /** What a turn did. */
  public enum Turned {
    TURNED,
    /** Every ring shows what the sky shows. */
    MATCHED,
    /** That was one turn too many: the rings slip, and the sky has changed. */
    SLIPPED
  }

  /**
   * How hard it is.
   *
   * @param count how many rings there are
   * @param signs how many signs each ring has
   * @param spare how many more turns there are than the shortest way needs
   */
  public record Size(int count, int signs, int spare) {
    public Size {
      if (count < 1 || signs < 2 || spare < 0) {
        throw new IllegalArgumentException("rings need signs to turn through");
      }
    }
  }

  private final Size size;
  private final RandomGenerator random;
  private final int[] sky;
  private final int[] now;
  private int left;

  public Rings(Size size, RandomGenerator random) {
    this.size = size;
    this.random = random;
    sky = new int[size.count()];
    now = new int[size.count()];
    deal();
  }

  /** Chooses a sky, and turns every ring back from it at least once. */
  private void deal() {
    left = size.spare();
    for (var k = 0; k < sky.length; k++) {
      sky[k] = random.nextInt(size.signs());
      now[k] = sky[k];
    }
    for (var k = 0; k < sky.length; k++) {
      var turns = 1 + random.nextInt(size.signs() - 1);
      left += turns;
      shift(k, -turns);
    }
  }

  private void shift(int ring, int by) {
    now[ring] = Math.floorMod(now[ring] + by, size.signs());
    if (ring + 1 < now.length) {
      now[ring + 1] = Math.floorMod(now[ring + 1] + by, size.signs());
    }
  }

  public Turned turn(int ring) {
    shift(ring, 1);
    left--;
    if (matched() == now.length) return Turned.MATCHED;
    if (left > 0) return Turned.TURNED;
    deal();
    return Turned.SLIPPED;
  }

  /** How many rings show what the sky shows. */
  public int matched() {
    var same = 0;
    for (var k = 0; k < now.length; k++) if (now[k] == sky[k]) same++;
    return same;
  }

  /** How many turns are left before the rings slip. */
  public int left() {
    return left;
  }

  /** The sign each ring shows. */
  public List<Integer> now() {
    return list(now);
  }

  /** The sign the sky shows for each ring. */
  public List<Integer> sky() {
    return list(sky);
  }

  private static List<Integer> list(int[] signs) {
    var out = new ArrayList<Integer>();
    for (var sign : signs) out.add(sign);
    return List.copyOf(out);
  }
}
