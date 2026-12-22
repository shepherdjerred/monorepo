package com.shepherdjerred.thestorm.titles.adapter.paper;

import static com.mojang.brigadier.arguments.StringArgumentType.getString;
import static com.mojang.brigadier.arguments.StringArgumentType.greedyString;
import static com.mojang.brigadier.arguments.StringArgumentType.word;

import com.mojang.brigadier.Command;
import com.mojang.brigadier.builder.LiteralArgumentBuilder;
import com.mojang.brigadier.suggestion.Suggestions;
import com.mojang.brigadier.suggestion.SuggestionsBuilder;
import com.shepherdjerred.thestorm.core.commands.CommandRegistrar;
import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.titles.domain.CustomTitleText;
import com.shepherdjerred.thestorm.titles.domain.TitleCatalog;
import com.shepherdjerred.thestorm.titles.domain.TitleProgressSnapshot;
import com.shepherdjerred.thestorm.titles.domain.TitlesCopy;
import io.papermc.paper.command.brigadier.CommandSourceStack;
import io.papermc.paper.command.brigadier.Commands;
import java.util.Locale;
import java.util.concurrent.CompletableFuture;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickEvent;
import net.kyori.adventure.text.event.HoverEvent;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.command.CommandSender;
import org.bukkit.entity.Player;

/**
 * {@code /title} (alias {@code /titles}) Brigadier command tree, including {@code /title og <text>}
 * and {@code /title og reset [player]} for the legacy OG title.
 */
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
            .then(og())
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

  private LiteralArgumentBuilder<CommandSourceStack> og() {
    return Commands.literal(TitleCatalog.OG_ID)
        .executes(ctx -> ogUsage(ctx.getSource().getSender()))
        .then(
            Commands.literal("reset")
                .executes(ctx -> resetOg(ctx.getSource().getSender()))
                .then(
                    Commands.argument("player", word())
                        .requires(
                            source -> source.getSender().hasPermission(TitlePermissions.ADMIN))
                        .suggests((_, builder) -> suggestOnline(builder))
                        .executes(ctx ->
                            resetOgFor(ctx.getSource().getSender(), getString(ctx, "player")))))
        .then(
            Commands.argument("text", greedyString())
                .executes(ctx -> customizeOg(ctx.getSource().getSender(), getString(ctx, "text"))));
  }

  int ogUsage(CommandSender sender) {
    sender.sendMessage(
        HouseStyle.info(
            TitlesCopy.label(),
            Component.text(TitlesCopy.commandOgUsage(CustomTitleText.MAX_LENGTH))));
    return Command.SINGLE_SUCCESS;
  }

  int customizeOg(CommandSender sender, String text) {
    if (!(sender instanceof Player player)) {
      sender.sendMessage(
          HouseStyle.error(
              TitlesCopy.label(), Component.text(TitlesCopy.commandOnlyPlayersReword())));
      return Command.SINGLE_SUCCESS;
    }
    runtime.customize(player, text);
    return Command.SINGLE_SUCCESS;
  }

  int resetOg(CommandSender sender) {
    if (!(sender instanceof Player player)) {
      sender.sendMessage(
          HouseStyle.error(
              TitlesCopy.label(), Component.text(TitlesCopy.commandResetPlayerUsage())));
      return Command.SINGLE_SUCCESS;
    }
    runtime.resetCustom(player);
    return Command.SINGLE_SUCCESS;
  }

  int resetOgFor(CommandSender sender, String name) {
    if (!sender.hasPermission(TitlePermissions.ADMIN)) {
      sender.sendMessage(
          HouseStyle.error(
              TitlesCopy.label(), Component.text(TitlesCopy.commandResetPermission())));
      return Command.SINGLE_SUCCESS;
    }
    runtime.resetCustomFor(sender, name);
    return Command.SINGLE_SUCCESS;
  }

  int openMenu(CommandSender sender) {
    if (!(sender instanceof Player player)) {
      sender.sendMessage(
          HouseStyle.error(
              TitlesCopy.label(), Component.text(TitlesCopy.commandOnlyPlayersMenu())));
      return Command.SINGLE_SUCCESS;
    }
    menu.open(player, 0);
    return Command.SINGLE_SUCCESS;
  }

  int list(CommandSender sender) {
    if (!(sender instanceof Player player)) {
      sender.sendMessage(
          HouseStyle.error(
              TitlesCopy.label(), Component.text(TitlesCopy.commandOnlyPlayersList())));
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
          HouseStyle.error(
              TitlesCopy.label(), Component.text(TitlesCopy.commandOnlyPlayersEquip())));
      return Command.SINGLE_SUCCESS;
    }
    runtime.equip(player, titleId);
    return Command.SINGLE_SUCCESS;
  }

  int clear(CommandSender sender) {
    if (!(sender instanceof Player player)) {
      sender.sendMessage(
          HouseStyle.error(
              TitlesCopy.label(), Component.text(TitlesCopy.commandOnlyPlayersClear())));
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
        HouseStyle.info(
            TitlesCopy.label(), Component.text(TitlesCopy.commandUnlockedCount(unlocked.size()))));
    for (var def :
        unlocked.stream()
            .sorted()
            .map(id -> runtime.definition(player.getUniqueId(), id))
            .flatMap(java.util.Optional::stream)
            .toList()) {
      boolean isEquipped = def.id().equals(active);
      var line =
          Component.text(TitlesCopy.commandListBullet(), NamedTextColor.DARK_GRAY)
              .append(runtime.styled(player.getUniqueId(), def))
              .append(Component.text(TitlesCopy.commandListId(def.id()), NamedTextColor.GRAY));
      var unlock = runtime.unlockOf(player.getUniqueId(), def.id());
      if (unlock.isPresent()) {
        line =
            line.append(text.earned(unlock.orElseThrow()))
                .append(Component.text(TitlesCopy.commandListSpace()));
      }
      if (isEquipped) {
        line =
            line.append(Component.text(TitlesCopy.commandEquippedButton(), NamedTextColor.GREEN));
      } else {
        line =
            line.append(
                Component.text(TitlesCopy.commandEquipButton(), NamedTextColor.GOLD)
                    .clickEvent(ClickEvent.runCommand("/title set " + def.id()))
                    .hoverEvent(
                        HoverEvent.showText(
                            Component.text(TitlesCopy.commandEquipHover(def.displayName())))));
      }
      player.sendMessage(line);
    }
  }

  private CompletableFuture<Suggestions> suggestOnline(SuggestionsBuilder builder) {
    String remaining = builder.getRemainingLowerCase();
    for (var online : runtime.context().plugin().getServer().getOnlinePlayers()) {
      if (online.getName().toLowerCase(Locale.ROOT).startsWith(remaining)) {
        builder.suggest(online.getName());
      }
    }
    return builder.buildFuture();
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
