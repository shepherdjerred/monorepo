package com.shepherdjerred.thestorm.essentials.adapter.paper;

import static com.mojang.brigadier.arguments.StringArgumentType.getString;
import static com.mojang.brigadier.arguments.StringArgumentType.word;
import static io.papermc.paper.command.brigadier.Commands.argument;
import static io.papermc.paper.command.brigadier.Commands.literal;

import com.mojang.brigadier.Command;
import com.mojang.brigadier.context.CommandContext;
import com.mojang.brigadier.suggestion.Suggestions;
import com.mojang.brigadier.suggestion.SuggestionsBuilder;
import com.shepherdjerred.thestorm.core.players.Humans;
import com.shepherdjerred.thestorm.core.players.PlayerVisibility;
import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import io.papermc.paper.command.brigadier.CommandSourceStack;
import io.papermc.paper.command.brigadier.Commands;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.CompletableFuture;
import java.util.function.BiConsumer;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.Server;
import org.bukkit.Statistic;
import org.bukkit.command.CommandSender;
import org.bukkit.entity.Player;
import org.jspecify.annotations.Nullable;

/**
 * Everyday read-only and convenience utility commands available to all players ({@code /ping},
 * {@code /playtime}, {@code /getpos} / {@code /coords}, {@code /compass}, {@code /depth}, {@code
 * /trash}). Inspecting another player requires the corresponding {@code .others} permission.
 */
final class PlayerUtilityCommands {

  private static final int SEA_LEVEL = 63;
  private static final int TRASH_SLOTS = 27;
  private static final Component TRASH_TITLE = Component.text("Trash — items are deleted on close");

  private final Server server;
  private final SealedWorlds sealed;

  PlayerUtilityCommands(Server server, SealedWorlds sealed) {
    this.server = server;
    this.sealed = sealed;
  }

  private record TargetCommand(
      String name,
      String description,
      List<String> aliases,
      String basePermission,
      String othersPermission,
      BiConsumer<CommandSender, Player> action) {}

  void register(Commands commands) {
    registerSelfOrTarget(
        commands,
        new TargetCommand(
            "ping",
            "Check connection latency",
            List.of(),
            EssentialsPermissions.PING,
            EssentialsPermissions.PING_OTHERS,
            this::sendPing));

    registerSelfOrTarget(
        commands,
        new TargetCommand(
            "playtime",
            "Check total playtime",
            List.of(),
            EssentialsPermissions.PLAYTIME,
            EssentialsPermissions.PLAYTIME_OTHERS,
            this::sendPlaytime));

    registerSelfOrTarget(
        commands,
        new TargetCommand(
            "getpos",
            "Show current world and coordinates",
            List.of("coords", "whereami"),
            EssentialsPermissions.GETPOS,
            EssentialsPermissions.GETPOS_OTHERS,
            this::sendPosition));

    commands.register(
        literal("compass")
            .requires(Cmd.permission(EssentialsPermissions.COMPASS))
            .executes(context -> Cmd.asPlayer(context, this::sendCompass))
            .build(),
        "Show your current facing direction");

    commands.register(
        literal("depth")
            .requires(Cmd.permission(EssentialsPermissions.DEPTH))
            .executes(context -> Cmd.asPlayer(context, this::sendDepth))
            .build(),
        "Show your current elevation");

    commands.register(
        literal("trash")
            .requires(Cmd.permission(EssentialsPermissions.TRASH))
            .executes(context -> Cmd.asPlayer(context, this::openTrash))
            .build(),
        "Open a portable item disposal chest",
        List.of("disposal", "bin"));
  }

  private void registerSelfOrTarget(Commands commands, TargetCommand spec) {
    commands.register(
        literal(spec.name())
            .requires(Cmd.permission(spec.basePermission()))
            .executes(context -> runOnSelf(context.getSource().getSender(), spec.action()))
            .then(
                argument("player", word())
                    .requires(Cmd.permission(spec.othersPermission()))
                    .suggests(this::suggestVisibleHumans)
                    .executes(context ->
                        runOnTarget(
                            context.getSource().getSender(),
                            getString(context, "player"),
                            spec.action())))
            .build(),
        spec.description(),
        spec.aliases());
  }

  private int runOnSelf(CommandSender sender, BiConsumer<CommandSender, Player> action) {
    if (!(sender instanceof Player player)) {
      sender.sendMessage(HouseStyle.error("The Storm", Component.text("Specify a player name.")));
      return Command.SINGLE_SUCCESS;
    }
    action.accept(sender, player);
    return Command.SINGLE_SUCCESS;
  }

  private int runOnTarget(
      CommandSender sender, String targetName, BiConsumer<CommandSender, Player> action) {
    var target = findVisiblePlayer(sender, targetName);
    if (target == null) {
      sender.sendMessage(
          HouseStyle.error(
              "The Storm", Component.text("No online player named " + targetName + ".")));
      return Command.SINGLE_SUCCESS;
    }
    action.accept(sender, target);
    return Command.SINGLE_SUCCESS;
  }

