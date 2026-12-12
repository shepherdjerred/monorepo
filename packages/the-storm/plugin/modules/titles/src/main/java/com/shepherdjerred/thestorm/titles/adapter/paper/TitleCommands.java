package com.shepherdjerred.thestorm.titles.adapter.paper;

import static com.mojang.brigadier.arguments.StringArgumentType.getString;
import static com.mojang.brigadier.arguments.StringArgumentType.word;

import com.mojang.brigadier.Command;
import com.mojang.brigadier.suggestion.Suggestions;
import com.mojang.brigadier.suggestion.SuggestionsBuilder;
import com.shepherdjerred.thestorm.core.commands.CommandRegistrar;
import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.titles.domain.TitleCatalog;
import com.shepherdjerred.thestorm.titles.domain.TitleProgressSnapshot;
import io.papermc.paper.command.brigadier.Commands;
import java.util.Locale;
import java.util.concurrent.CompletableFuture;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickEvent;
import net.kyori.adventure.text.event.HoverEvent;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.command.CommandSender;
import org.bukkit.entity.Player;

/** {@code /title} (alias {@code /titles}) Brigadier command tree. */
final class TitleCommands {

  private final TitleRuntime runtime;
  private final TitleMenu menu;

  TitleCommands(TitleRuntime runtime, TitleMenu menu) {
    this.runtime = runtime;
    this.menu = menu;
  }

  void register(CommandRegistrar commands) {
    commands.register(
        Commands.literal("title")
            .executes(ctx -> openMenu(ctx.getSource().getSender()))
            .then(Commands.literal("list").executes(ctx -> list(ctx.getSource().getSender())))
            .then(Commands.literal("clear").executes(ctx -> clear(ctx.getSource().getSender())))
            .then(
                Commands.literal("set")
                    .then(
                        Commands.argument("id", word())
                            .suggests((ctx, builder) ->
                                suggestTitleIds(ctx.getSource().getSender(), builder))
                            .executes(
                                ctx -> set(ctx.getSource().getSender(), getString(ctx, "id")))))
            .build());
  }

  int openMenu(CommandSender sender) {
    if (!(sender instanceof Player player)) {
      sender.sendMessage(
          HouseStyle.error("Titles", Component.text("Only players can open the Titles menu.")));
      return Command.SINGLE_SUCCESS;
    }
    menu.open(player, 0);
    return Command.SINGLE_SUCCESS;
  }

  int list(CommandSender sender) {
    if (!(sender instanceof Player player)) {
      sender.sendMessage(
          HouseStyle.error("Titles", Component.text("Only players have unlocked titles.")));
      return Command.SINGLE_SUCCESS;
    }
    var _ =
        runtime
            .snapshot(player)
            .whenCompleteAsync(
                (snap, failure) -> {
                  if (!player.isOnline()) {
                    return;
                  }
                  var resolved =
                      failure == null && snap != null ? snap : TitleProgressSnapshot.empty();
                  sendList(player, resolved);
                },
                runtime.context().scheduler().mainThread());
    return Command.SINGLE_SUCCESS;
  }

  int set(CommandSender sender, String titleId) {
    if (!(sender instanceof Player player)) {
      sender.sendMessage(
          HouseStyle.error("Titles", Component.text("Only players can equip titles.")));
      return Command.SINGLE_SUCCESS;
    }
    runtime.equip(player, titleId);
    return Command.SINGLE_SUCCESS;
  }

  int clear(CommandSender sender) {
    if (!(sender instanceof Player player)) {
      sender.sendMessage(
          HouseStyle.error("Titles", Component.text("Only players can clear titles.")));
      return Command.SINGLE_SUCCESS;
    }
    runtime.clear(player);
    return Command.SINGLE_SUCCESS;
  }

  private void sendList(Player player, TitleProgressSnapshot snapshot) {
    var unlocked = runtime.heldIds(player.getUniqueId(), snapshot);
    String active = runtime.equippedId(player.getUniqueId());
    var text = runtime.text();
    player.sendMessage(
        HouseStyle.info("Titles", Component.text("Unlocked titles (" + unlocked.size() + "):")));
    for (var def :
        unlocked.stream()
            .sorted()
            .map(id -> runtime.definition(player.getUniqueId(), id))
            .flatMap(java.util.Optional::stream)
            .toList()) {
      boolean isEquipped = def.id().equals(active);
      var line =
          Component.text(" - ", NamedTextColor.DARK_GRAY)
              .append(text.styled(def))
              .append(Component.text(" (" + def.id() + ") ", NamedTextColor.GRAY));
      var unlock = runtime.unlockOf(player.getUniqueId(), def.id());
      if (unlock.isPresent()) {
        line = line.append(text.earned(unlock.orElseThrow())).append(Component.text(" "));
      }
      if (isEquipped) {
        line = line.append(Component.text("[Equipped]", NamedTextColor.GREEN));
      } else {
        line =
            line.append(
                Component.text("[Equip]", NamedTextColor.GOLD)
                    .clickEvent(ClickEvent.runCommand("/title set " + def.id()))
                    .hoverEvent(
                        HoverEvent.showText(
                            Component.text("Click to equip " + def.displayName()))));
      }
      player.sendMessage(line);
    }
  }

  private CompletableFuture<Suggestions> suggestTitleIds(
      CommandSender sender, SuggestionsBuilder builder) {
    String remaining = builder.getRemaining().toLowerCase(Locale.ROOT);
    for (var def : TitleCatalog.all()) {
      if (def.id().startsWith(remaining)) {
        builder.suggest(def.id());
      }
    }
    if (sender instanceof Player player) {
      for (var id : runtime.recordedIds(player.getUniqueId())) {
        if (id.startsWith("seasonal_") && id.startsWith(remaining)) builder.suggest(id);
      }
    }
    return builder.buildFuture();
  }
}
