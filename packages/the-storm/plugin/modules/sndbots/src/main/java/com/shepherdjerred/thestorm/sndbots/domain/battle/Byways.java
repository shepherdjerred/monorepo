package com.shepherdjerred.thestorm.sndbots.domain.battle;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.live.BlockWork;
import com.shepherdjerred.thestorm.sndbots.domain.live.Step;
import com.shepherdjerred.thestorm.sndbots.domain.world.CombatantId;
import com.shepherdjerred.thestorm.sndbots.domain.world.CombatantView;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Where everybody is about to walk, so that nobody shuts a friend's way with a block or takes the
 * ground out from under it. Any thread may ask.
 */
final class Byways {

  /** Each bot's next steps on foot. */
  private final Map<CombatantId, List<BlockPos>> byways = new ConcurrentHashMap<>();

  /**
   * Takes in the next of {@code bot}'s steps. Only those before it has to dig count: two that dig
   * through the same wall are not in each other's way.
   */
  void take(CombatantId bot, List<Step> steps) {
    var cells = steps.stream().takeWhile(step -> step.labour().isEmpty()).map(Step::cell).toList();
    byways.put(bot, cells);
  }

  /**
   * {@code work} by {@code bot}, leaving alone what its living {@code side} is about to walk on.
   */
  BlockWork spare(BlockWork work, CombatantId bot, List<CombatantView> side) {
    var walked = new HashSet<BlockPos>();
    for (var friend : side)
      if (!friend.id().equals(bot)) walked.addAll(byways.getOrDefault(friend.id(), List.of()));
    return new Spared(work, walked);
  }

  /** Tools that keep off the cells in {@code walked}, and off what holds up who walks there. */
  private record Spared(BlockWork tools, Set<BlockPos> walked) implements BlockWork {
    @Override
    public int breakTicks(int x, int y, int z) {
      return tools.breakTicks(x, y, z);
    }

    @Override
    public boolean falls(int x, int y, int z) {
      return tools.falls(x, y, z);
    }

    @Override
    public int blocks() {
      return tools.blocks();
    }

    @Override
    public int placeTicks() {
      return tools.placeTicks();
    }

    @Override
    public boolean mayBreak(int x, int y, int z) {
      return !walked.contains(new BlockPos(x, y + 1, z)) && tools.mayBreak(x, y, z);
    }

    @Override
    public boolean mayPlace(int x, int y, int z) {
      return !walked.contains(new BlockPos(x, y, z))
          && !walked.contains(new BlockPos(x, y - 1, z))
          && tools.mayPlace(x, y, z);
    }
  }
}
