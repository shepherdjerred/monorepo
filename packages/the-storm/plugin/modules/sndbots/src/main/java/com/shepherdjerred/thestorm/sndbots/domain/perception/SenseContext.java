package com.shepherdjerred.thestorm.sndbots.domain.perception;

import com.shepherdjerred.thestorm.sndbots.domain.difficulty.Levers;
import com.shepherdjerred.thestorm.sndbots.domain.map.NavGraph;
import com.shepherdjerred.thestorm.sndbots.domain.map.Regions;
import com.shepherdjerred.thestorm.sndbots.domain.map.VoxelGrid;

/**
 * What perception needs that does not change during a match.
 *
 * @param grid the map's sight layer
 * @param graph the nav graph, to place combatants in regions
 * @param regions the region visibility table used to skip hopeless ray casts
 * @param levers the bot's levers; awareness radius matters here
 */
public record SenseContext(
    VoxelGrid grid,
    NavGraph graph,
    Regions regions,
    Levers levers,
    java.util.List<SightCloud> clouds) {
  public SenseContext {
    clouds = java.util.List.copyOf(clouds);
  }

  public SenseContext(VoxelGrid grid, NavGraph graph, Regions regions, Levers levers) {
    this(grid, graph, regions, levers, java.util.List.of());
  }
}
