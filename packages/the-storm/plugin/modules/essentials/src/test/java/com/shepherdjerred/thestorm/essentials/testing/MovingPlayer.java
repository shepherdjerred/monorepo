package com.shepherdjerred.thestorm.essentials.testing;

import io.papermc.paper.entity.TeleportFlag;
import java.util.concurrent.CompletableFuture;
import org.bukkit.Location;
import org.bukkit.event.player.PlayerTeleportEvent;
import org.mockbukkit.mockbukkit.ServerMock;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

/**
 * A player whose asynchronous teleports arrive. MockBukkit's own {@code teleportAsync} always
 * throws, so with a plain {@link PlayerMock} every paid trip is charged and then refunded.
 */
public final class MovingPlayer extends PlayerMock {

  public MovingPlayer(ServerMock server, String name) {
    super(server, name);
  }

  @Override
  public CompletableFuture<Boolean> teleportAsync(
      Location location, PlayerTeleportEvent.TeleportCause cause, TeleportFlag... flags) {
    return CompletableFuture.completedFuture(teleport(location, cause));
  }

  /** MockBukkit answers null here whatever was set. */
  @Override
  public @org.jspecify.annotations.Nullable Location getRespawnLocation(
      boolean loadLocationAndValidate) {
    return getRespawnLocation();
  }
}
