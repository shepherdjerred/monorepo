package com.shepherdjerred.thestorm.skygear.adapter.paper;

import com.mojang.brigadier.Command;
import com.mojang.brigadier.arguments.IntegerArgumentType;
import com.mojang.brigadier.arguments.StringArgumentType;
import com.mojang.brigadier.context.CommandContext;
import com.mojang.brigadier.exceptions.CommandSyntaxException;
import com.mojang.brigadier.tree.LiteralCommandNode;
import com.shepherdjerred.thestorm.core.players.PlayerHandles;
import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.skygear.domain.GearKind;
import com.shepherdjerred.thestorm.skygear.domain.SkygearCopy;
import io.papermc.paper.command.brigadier.CommandSourceStack;
import io.papermc.paper.command.brigadier.Commands;
import io.papermc.paper.command.brigadier.argument.ArgumentTypes;
import java.util.Arrays;
import net.kyori.adventure.text.Component;
import org.bukkit.entity.Player;

/** {@code /skygear}, for operators: give any item, or open the trades without the Skywright. */
final class SkygearCommand {

  private static final int MOST = 256;

  private final GearItems items;
  private final TradeDesk desk;

  SkygearCommand(GearItems items, TradeDesk desk) {
    this.items = items;
    this.desk = desk;
  }

  LiteralCommandNode<CommandSourceStack> node() {
    var item =
        Commands.argument("item", StringArgumentType.word())
            .suggests((_, builder) -> {
              Arrays.stream(GearKind.values())
                  .map(GearKind::id)
                  .filter(id -> id.startsWith(builder.getRemainingLowerCase()))
                  .forEach(builder::suggest);
              return builder.buildFuture();
            })
            .executes(context -> give(context, 1))
            .then(
                Commands.argument("amount", IntegerArgumentType.integer(1, MOST))
                    .executes(context ->
                        give(context, IntegerArgumentType.getInteger(context, "amount"))));
    return Commands.literal("skygear")
        .requires(source -> source.getSender().hasPermission(BuildUse.ADMIN))
        .then(
            Commands.literal("give")
                .then(Commands.argument("player", ArgumentTypes.player()).then(item)))
        .then(Commands.literal("trade").executes(this::trade))
        .build();
  }

  private int give(CommandContext<CommandSourceStack> context, int amount)
      throws CommandSyntaxException {
    var sender = context.getSource().getSender();
    var target = PlayerHandles.resolve(context, "player").getFirst();
    var id = StringArgumentType.getString(context, "item");
    var kind = GearKind.byId(id);
    if (kind.isEmpty()) {
      sender.sendMessage(
          HouseStyle.error(
              SkygearCopy.label(), Component.text(SkygearCopy.commandUnknownItem(id))));
      return 0;
    }
    give(target, kind.orElseThrow(), amount);
    sender.sendMessage(
        HouseStyle.success(
            SkygearCopy.label(),
            Component.text(
                SkygearCopy.commandGave(
                    target.getName(), amount, items.plainName(kind.orElseThrow())))));
    return Command.SINGLE_SUCCESS;
  }

  /** What does not fit is dropped at the player's feet. */
  private void give(Player target, GearKind kind, int amount) {
    var most = kind.isDeployed() ? 1 : items.stack(kind);
    for (var left = amount; left > 0; left -= most) {
      var stack = items.create(kind, Math.min(left, most));
      for (var spilled : target.getInventory().addItem(stack).values()) {
        target.getWorld().dropItemNaturally(GearRuntime.at(target), spilled);
      }
    }
  }

  private int trade(CommandContext<CommandSourceStack> context) {
    if (!(context.getSource().getExecutor() instanceof Player player)) {
      context
          .getSource()
          .getSender()
          .sendMessage(
              HouseStyle.error(
                  SkygearCopy.label(), Component.text(SkygearCopy.commandPlayersOnly())));
      return 0;
    }
    desk.open(player);
    return Command.SINGLE_SUCCESS;
  }
}
