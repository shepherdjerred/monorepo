package com.shepherdjerred.thestorm.settings.adapter.paper;

import static java.util.Objects.requireNonNull;

import io.papermc.paper.command.brigadier.CommandSourceStack;
import net.kyori.adventure.text.ComponentLike;
import org.bukkit.Location;
import org.bukkit.command.CommandSender;
import org.bukkit.entity.Entity;
import org.bukkit.entity.Player;

/** The minimum command source Brigadier needs in unit tests: who ran the command. */
record TestCommandSource(CommandSender sender) implements CommandSourceStack {

  @Override
  public Location getLocation() {
    if (sender instanceof Player player) {
      return requireNonNull(player.getLocation());
    }
    throw new UnsupportedOperationException("the console has no location");
  }

  @Override
  public CommandSender getSender() {
    return sender;
  }

  @Override
  public Entity getExecutor() {
    if (sender instanceof Player player) {
      return player;
    }
    throw new UnsupportedOperationException("the console is not an entity");
  }

  @Override
  public Player getPlayerOrThrow() {
    return (Player) sender;
  }

  @Override
  public Entity getEntityOrThrow() {
    return getExecutor();
  }

  @Override
  public CommandSourceStack withLocation(Location location) {
    throw new UnsupportedOperationException();
  }

  @Override
  public CommandSourceStack withExecutor(Entity executor) {
    throw new UnsupportedOperationException();
  }

  @Override
  public void sendReply(ComponentLike message) {}

  @Override
  public void sendSuccess(ComponentLike message, boolean broadcast) {}

  @Override
  public void sendFailure(ComponentLike message) {}
}
