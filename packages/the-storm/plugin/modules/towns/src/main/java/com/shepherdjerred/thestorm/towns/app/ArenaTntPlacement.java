package com.shepherdjerred.thestorm.towns.app;

import java.util.Optional;
import org.bukkit.event.block.BlockPlaceEvent;

/** Identifies TNT placements that the arena will cancel and turn into primed TNT. */
@FunctionalInterface
public interface ArenaTntPlacement {
  Optional<String> arena(BlockPlaceEvent event);
}
