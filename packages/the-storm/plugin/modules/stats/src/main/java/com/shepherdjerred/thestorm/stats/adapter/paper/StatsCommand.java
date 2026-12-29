package com.shepherdjerred.thestorm.stats.adapter.paper;

import com.mojang.brigadier.Command;
import com.mojang.brigadier.arguments.StringArgumentType;
import com.mojang.brigadier.context.CommandContext;
import com.mojang.brigadier.suggestion.SuggestionsBuilder;
import com.mojang.brigadier.tree.LiteralCommandNode;
import com.shepherdjerred.thestorm.core.commands.CommandRegistrar;
import com.shepherdjerred.thestorm.core.players.Humans;
import com.shepherdjerred.thestorm.core.players.Nicknames;
import com.shepherdjerred.thestorm.core.players.PlayerHandles;
import com.shepherdjerred.thestorm.core.players.PlayerVisibility;
import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.core.text.MiniCopy;
import com.shepherdjerred.thestorm.stats.app.PlayerStatsSummary;
import com.shepherdjerred.thestorm.stats.app.StatsConfig;
import com.shepherdjerred.thestorm.stats.app.StatsStore;
import com.shepherdjerred.thestorm.stats.domain.StatsCopy;
import io.papermc.paper.command.brigadier.CommandSourceStack;
import io.papermc.paper.command.brigadier.Commands;
import java.time.Instant;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.util.Locale;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.Executor;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickEvent;
import net.kyori.adventure.text.event.HoverEvent;
import net.kyori.adventure.text.format.NamedTextColor;
import net.kyori.adventure.text.format.TextDecoration;
import org.bukkit.Server;
import org.bukkit.command.CommandSender;
import org.bukkit.entity.Player;
import org.slf4j.Logger;

/**
 * Registers {@code /stats}, {@code /stats <player>}, and {@code /stats player <player>} with
 * asynchronous SQLite reads completed onto Paper's main thread.
 */
public final class StatsCommand {

  private static final String LABEL = StatsCopy.label();
  private static final String PLAYER_ARG = "player";
  private static final DateTimeFormatter UTC_STAMP =
      DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm 'UTC'", Locale.ROOT).withZone(ZoneOffset.UTC);

  private final Server server;
  private final StatsConfig config;
  private final StatsStore store;
  private final Executor mainThread;
  private final Logger logger;

  public record Dependencies(Server server, StatsConfig config, StatsStore store) {}

  public StatsCommand(Dependencies dependencies, Executor mainThread, Logger logger) {
    this.server = dependencies.server();
    this.config = dependencies.config();
    this.store = dependencies.store();
    this.mainThread = mainThread;
    this.logger = logger;
  }

  public void register(CommandRegistrar registrar) {
    registrar.register(tree());
    registrar.register(seenTree());
  }

  private LiteralCommandNode<CommandSourceStack> seenTree() {
    return Commands.literal("seen")
        .executes(this::inspectSelf)
        .then(
            Commands.argument(PLAYER_ARG, StringArgumentType.word())
                .suggests(this::suggestVisibleHumans)
                .executes(this::inspectPlayer))
        .build();
  }

  private int inspectSelf(CommandContext<CommandSourceStack> context) {
    var sender = context.getSource().getSender();
    if (!(sender instanceof Player player)) {
      sender.sendMessage(HouseStyle.error(LABEL, Component.text(StatsCopy.commandSeenUsage())));
      return Command.SINGLE_SUCCESS;
    }
    return inspectTarget(sender, player.getName());
  }

  private LiteralCommandNode<CommandSourceStack> tree() {
    return Commands.literal("stats")
        .executes(this::overview)
        .then(
            Commands.literal("player")
                .then(
                    Commands.argument(PLAYER_ARG, StringArgumentType.word())
                        .suggests(this::suggestVisibleHumans)
                        .executes(this::inspectPlayer)))
        .then(
            Commands.argument(PLAYER_ARG, StringArgumentType.word())
                .suggests(this::suggestVisibleHumans)
                .executes(this::inspectPlayer))
        .build();
  }

  private int overview(CommandContext<CommandSourceStack> context) {
    var sender = context.getSource().getSender();
    int onlineHumans = countVisibleHumans(sender);
    var _ =
        store
            .countPlayers()
            .whenCompleteAsync(
                (tracked, failure) -> {
                  if (!isSenderActive(sender)) {
                    return;
                  }
                  if (failure != null) {
                    logger.error("Could not count tracked players for /stats", failure);
                    sender.sendMessage(
                        HouseStyle.error(LABEL, Component.text(StatsCopy.errorLoadFailed())));
                    return;
                  }
                  var url = config.normalizedPublicUrl();
                  var body =
                      MiniCopy.render(
                          StatsCopy.richOverview(),
                          MiniCopy.text("server", config.serverName()),
                          MiniCopy.text("online", onlineHumans),
                          MiniCopy.text("tracked", tracked),
                          MiniCopy.component(
                              "link", clickableLink(url, StatsCopy.linkOverviewHover())));
                  sender.sendMessage(HouseStyle.info(LABEL, body));
                },
                mainThread);
    return Command.SINGLE_SUCCESS;
  }

  private int inspectPlayer(CommandContext<CommandSourceStack> context) {
    return inspectTarget(
        context.getSource().getSender(), StringArgumentType.getString(context, PLAYER_ARG));
  }

