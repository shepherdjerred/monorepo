package com.shepherdjerred.thestorm.quests.app;

import com.shepherdjerred.thestorm.quests.domain.engine.PlacedBlocks.Block;
import com.shepherdjerred.thestorm.quests.domain.engine.PlacedBlocks.Move;
import com.shepherdjerred.thestorm.quests.domain.engine.PlacedBlocks.Position;
import java.util.List;
import java.util.concurrent.CompletableFuture;

/** Gameplay-thread updates to the recent player placement index, with asynchronous persistence. */
public interface PlacedBlockStore {

  void place(List<Block> blocks, long expiresAt);

  CompletableFuture<Boolean> broken(Block block, long now);

  void remove(List<Position> positions);

  void move(List<Move> moves, List<Position> destroyed, long now);

  void expire(long now);
}
