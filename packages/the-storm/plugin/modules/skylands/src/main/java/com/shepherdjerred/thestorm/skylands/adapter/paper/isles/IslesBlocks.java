package com.shepherdjerred.thestorm.skylands.adapter.paper.isles;

import com.shepherdjerred.thestorm.skylands.domain.isles.Block;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ConcurrentMap;
import org.bukkit.Server;
import org.bukkit.block.data.BlockData;

/** The server's data for every block state the world is made of. */
final class IslesBlocks {
  private final ConcurrentMap<Block, BlockData> known = new ConcurrentHashMap<>();
  private final Server server;

  /** Asks the server about every state of the plan now, so that an unknown one stops startup. */
  IslesBlocks(Server server) {
    this.server = server;
    Block.known().forEach(this::get);
  }

  BlockData get(Block block) {
    return known.computeIfAbsent(block, b -> server.createBlockData("minecraft:" + b.state()));
  }
}
