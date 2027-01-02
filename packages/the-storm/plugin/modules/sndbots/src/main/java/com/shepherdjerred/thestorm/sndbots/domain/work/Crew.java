package com.shepherdjerred.thestorm.sndbots.domain.work;

import com.shepherdjerred.thestorm.sndbots.domain.geom.AABB;
import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Standing;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.world.CombatantId;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/** Where everybody in a battle is at one moment, by the blocks they stand on and stand in. */
public final class Crew {

  /** Nobody at all. */
  public static final Crew NOBODY = new Crew(List.of());

  private static final double EPSILON = 0.001;

  /** Somebody alive. */
  public record Member(CombatantId id, String side, Vec3 feet) {}

  private final Map<BlockPos, List<Member>> floors = new HashMap<>();
  private final Map<BlockPos, List<Member>> rooms = new HashMap<>();

  public Crew(List<Member> members) {
    for (var member : members) {
      for (var cell : Standing.under(member.feet())) note(floors, cell, member);
      var body = AABB.playerAt(member.feet(), false);
      var low = BlockPos.of(body.min().plus(EPSILON, EPSILON, EPSILON));
      var high = BlockPos.of(body.max().plus(-EPSILON, -EPSILON, -EPSILON));
      for (var x = low.x(); x <= high.x(); x++) {
        for (var y = low.y(); y <= high.y(); y++) {
          for (var z = low.z(); z <= high.z(); z++) note(rooms, new BlockPos(x, y, z), member);
        }
      }
    }
  }

  private static void note(Map<BlockPos, List<Member>> where, BlockPos cell, Member member) {
    where.computeIfAbsent(cell, ignored -> new ArrayList<>()).add(member);
  }

  /** Whether a friend of {@code id}, on {@code side}, stands on the block in {@code cell}. */
  public boolean bears(BlockPos cell, CombatantId id, String side) {
    return floors.getOrDefault(cell, List.of()).stream()
        .anyMatch(member -> member.side().equals(side) && !member.id().equals(id));
  }

  /** Whether anybody at all is partly in {@code cell}. */
  public boolean fills(BlockPos cell) {
    return rooms.containsKey(cell);
  }

  /** Whether anybody but {@code id} is partly in {@code cell}. */
  public boolean fills(BlockPos cell, CombatantId id) {
    return rooms.getOrDefault(cell, List.of()).stream().anyMatch(member -> !member.id().equals(id));
  }
}
