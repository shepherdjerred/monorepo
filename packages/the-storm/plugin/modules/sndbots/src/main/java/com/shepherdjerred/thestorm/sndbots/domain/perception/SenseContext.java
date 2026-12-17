package com.shepherdjerred.thestorm.sndbots.domain.perception;

import com.shepherdjerred.thestorm.sndbots.domain.difficulty.Levers;
import com.shepherdjerred.thestorm.sndbots.domain.map.NavGraph;
import com.shepherdjerred.thestorm.sndbots.domain.map.Regions;
import com.shepherdjerred.thestorm.sndbots.domain.map.VoxelGrid;
import com.shepherdjerred.thestorm.sndbots.domain.world.CombatantId;
import java.util.Set;

/**
 * What perception needs that does not change during a match.
 *
 * @param grid the map's sight layer
 * @param graph the nav graph, to place combatants in regions
 * @param regions the region visibility table used to skip hopeless ray casts
 * @param levers the bot's levers; awareness radius matters here
 * @param clouds the smoke that blocks sight
 * @param revealed the enemies the bot's wallhacks reveal within its awareness radius, none for a
 *     fair bot
 */
public record SenseContext(
    VoxelGrid grid,
    NavGraph graph,
    Regions regions,
    Levers levers,
    java.util.List<SightCloud> clouds,
    Set<CombatantId> revealed) {
  public SenseContext {
    clouds = java.util.List.copyOf(clouds);
    revealed = Set.copyOf(revealed);
  }

  public SenseContext(VoxelGrid grid, NavGraph graph, Regions regions, Levers levers) {
    this(grid, graph, regions, levers, java.util.List.of(), Set.of());
  }
}
