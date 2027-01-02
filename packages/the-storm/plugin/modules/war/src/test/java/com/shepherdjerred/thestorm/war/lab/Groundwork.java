package com.shepherdjerred.thestorm.war.lab;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockGrid;
import com.shepherdjerred.thestorm.sndbots.domain.map.Footways;
import com.shepherdjerred.thestorm.sndbots.sim.Matter;
import com.shepherdjerred.thestorm.sndbots.sim.Quarry;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.function.Function;

/** A town's ground, which keeps count of what automatons do to it and whether they had to. */
final class Groundwork implements Quarry {

  /**
   * Where an automaton is and where it was sent. Any of the goals may be the one it is going to, so
   * only one that could walk to them all had no need to dig.
   */
  record Errand(Vec3 at, List<Vec3> goals) {}

  private final Landscape land;
  private final Function<UUID, Errand> errands;
  private Optional<Footways> ways = Optional.empty();
  private long surveyed;
  private int dug;
  private int built;
  private int needless;

  Groundwork(Landscape land, Function<UUID, Errand> errands) {
    this.land = land;
    this.errands = errands;
  }

  @Override
  public BlockGrid blocks() {
    return land.blocks();
  }

  @Override
  public Matter matter(BlockPos cell) {
    return land.matter(cell);
  }

  @Override
  public void dug(BlockPos cell, UUID bot) {
    judge(bot);
    dug++;
    land.dug(cell, bot);
  }

  @Override
  public void built(BlockPos cell, UUID bot) {
    judge(bot);
    built++;
    land.built(cell, bot);
  }

  /** Asks about the ground as it was before the block went. */
  private void judge(UUID bot) {
    var errand = errands.apply(bot);
    var ground = ways();
    if (!errand.goals().isEmpty()
        && errand.goals().stream().allMatch(goal -> ground.joined(errand.at(), goal))) needless++;
  }

  /** The ways there are on foot now. */
  Footways ways() {
    if (ways.isEmpty() || land.blocks().revision() != surveyed) {
      ways = Optional.of(Footways.over(land.blocks()));
      surveyed = land.blocks().revision();
    }
    return ways.orElseThrow();
  }

  Toil toil(double alive) {
    return new Toil(alive, dug, built, needless);
  }
}
