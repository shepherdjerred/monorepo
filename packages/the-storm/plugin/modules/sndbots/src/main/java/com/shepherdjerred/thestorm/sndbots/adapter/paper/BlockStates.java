package com.shepherdjerred.thestorm.sndbots.adapter.paper;

import com.shepherdjerred.thestorm.sndbots.domain.map.Block;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockState;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockTable;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.ConcurrentHashMap;
import org.bukkit.block.data.BlockData;

/** What the {@link BlockTable} makes of block states, each looked up once. Any thread may ask. */
final class BlockStates {

  private final Map<BlockData, Optional<Block>> known = new ConcurrentHashMap<>();

  /** What {@code data} is to a bot; empty when the table does not know it. */
  Optional<Block> find(BlockData data) {
    return known.computeIfAbsent(data, state -> look(state.getAsString()));
  }

  private static Optional<Block> look(String state) {
    return BlockTable.find(state)
        .map(found ->
            new Block(
                found.shape(),
                new Block.Traits(
                    found.blocksSight(),
                    BlockTable.slowsMovement(state),
                    BlockState.parse(state).waterlogged()),
                BlockTable.halfStepQuarters(state)));
  }
}
