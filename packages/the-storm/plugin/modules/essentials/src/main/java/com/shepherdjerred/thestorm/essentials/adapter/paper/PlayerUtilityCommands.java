package com.shepherdjerred.thestorm.essentials.adapter.paper;

import static com.mojang.brigadier.arguments.StringArgumentType.getString;
import static com.mojang.brigadier.arguments.StringArgumentType.word;
import static io.papermc.paper.command.brigadier.Commands.argument;
import static io.papermc.paper.command.brigadier.Commands.literal;

import com.mojang.brigadier.Command;
import com.mojang.brigadier.context.CommandContext;
import com.mojang.brigadier.suggestion.Suggestions;
import com.mojang.brigadier.suggestion.SuggestionsBuilder;
import com.shepherdjerred.thestorm.core.commands.CommandRegistrar;
import com.shepherdjerred.thestorm.core.module.Services;
import com.shepherdjerred.thestorm.core.players.Humans;
import com.shepherdjerred.thestorm.core.players.Nicknames;
import com.shepherdjerred.thestorm.core.players.PlayerHandles;
import com.shepherdjerred.thestorm.core.players.PlayerVisibility;
import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import com.shepherdjerred.thestorm.essentials.app.ConnectionLatency;
import com.shepherdjerred.thestorm.essentials.domain.EssentialsCopy;
import io.papermc.paper.command.brigadier.CommandSourceStack;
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
  private static final Component TRASH_TITLE = Component.text(EssentialsCopy.utilityTrashTitle());

  private final Server server;
  private final SealedWorlds sealed;
  private final Services services;

  PlayerUtilityCommands(Server server, SealedWorlds sealed, Services services) {
    this.server = server;
    this.sealed = sealed;
    this.services = services;
  }

  private record TargetCommand(
      String name,
      String description,
      List<String> aliases,
      String basePermission,
      String othersPermission,
      BiConsumer<CommandSender, Player> action) {}

  void register(CommandRegistrar commands) {
    registerSelfOrTarget(
        commands,
        new TargetCommand(
            "ping",
            EssentialsCopy.utilityPingDescription(),
            List.of(),
            EssentialsPermissions.PING,
            EssentialsPermissions.PING_OTHERS,
            this::sendPing));

    registerSelfOrTarget(
        commands,
        new TargetCommand(
            "playtime",
            EssentialsCopy.utilityPlaytimeDescription(),
            List.of(),
            EssentialsPermissions.PLAYTIME,
            EssentialsPermissions.PLAYTIME_OTHERS,
            this::sendPlaytime));

    registerSelfOrTarget(
        commands,
        new TargetCommand(
            "getpos",
            EssentialsCopy.utilityGetposDescription(),
            List.of("coords", "whereami"),
            EssentialsPermissions.GETPOS,
            EssentialsPermissions.GETPOS_OTHERS,
            this::sendPosition));

    commands.register(
        literal("compass")
            .requires(Cmd.permission(EssentialsPermissions.COMPASS))
            .executes(context -> Cmd.asPlayer(context, this::sendCompass))
            .build());

    commands.register(
        literal("depth")
            .requires(Cmd.permission(EssentialsPermissions.DEPTH))
            .executes(context -> Cmd.asPlayer(context, this::sendDepth))
            .build());

    commands.register(
        literal("trash")
            .requires(Cmd.permission(EssentialsPermissions.TRASH))
            .executes(context -> Cmd.asPlayer(context, this::openTrash))
            .build());
  }

  private void registerSelfOrTarget(CommandRegistrar commands, TargetCommand spec) {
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
            .build());
  }

  private int runOnSelf(CommandSender sender, BiConsumer<CommandSender, Player> action) {
    if (!(sender instanceof Player player)) {
      sender.sendMessage(
          HouseStyle.error(
              EssentialsCopy.labelStorm(), Component.text(EssentialsCopy.utilitySpecifyPlayer())));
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
              EssentialsCopy.labelStorm(),
              Component.text(EssentialsCopy.utilityPlayerOffline(targetName))));
      return Command.SINGLE_SUCCESS;
    }
    action.accept(sender, target);
    return Command.SINGLE_SUCCESS;
  }

  private void sendPing(CommandSender sender, Player target) {
    var prefix =
        target.equals(sender)
            ? EssentialsCopy.utilityPingSelf()
            : EssentialsCopy.utilityPingOther(target.getName());
    var reading =
        services.find(ConnectionLatency.class).flatMap(probe -> probe.read(target.getUniqueId()));
    var detail =
        reading
            .map(PlayerUtilityCommands::pingDetail)
            .orElseGet(() -> {
              int estimate = target.getPing();
              return estimate > 0
                  ? EssentialsCopy.utilityPingEstimate(estimate)
                  : EssentialsCopy.utilityPingUnavailable();
            });
    var body =
        Component.text(prefix, NamedTextColor.GRAY)
            .append(Component.text(detail, HouseStyle.BRAND));
    sender.sendMessage(HouseStyle.info(EssentialsCopy.utilityLabelPing(), body));
  }

  static String pingDetail(ConnectionLatency.Reading reading) {
    var reply = reading.lastReply();
    String result;
    if (reply == null) {
      result = EssentialsCopy.utilityPingWaiting();
    } else if (reply.ageMs() >= 3_000) {
      result = EssentialsCopy.utilityPingStale(reply.ageMs() / 1_000, reply.rttMs());
    } else {
      result = EssentialsCopy.utilityPingFresh(reply.rttMs(), reply.ageMs());
    }
    return reading.recentReport() == null
        ? result
        : result + EssentialsCopy.utilityPingReport(reading.recentReport());
  }

  private void sendPlaytime(CommandSender sender, Player target) {
    long seconds = Math.max(0L, target.getStatistic(Statistic.PLAY_ONE_MINUTE) / 20L);
    var formatted = formatDuration(seconds);
    var body =
        target.equals(sender)
            ? Component.text(EssentialsCopy.utilityPlaytimeSelf(), NamedTextColor.GRAY)
                .append(Component.text(formatted, HouseStyle.BRAND))
            : Component.text(
                    EssentialsCopy.utilityPlaytimeOther(target.getName()), NamedTextColor.GRAY)
                .append(Component.text(formatted, HouseStyle.BRAND));
    sender.sendMessage(HouseStyle.info(EssentialsCopy.utilityLabelPlaytime(), body));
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
            .append(
                Component.text(EssentialsCopy.utilityLocationFacing(facing), NamedTextColor.GRAY));
    sender.sendMessage(HouseStyle.info(EssentialsCopy.utilityLabelLocation(), body));
  }

  private void sendCompass(Player player) {
    var facing = player.getFacing().name().toLowerCase(Locale.ROOT);
    int yaw = Math.round(player.getYaw());
    var body =
        Component.text(EssentialsCopy.utilityCompassFacing(), NamedTextColor.GRAY)
            .append(Component.text(facing, HouseStyle.BRAND))
            .append(Component.text(EssentialsCopy.utilityCompassYaw(yaw), NamedTextColor.GRAY));
    player.sendMessage(HouseStyle.info(EssentialsCopy.utilityLabelCompass(), body));
  }

  private void sendDepth(Player player) {
    int y = Positions.current(player).getBlockY();
    int minHeight = player.getWorld().getMinHeight();
    int offset = y - SEA_LEVEL;
    String seaText =
        offset == 0
            ? EssentialsCopy.utilityDepthAtSea()
            : offset > 0
                ? EssentialsCopy.utilityDepthAboveSea(offset)
                : EssentialsCopy.utilityDepthBelowSea(Math.abs(offset));
    var body =
        Component.text("Y=" + y, HouseStyle.BRAND)
            .append(
                Component.text(
                    EssentialsCopy.utilityDepthDetails(seaText, minHeight), NamedTextColor.GRAY));
    player.sendMessage(HouseStyle.info(EssentialsCopy.utilityLabelDepth(), body));
  }

  private void openTrash(Player player) {
    if (sealed.isSealed(player.getWorld())) {
      player.sendMessage(
          HouseStyle.error(
              EssentialsCopy.utilityLabelTrash(),
              Component.text(EssentialsCopy.utilityTrashSealed())));
      return;
    }
    player.openInventory(server.createInventory(null, TRASH_SLOTS, TRASH_TITLE));
  }

  private @Nullable Player findVisiblePlayer(CommandSender viewer, String name) {
    return PlayerHandles.online(server, services.find(Nicknames.class), name)
        .filter(Humans::isHuman)
        .filter(player -> PlayerVisibility.visibleTo(viewer, player))
        .orElse(null);
  }

  private CompletableFuture<Suggestions> suggestVisibleHumans(
      CommandContext<CommandSourceStack> context, SuggestionsBuilder builder) {
    var viewer = context.getSource().getSender();
    var prefix = builder.getRemainingLowerCase();
    server.getOnlinePlayers().stream()
        .filter(player -> Humans.isHuman(player) && PlayerVisibility.visibleTo(viewer, player))
        .flatMap(player -> PlayerHandles.names(player).stream())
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
      return EssentialsCopy.utilityDurationHoursMinutes(hours, minutes);
    }
    if (minutes > 0) {
      return EssentialsCopy.utilityDurationMinutesSeconds(minutes, seconds);
    }
    return EssentialsCopy.utilityDurationSeconds(seconds);
  }
}
