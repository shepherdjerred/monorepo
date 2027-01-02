package com.shepherdjerred.thestorm.skylands.domain.isles;

import java.util.List;
import java.util.function.Supplier;

/** Checks a planned world: that it is whole, that it can be walked, and that nothing floats. */
public final class Checks {
  private Checks() {}

  /**
   * Reads the world twice, to see that both come out the same.
   *
   * @param plan the text of the plan
   * @param pieces the packed structures
   */
  public static Report run(long seed, String plan, String pieces) {
    var isles = Isles.read(seed, plan, pieces);
    List<Supplier<Report>> checks =
        List.of(
            () -> LandCheck.run(isles),
            () -> StandCheck.run(isles),
            () -> ChunkCheck.run(isles, Isles.read(seed, plan, pieces)),
            () -> RoadProof.run(isles),
            () -> SpanProof.run(isles));
    var out = new Report();
    checks.parallelStream().map(Supplier::get).forEachOrdered(out::add);
    return out;
  }
}
