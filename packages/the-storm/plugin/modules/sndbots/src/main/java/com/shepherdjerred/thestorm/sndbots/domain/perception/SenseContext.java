package com.shepherdjerred.thestorm.sndbots.domain.perception;

import com.shepherdjerred.thestorm.sndbots.domain.difficulty.Levers;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockView;
import com.shepherdjerred.thestorm.sndbots.domain.map.CellGrid;
import com.shepherdjerred.thestorm.sndbots.domain.map.NavGraph;
import com.shepherdjerred.thestorm.sndbots.domain.map.Regions;
import com.shepherdjerred.thestorm.sndbots.domain.map.VoxelGrid;
import com.shepherdjerred.thestorm.sndbots.domain.world.CombatantId;
import java.util.Set;

/**
 * What perception needs that does not change during a match.
 *
 * @param grid what blocks sight: the map as it was baked, or the ground as it is now
 * @param graph the nav graph, to place combatants in regions
 * @param regions the region visibility table used to skip hopeless ray casts
 * @param levers the bot's levers; awareness radius matters here
 * @param clouds the smoke that blocks sight
 * @param revealed the enemies the bot's wallhacks reveal within its awareness radius, none for a
 *     fair bot
 */
public record SenseContext(
    CellGrid grid,
    NavGraph graph,
    Regions regions,
    Levers levers,
    java.util.List<SightCloud> clouds,
    Set<CombatantId> revealed) {
  public SenseContext {
    clouds = java.util.List.copyOf(clouds);
    revealed = Set.copyOf(revealed);
  }

  /** The same, but seeing over the ground as it is {@code now}. */
  SenseContext over(BlockView now) {
    return new SenseContext(now, graph, regions, levers, clouds, revealed);
  }

  /** Whether what was worked out from the baked map still says who can see whom. */
  boolean asBaked() {
    return grid instanceof VoxelGrid;
  }

  public SenseContext(CellGrid grid, NavGraph graph, Regions regions, Levers levers) {
    this(grid, graph, regions, levers, java.util.List.of(), Set.of());
  }
}
