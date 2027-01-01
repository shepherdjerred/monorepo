package com.shepherdjerred.thestorm.e2e;

import io.papermc.paper.command.brigadier.BasicCommand;
import io.papermc.paper.command.brigadier.CommandSourceStack;
import io.papermc.paper.plugin.lifecycle.event.types.LifecycleEvents;
import org.bukkit.command.ConsoleCommandSender;
import org.bukkit.command.RemoteConsoleCommandSender;
import org.bukkit.plugin.java.JavaPlugin;

/** Mines through Paper's player action, including cancellable block-break events and tool drops. */
record QuestMiningFixtures(JavaPlugin plugin) implements BasicCommand {

  void register() {
    plugin
        .getLifecycleManager()
        .registerEventHandler(
            LifecycleEvents.COMMANDS,
            event -> event.registrar().register("storm-fixture-quest-mine", this));
  }

  @Override
  public void execute(CommandSourceStack source, String[] args) {
    var sender = source.getSender();
    if (!(sender instanceof ConsoleCommandSender)
        && !(sender instanceof RemoteConsoleCommandSender)) {
      throw new IllegalArgumentException("Quest mining fixtures require the disposable console");
    }
    if (args.length != 4) {
      throw new IllegalArgumentException("Use storm-fixture-quest-mine <player> <x> <y> <z>");
    }
    var player = plugin.getServer().getPlayerExact(args[0]);
    if (player == null) {
      throw new IllegalArgumentException("Quest fixture player is offline");
    }
    var block =
        player
            .getWorld()
            .getBlockAt(
                Integer.parseInt(args[1]), Integer.parseInt(args[2]), Integer.parseInt(args[3]));
    if (block.getType().isAir() || !player.breakBlock(block)) {
      throw new IllegalStateException("Paper rejected the quest player's block break");
    }
    sender.sendPlainMessage("Quest fixture block mined.");
  }
}
