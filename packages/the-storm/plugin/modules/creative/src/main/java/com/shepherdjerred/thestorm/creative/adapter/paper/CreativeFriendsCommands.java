package com.shepherdjerred.thestorm.creative.adapter.paper;

import static com.mojang.brigadier.arguments.StringArgumentType.getString;

import com.mojang.brigadier.Command;
import com.mojang.brigadier.context.CommandContext;
import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.creative.domain.CreativeCopy;
import com.shepherdjerred.thestorm.creative.domain.StoredClaim;
import io.papermc.paper.command.brigadier.CommandSourceStack;
import java.util.Optional;
import java.util.function.Function;
import java.util.function.Predicate;
import net.kyori.adventure.text.Component;
import org.bukkit.entity.Player;

/**
 * {@code /creative friends on|off}: the owner decides whether their friends may build on the plot.
 * Only the owner may change it. A friend is never stored as a role, so this is the whole setting.
 */
final class CreativeFriendsCommands {

  private static final String LABEL = CreativeCopy.label();

  private final Predicate<Player> ready;
  private final Function<Player, Optional<StoredClaim>> owned;
  private final CreativeSurfaceCommands.Save save;

  CreativeFriendsCommands(
      Predicate<Player> ready,
      Function<Player, Optional<StoredClaim>> owned,
      CreativeSurfaceCommands.Save save) {
    this.ready = ready;
    this.owned = owned;
    this.save = save;
  }

  int friends(CommandContext<CommandSourceStack> context) {
    var player = (Player) context.getSource().getSender();
    if (!ready.test(player)) {
      return Command.SINGLE_SUCCESS;
    }
    var value = getString(context, "value");
    if (!value.equals("on") && !value.equals("off")) {
      error(player, CreativeCopy.flagUseOnOff());
      return Command.SINGLE_SUCCESS;
    }
    var on = value.equals("on");
    var row = owned.apply(player);
    if (row.isEmpty()) {
      error(player, CreativeCopy.errorNotOwner());
      return Command.SINGLE_SUCCESS;
    }
    var current = row.orElseThrow();
    var plot = current.id().text();
    if (current.friendsTrusted() == on) {
      error(
          player,
          on ? CreativeCopy.friendsAlreadyCan(plot) : CreativeCopy.friendsAlreadyCannot(plot));
      return Command.SINGLE_SUCCESS;
    }
    save.persist(
        player,
        current.withFriendsTrusted(on),
        on ? CreativeCopy.friendsEnabled(plot) : CreativeCopy.friendsDisabled(plot));
    return Command.SINGLE_SUCCESS;
  }

  private static void error(Player player, String text) {
    player.sendMessage(HouseStyle.error(LABEL, Component.text(text)));
  }
}