  private int inspectTarget(CommandSender sender, String target) {
    var nicknames = server.getServicesManager().load(Nicknames.class);
    var nicknameOwner = nicknames == null ? Optional.<UUID>empty() : nicknames.named(target);
    var _ =
        store
            .findPlayer(target)
            .thenCompose(found ->
                found.isEmpty() && nicknameOwner.isPresent()
                    ? store.findPlayer(nicknameOwner.orElseThrow().toString())
                    : CompletableFuture.completedFuture(found))
            .whenCompleteAsync(
                (found, failure) -> {
                  if (!isSenderActive(sender)) {
                    return;
                  }
                  if (failure != null) {
                    logger.error("Could not load /stats for {}", target, failure);
                    sender.sendMessage(
                        HouseStyle.error(LABEL, Component.text(StatsCopy.errorLoadFailed())));
                    return;
                  }
                  if (found.isEmpty()) {
                    sender.sendMessage(
                        HouseStyle.error(LABEL, Component.text(StatsCopy.errorNoStats(target))));
                    return;
                  }
                  sendPlayerSummary(sender, found.orElseThrow());
                },
                mainThread);
    return Command.SINGLE_SUCCESS;
  }

  private void sendPlayerSummary(CommandSender sender, PlayerStatsSummary summary) {
    var onlinePlayer = server.getPlayer(summary.playerUuid());
    boolean showOnline =
        onlinePlayer != null
            && Humans.isHuman(onlinePlayer)
            && PlayerVisibility.visibleTo(sender, onlinePlayer);

    var header =
        MiniCopy.render(
            showOnline ? StatsCopy.richHeaderOnline() : StatsCopy.richHeaderOffline(),
            MiniCopy.text("player", summary.playerName()));
    sender.sendMessage(HouseStyle.info(LABEL, header));

    sender.sendMessage(
        MiniCopy.render(
            StatsCopy.richFirstLastSeen(),
            MiniCopy.text("first", formatInstant(summary.firstSeenAt())),
            MiniCopy.text("last", formatInstant(summary.lastSeenAt()))));

    sender.sendMessage(
        MiniCopy.render(
            StatsCopy.richPlaytime(),
            MiniCopy.text("active", formatDuration(summary.activeMs())),
            MiniCopy.text("connected", formatDuration(summary.connectedMs())),
            MiniCopy.text("sessions", summary.sessionsCount())));

    var kdr =
        summary.pvpDeaths() == 0
            ? String.format(Locale.ROOT, "%.2f", (double) summary.pvpKills())
            : String.format(Locale.ROOT, "%.2f", (double) summary.pvpKills() / summary.pvpDeaths());
    sender.sendMessage(
        MiniCopy.render(
            StatsCopy.richSurvivalPvp(),
            MiniCopy.text("kills", summary.pvpKills()),
            MiniCopy.text("deaths", summary.pvpDeaths()),
            MiniCopy.text("kdr", kdr),
            MiniCopy.text("mob_kills", summary.mobKills())));

    var profileUrl = config.playerProfileUrl(summary.playerName());
    sender.sendMessage(
        MiniCopy.render(
            StatsCopy.richWebProfile(),
            MiniCopy.component(
                "link",
                clickableLink(profileUrl, StatsCopy.linkProfileHover(summary.playerName())))));
  }

  private static Component clickableLink(String url, String hover) {
    return Component.text(url, HouseStyle.BRAND)
        .decorate(TextDecoration.UNDERLINED)
        .clickEvent(ClickEvent.openUrl(url))
        .hoverEvent(HoverEvent.showText(Component.text(hover, NamedTextColor.GRAY)));
  }

  private java.util.concurrent.CompletableFuture<com.mojang.brigadier.suggestion.Suggestions>
      suggestVisibleHumans(CommandContext<CommandSourceStack> context, SuggestionsBuilder builder) {
    var sender = context.getSource().getSender();
    var remaining = builder.getRemaining().toLowerCase(Locale.ROOT);
    for (var online : server.getOnlinePlayers()) {
      if (Humans.isHuman(online) && PlayerVisibility.visibleTo(sender, online)) {
        PlayerHandles.names(online).stream()
            .filter(name -> name.toLowerCase(Locale.ROOT).startsWith(remaining))
            .forEach(builder::suggest);
      }
    }
    return builder.buildFuture();
  }

  private int countVisibleHumans(CommandSender viewer) {
    int count = 0;
    for (var player : server.getOnlinePlayers()) {
      if (Humans.isHuman(player) && PlayerVisibility.visibleTo(viewer, player)) {
        count++;
      }
    }
    return count;
  }

  private static boolean isSenderActive(CommandSender sender) {
    return !(sender instanceof Player player) || player.isOnline();
  }

  static String formatInstant(Instant instant) {
    return UTC_STAMP.format(instant);
  }

  static String formatDuration(long ms) {
    long clamped = Math.max(0L, ms);
    long totalSeconds = clamped / 1_000L;
    long hours = totalSeconds / 3_600L;
    long minutes = (totalSeconds % 3_600L) / 60L;
    long seconds = totalSeconds % 60L;
    if (hours > 0) {
      return hours + "h " + minutes + "m";
    }
    if (minutes > 0) {
      return minutes + "m " + seconds + "s";
    }
    return seconds + "s";
  }
}
