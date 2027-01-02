package com.shepherdjerred.thestorm.sndbots.domain.live;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.map.LaunchData;
import com.shepherdjerred.thestorm.sndbots.domain.world.Hop;
import com.shepherdjerred.thestorm.sndbots.domain.world.JumpLaunch;
import com.shepherdjerred.thestorm.sndbots.domain.world.Waypoint;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;

/** Turns the chain of records to some place into the steps a body follows. */
final class Retrace {
  private static final LaunchData LEAP = LaunchData.standard(new byte[] {Hop.LEAP.code()});

  private final Workspace space;
  private final Records records;

  Retrace(Workspace space, Records records) {
    this.space = space;
    this.records = records;
  }

  List<Step> to(int last) {
    var chain = new ArrayDeque<Integer>();
    for (var record = last; record != Records.NONE; record = records.parent[record])
      chain.push(record);
    var steps = new ArrayList<Step>();
    for (var record : chain) step(record).ifPresent(steps::add);
    return steps;
  }

  private Optional<Step> step(int record) {
    var hop = records.hop[record];
    if (hop == null) return Optional.empty();
    space.changes.liftTo(0);
    space.changes.layAll(records.changes[record]);
    var cell = space.window.cell(records.cell[record]);
    var ticks = records.ticks[record];
    var labour = labour(record);
    var launch = hop == Hop.LEAP ? launch(record) : Optional.<JumpLaunch>empty();
    return Optional.of(
        new Step(cell, new Waypoint(feet(cell), hop, launch, landing(cell, hop)), ticks, labour));
  }

  private Optional<JumpLaunch> launch(int record) {
    var from = space.window.cell(records.cell[records.parent[record]]);
    var to = space.window.cell(records.cell[record]);
    return LEAP.launch(0, feet(from), feet(to), records.flight[record]);
  }

  private Vec3 feet(BlockPos cell) {
    return cell.feet().plus(0, space.footing.halfOffset(cell.x(), cell.y(), cell.z()) * 0.5, 0);
  }

  private Waypoint.Landing landing(BlockPos cell, Hop hop) {
    // A fall lands in water only where the water breaks it; a swim or a climb wherever it is.
    var falls = hop == Hop.DROP || hop == Hop.LEAP;
    var wet =
        falls
            ? space.footing.cushions(cell.x(), cell.y(), cell.z())
            : space.footing.floats(cell.x(), cell.y(), cell.z());
    if (wet) return Waypoint.Landing.WATER;
    return hop == Hop.CLIMB ? Waypoint.Landing.CLIMB : Waypoint.Landing.GROUND;
  }

  /** The work done for a step alone, in the order it is done. */
  private List<Labour> labour(int record) {
    var parent = records.parent[record];
    var before = parent == Records.NONE ? Changes.NONE : records.changes[parent];
    var labour = new ArrayDeque<Labour>();
    var changes = space.changes;
    for (var at = records.changes[record]; at != before; at = changes.older(at)) {
      if (changes.kind(at) == Changes.FELL) continue;
      var kind = changes.kind(at) == Changes.PLACED ? Labour.Kind.PLACE : Labour.Kind.BREAK;
      labour.push(new Labour(kind, space.window.cell(changes.cell(at)), changes.ticks(at)));
    }
    return List.copyOf(labour);
  }
}