  private void sendPing(CommandSender sender, Player target) {
    var ping = target.getPing();
    var body =
        target.equals(sender)
            ? Component.text("Your ping is ", NamedTextColor.GRAY)
                .append(Component.text(ping + " ms", HouseStyle.BRAND))
                .append(Component.text(".", NamedTextColor.GRAY))
            : Component.text(target.getName() + "'s ping is ", NamedTextColor.GRAY)
                .append(Component.text(ping + " ms", HouseStyle.BRAND))
                .append(Component.text(".", NamedTextColor.GRAY));
    sender.sendMessage(HouseStyle.info("Ping", body));
  }

  private void sendPlaytime(CommandSender sender, Player target) {
    long seconds = Math.max(0L, target.getStatistic(Statistic.PLAY_ONE_MINUTE) / 20L);
    var formatted = formatDuration(seconds);
    var body =
        target.equals(sender)
            ? Component.text("Your playtime: ", NamedTextColor.GRAY)
                .append(Component.text(formatted, HouseStyle.BRAND))
            : Component.text(target.getName() + "'s playtime: ", NamedTextColor.GRAY)
                .append(Component.text(formatted, HouseStyle.BRAND));
    sender.sendMessage(HouseStyle.info("Playtime", body));
  }

  private void sendPosition(CommandSender sender, Player target) {
    var location = Positions.current(target);
    var coords = location.getBlockX() + ", " + location.getBlockY() + ", " + location.getBlockZ();
    var world = location.getWorld().getName();
    var facing = target.getFacing().name().toLowerCase(Locale.ROOT);
    var prefix = target.equals(sender) ? "" : target.getName() + " — ";
    var body =
        Component.text(prefix + world + ": ", NamedTextColor.GRAY)
            .append(Component.text(coords, HouseStyle.BRAND))
            .append(Component.text(" (facing " + facing + ")", NamedTextColor.GRAY));
    sender.sendMessage(HouseStyle.info("Location", body));
  }

  private void sendCompass(Player player) {
    var facing = player.getFacing().name().toLowerCase(Locale.ROOT);
    int yaw = Math.round(player.getYaw());
    var body =
        Component.text("Facing ", NamedTextColor.GRAY)
            .append(Component.text(facing, HouseStyle.BRAND))
            .append(Component.text(" (yaw " + yaw + "°)", NamedTextColor.GRAY));
    player.sendMessage(HouseStyle.info("Compass", body));
  }

  private void sendDepth(Player player) {
    int y = Positions.current(player).getBlockY();
    int minHeight = player.getWorld().getMinHeight();
    int offset = y - SEA_LEVEL;
    String seaText =
        offset == 0
            ? "at sea level"
            : offset > 0 ? offset + " above sea level" : Math.abs(offset) + " below sea level";
    var body =
        Component.text("Y=" + y, HouseStyle.BRAND)
            .append(
                Component.text(
                    " (" + seaText + "; world floor Y=" + minHeight + ")", NamedTextColor.GRAY));
    player.sendMessage(HouseStyle.info("Depth", body));
  }

  private void openTrash(Player player) {
    if (sealed.isSealed(player.getWorld())) {
      player.sendMessage(
          HouseStyle.error("Trash", Component.text("Trash is unavailable in this world.")));
      return;
    }
    player.openInventory(server.createInventory(null, TRASH_SLOTS, TRASH_TITLE));
  }

  private @Nullable Player findVisiblePlayer(CommandSender viewer, String name) {
    for (var online : server.getOnlinePlayers()) {
      if (Humans.isHuman(online)
          && PlayerVisibility.visibleTo(viewer, online)
          && online.getName().equalsIgnoreCase(name)) {
        return online;
      }
    }
    return null;
  }

  private CompletableFuture<Suggestions> suggestVisibleHumans(
      CommandContext<CommandSourceStack> context, SuggestionsBuilder builder) {
    var viewer = context.getSource().getSender();
    var prefix = builder.getRemainingLowerCase();
    server.getOnlinePlayers().stream()
        .filter(player -> Humans.isHuman(player) && PlayerVisibility.visibleTo(viewer, player))
        .map(Player::getName)
        .filter(name -> name.toLowerCase(Locale.ROOT).startsWith(prefix))
        .sorted(String.CASE_INSENSITIVE_ORDER)
        .forEach(builder::suggest);
    return builder.buildFuture();
  }

  static String formatDuration(long totalSeconds) {
    long clamped = Math.max(0L, totalSeconds);
    long hours = clamped / 3600L;
    long minutes = (clamped % 3600L) / 60L;
    long seconds = clamped % 60L;
    if (hours > 0) {
      return hours + "h " + minutes + "m";
    }
    if (minutes > 0) {
      return minutes + "m " + seconds + "s";
    }
    return seconds + "s";
  }
}
