package com.shepherdjerred.thestorm.towns.adapter.paper;

import com.mojang.brigadier.tree.LiteralCommandNode;
import com.shepherdjerred.thestorm.core.commands.CommandRegistrar;
import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.towns.domain.area.AreaMessageMode;
import io.papermc.paper.command.brigadier.CommandSourceStack;
import io.papermc.paper.command.brigadier.Commands;
import net.kyori.adventure.text.Component;
import org.bukkit.entity.Player;

/**
 * {@code /areamessages [chat|title|actionbar|off]}: where a player sees the messages for entering
 * and leaving Spawn, towns and claims. Without a mode it shows the current one.
 */
final class AreaMessageCommands {

  static final String NAME = "areamessages";

  private final AreaMessageModes modes;

  AreaMessageCommands(AreaMessageModes modes) {
    this.modes = modes;
  }

  void register(CommandRegistrar commands) {
    commands.register(root());
  }

  LiteralCommandNode<CommandSourceStack> root() {
    var root =
        Commands.literal(NAME).executes(context -> TownCommands.asPlayer(context, this::status));
    for (var mode : AreaMessageMode.values()) {
      root.then(
          Commands.literal(mode.id())
              .executes(context -> TownCommands.asPlayer(context, player -> set(player, mode))));
    }
    return root.build();
  }

  void status(Player player) {
    player.sendMessage(
        HouseStyle.info(
            AreaNotices.LABEL,
            Component.text(
                "Area messages: "
                    + modes.read(player).id()
                    + ". Change with /"
                    + NAME
                    + " <chat|title|actionbar|off>.")));
  }

  void set(Player player, AreaMessageMode mode) {
    modes.write(player, mode);
    player.sendMessage(HouseStyle.success(AreaNotices.LABEL, Component.text(confirmation(mode))));
  }

  static String confirmation(AreaMessageMode mode) {
    return switch (mode) {
      case CHAT -> "Entering and leaving areas will show in chat.";
      case TITLE -> "Entering and leaving areas will show as a title.";
      case ACTIONBAR -> "Entering and leaving areas will show above your hotbar.";
      case OFF -> "Area messages are off. Turn them back on with /" + NAME + " chat.";
    };
  }
}
