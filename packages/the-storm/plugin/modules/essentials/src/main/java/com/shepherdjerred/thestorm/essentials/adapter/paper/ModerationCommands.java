package com.shepherdjerred.thestorm.essentials.adapter.paper;

import static com.mojang.brigadier.arguments.StringArgumentType.greedyString;
import static com.mojang.brigadier.arguments.StringArgumentType.word;
import static io.papermc.paper.command.brigadier.Commands.argument;
import static io.papermc.paper.command.brigadier.Commands.literal;
import static java.time.format.DateTimeFormatter.ofPattern;

import com.mojang.brigadier.builder.LiteralArgumentBuilder;
import com.mojang.brigadier.context.CommandContext;
import com.mojang.brigadier.suggestion.SuggestionProvider;
import com.shepherdjerred.thestorm.core.commands.CommandRegistrar;
import com.shepherdjerred.thestorm.core.moderation.StaffWarningAlerts;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.module.Services;
import com.shepherdjerred.thestorm.core.players.Nicknames;
import com.shepherdjerred.thestorm.core.players.PlayerHandles;
import com.shepherdjerred.thestorm.core.players.PlayerNames;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.essentials.app.ModerationService;
import com.shepherdjerred.thestorm.essentials.app.PlayerDirectory;
import com.shepherdjerred.thestorm.essentials.domain.EssentialsCopy;
import com.shepherdjerred.thestorm.essentials.domain.moderation.Actor;
import com.shepherdjerred.thestorm.essentials.domain.moderation.AuditEntry;
import com.shepherdjerred.thestorm.essentials.domain.moderation.Ban;
import com.shepherdjerred.thestorm.essentials.domain.moderation.Exemption;
import com.shepherdjerred.thestorm.essentials.domain.moderation.LoggedEntry;
import com.shepherdjerred.thestorm.essentials.domain.moderation.ModerationAction;
import com.shepherdjerred.thestorm.essentials.domain.place.DurationText;
import io.papermc.paper.command.brigadier.CommandSourceStack;
import java.time.Duration;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.function.Consumer;
import java.util.stream.Stream;
import org.bukkit.command.CommandSender;
import org.bukkit.entity.Player;

/**
 * {@code /kick}, {@code /ban}, {@code /tempban}, {@code /unban} (also {@code /pardon}), {@code
 * /banlist}, {@code /warn} and {@code /history}. They replace the vanilla commands of the same
 * names, so there is one ban list. Every action is written to the audit log; staff are told, banned
 * players kicked and warned players shown the warning only once the write succeeds. Players take
 * names or UUIDs. Mutes belong to the chat module.
 */
final class ModerationCommands {

  private static final String NO_REASON = EssentialsCopy.adminModerationNoReason();
  private static final String PLAYER = "player";
  private static final String REASON = "reason";
  private static final int HISTORY_LIMIT = 10;
  private static final DateTimeFormatter WHEN =
      ofPattern("yyyy-MM-dd HH:mm 'UTC'").withZone(ZoneOffset.UTC);

  private final PaperRuntime runtime;
  private final ModerationService moderation;
  private final PlayerDirectory players;
  private final PlayerNames names;
  private final Services services;
  private final WarningDelivery warnings;
  private final WarningAlerts alerts;

  ModerationCommands(
      PaperRuntime runtime,
      ModerationService moderation,
      PlayerDirectory players,
      ModuleContext context) {
    this.runtime = runtime;
    this.moderation = moderation;
    this.players = players;
    this.names = PlayerNames.from(context);
    this.services = context.services();
    this.warnings = new WarningDelivery(runtime, moderation);
    this.alerts = new WarningAlerts(runtime, services);
  }

  /** Shows waiting warnings after a join; register it with the other listeners. */
  WarningDelivery warnings() {
    return warnings;
  }

  /** The bans in force with each banned player's account name. */
  private record NamedBans(List<ModerationService.ActiveBan> bans, Map<UUID, String> names) {}

  /** A player named in a command, online or not. */
  private record Target(UUID uuid, String name, Optional<Player> online) {}

  void register(CommandRegistrar commands) {
    commands.register(
        literal("kick")
            .requires(Cmd.permission(EssentialsPermissions.KICK))
            .then(
                argument(PLAYER, word())
                    .suggests(Cmd.onlinePlayers(runtime.server()))
                    .executes(context -> kick(context, NO_REASON))
                    .then(
                        argument(REASON, greedyString())
                            .executes(context -> kick(context, Cmd.string(context, REASON)))))
            .build());
    commands.register(
        literal("ban")
            .requires(Cmd.permission(EssentialsPermissions.BAN))
            .then(
                argument(PLAYER, word())
                    .suggests(knownPlayers())
                    .executes(context -> ban(context, Optional.empty(), NO_REASON))
                    .then(
                        argument(REASON, greedyString())
                            .executes(context ->
                                ban(context, Optional.empty(), Cmd.string(context, REASON)))))
            .build());
    commands.register(
        literal("tempban")
            .requires(Cmd.permission(EssentialsPermissions.BAN))
            .then(
                argument(PLAYER, word())
                    .suggests(knownPlayers())
                    .then(
                        argument("duration", word())
                            .executes(context -> tempban(context, NO_REASON))
                            .then(
                                argument(REASON, greedyString())
                                    .executes(
                                        context -> tempban(context, Cmd.string(context, REASON))))))
            .build());
    registerListings(commands);
  }

  private void registerListings(CommandRegistrar commands) {
    commands.register(unban().build());
    commands.register(
        literal("banlist")
            .requires(Cmd.permission(EssentialsPermissions.BAN))
            .executes(this::banlist)
            .build());
    commands.register(
        literal("warn")
            .requires(Cmd.permission(EssentialsPermissions.WARN))
            .then(
                argument(PLAYER, word())
                    .suggests(knownPlayers())
                    .executes(this::warnWithoutReason)
                    .then(
                        argument(REASON, greedyString())
                            .executes(context -> warn(context, Cmd.string(context, REASON)))))
            .build());
    commands.register(
        literal("history")
            .requires(Cmd.permission(EssentialsPermissions.HISTORY))
            .then(argument(PLAYER, word()).suggests(knownPlayers()).executes(this::history))
            .build());
  }

  private LiteralArgumentBuilder<CommandSourceStack> unban() {
    return literal("unban")
        .requires(Cmd.permission(EssentialsPermissions.BAN))
        .then(
            argument(PLAYER, word())
                .suggests(knownPlayers())
                .executes(context -> unban(context, NO_REASON))
                .then(
                    argument(REASON, greedyString())
                        .executes(context -> unban(context, Cmd.string(context, REASON)))));
  }

  private int kick(CommandContext<CommandSourceStack> context, String reason) {
    var sender = context.getSource().getSender();
    if (tooLong(sender, reason)) {
      return 0;
    }
    var name = Cmd.string(context, PLAYER);
    var player = online(name);
    if (player.isEmpty()) {
      Say.error(sender, Say.MODERATION, EssentialsCopy.adminModerationPlayerNotOnline(name));
      return 0;
    }
    var target = player.orElseThrow();
    if (exempt(sender, target(target), EssentialsPermissions.KICK_EXEMPT)) {
      return 0;
    }
    var entry =
        AuditEntry.of(
            target.getUniqueId(),
            ModerationAction.KICK,
            actor(sender),
            AuditEntry.Term.permanent(reason, runtime.time().instant()));
    var targetName = target.getName();
    runtime.onMain(
        moderation.record(entry),
        "recording a kick",
        done -> {
          target.kick(BanMessages.kicked(reason));
          staff(
              EssentialsCopy.adminModerationKickedBroadcast(sender.getName(), targetName, reason));
        },
        failure -> writeFailed(sender, EssentialsCopy.adminModerationKickNotRecorded()));
    return Cmd.OK;
  }

  private int ban(
      CommandContext<CommandSourceStack> context, Optional<Duration> length, String reason) {
    var sender = context.getSource().getSender();
    if (tooLong(sender, reason)) {
      return 0;
    }
    resolveReady(
        sender,
        Cmd.string(context, PLAYER),
        found -> {
          if (exempt(sender, found, EssentialsPermissions.BAN_EXEMPT)) {
            return;
          }
          var now = runtime.time().instant();
          var entry =
              AuditEntry.of(
                  found.uuid(),
                  ModerationAction.BAN,
                  actor(sender),
                  new AuditEntry.Term(length, reason, now));
          var ban = new Ban(reason, entry.actor(), now, entry.expiresAt());
          var term =
              length
                  .map(l -> EssentialsCopy.adminModerationBanTermTemporary(DurationText.format(l)))
                  .orElseGet(EssentialsCopy::adminModerationBanTermPermanent);
          runtime.onMain(
              moderation.record(entry),
              "recording a ban",
              done -> {
                var player = runtime.server().getPlayer(found.uuid());
                if (player != null) {
                  player.kick(BanMessages.banned(ban, runtime.time().instant()));
                }
                staff(
                    EssentialsCopy.adminModerationBannedBroadcast(
                        sender.getName(), found.name(), term, reason));
              },
              failure -> writeFailed(sender, EssentialsCopy.adminModerationBanNotRecorded()));
        });
    return Cmd.OK;
  }

  private int tempban(CommandContext<CommandSourceStack> context, String reason) {
    return switch (DurationText.parse(Cmd.string(context, "duration"))) {
      case Result.Ok<Duration, String>(var length) -> ban(context, Optional.of(length), reason);
      case Result.Err<Duration, String>(var error) -> {
        Say.error(context.getSource().getSender(), Say.MODERATION, error);
        yield 0;
      }
    };
  }

  private int unban(CommandContext<CommandSourceStack> context, String reason) {
    var sender = context.getSource().getSender();
    if (tooLong(sender, reason)) {
      return 0;
    }
    resolveReady(
        sender,
        Cmd.string(context, PLAYER),
        found ->
            runtime.onMain(
                moderation.activeBan(found.uuid()),
                "checking a ban",
                ban -> {
                  if (ban.isEmpty()) {
                    Say.error(
                        sender,
                        Say.MODERATION,
                        EssentialsCopy.adminModerationNotBanned(found.name()));
                    return;
                  }
                  var entry =
                      AuditEntry.of(
                          found.uuid(),
                          ModerationAction.UNBAN,
                          actor(sender),
                          AuditEntry.Term.permanent(reason, runtime.time().instant()));
                  runtime.onMain(
                      moderation.record(entry),
                      "recording an unban",
                      done ->
                          staff(
                              EssentialsCopy.adminModerationUnbannedBroadcast(
                                  sender.getName(), found.name(), reason)),
                      failure ->
                          writeFailed(sender, EssentialsCopy.adminModerationUnbanNotRecorded()));
                },
                failure -> writeFailed(sender, EssentialsCopy.adminModerationBanlistReadFailed())));
    return Cmd.OK;
  }

  private int warnWithoutReason(CommandContext<CommandSourceStack> context) {
    Say.error(
        context.getSource().getSender(),
        Say.MODERATION,
        EssentialsCopy.adminModerationWarnMissingReason(Cmd.string(context, PLAYER)));
    return 0;
  }

  /**
   * Warns a player, online or not. The warning is logged first; an online player sees it at once,
   * an offline one on their next join. Staff and the owner (by Discord DM) are told. It changes no
   * standing and triggers nothing automatic.
   */
  private int warn(CommandContext<CommandSourceStack> context, String reason) {
    var sender = context.getSource().getSender();
    if (tooLong(sender, reason)) {
      return 0;
    }
    resolveReady(
        sender,
        Cmd.string(context, PLAYER),
        found -> {
          if (found.online().isEmpty() && players.name(found.uuid()).isEmpty()) {
            Say.error(
                sender,
                Say.MODERATION,
                EssentialsCopy.adminModerationWarnPlayerNeverJoined(found.uuid().toString()));
            return;
          }
          var entry =
              AuditEntry.of(
                  found.uuid(),
                  ModerationAction.WARN,
                  actor(sender),
                  AuditEntry.Term.permanent(reason, runtime.time().instant()));
          runtime.onMain(
              moderation.record(entry),
              "recording a warning",
              done -> {
                var player = Optional.ofNullable(runtime.server().getPlayer(found.uuid()));
                player.ifPresent(warnings::deliver);
                var when =
                    player.isPresent() ? "" : EssentialsCopy.adminModerationWarnOfflineNote();
                var message =
                    EssentialsCopy.adminModerationWarnedBroadcast(
                        sender.getName(), found.name(), when, reason);
                staff(message);
                if (sender instanceof Player issuer
                    && !issuer.hasPermission(EssentialsPermissions.KICK)) {
                  Say.info(issuer, Say.MODERATION, message);
                }
                alerts.send(
                    new StaffWarningAlerts.Alert(
                        found.name(), entry.actor().name(), reason, player.isPresent()));
              },
              failure -> writeFailed(sender, EssentialsCopy.adminModerationWarnNotRecorded()));
        });
    return Cmd.OK;
  }

  private int banlist(CommandContext<CommandSourceStack> context) {
    var sender = context.getSource().getSender();
    runtime.onMain(
        moderation
            .activeBans()
            .thenCompose(bans ->
                names
                    .accountNames(bans.stream().map(ModerationService.ActiveBan::player).toList())
                    .thenApply(found -> new NamedBans(bans, found))),
        "listing bans",
        named -> {
          var bans = named.bans();
          if (bans.isEmpty()) {
            Say.info(sender, Say.MODERATION, EssentialsCopy.adminModerationBanlistEmpty());
            return;
          }
          Say.info(
              sender, Say.MODERATION, EssentialsCopy.adminModerationBanlistHeader(bans.size()));
          var now = runtime.time().instant();
          for (var active : bans) {
            var ban = active.ban();
            var ends =
                ban.remaining(now)
                    .map(left ->
                        EssentialsCopy.adminModerationBanlistEndsIn(DurationText.format(left)))
                    .orElseGet(EssentialsCopy::adminModerationBanlistPermanent);
            Say.info(
                sender,
                Say.MODERATION,
                EssentialsCopy.adminModerationBanlistEntry(
                    java.util.Objects.requireNonNullElse(
                        named.names().get(active.player()), "null"),
                    ends,
                    ban.actor().name(),
                    ban.reason()));
          }
        },
        failure -> writeFailed(sender, EssentialsCopy.adminModerationBanlistReadFailed()));
    return Cmd.OK;
  }

  private int history(CommandContext<CommandSourceStack> context) {
    var sender = context.getSource().getSender();
    resolveReady(
        sender,
        Cmd.string(context, PLAYER),
        found ->
            runtime.onMain(
                moderation.history(found.uuid(), HISTORY_LIMIT),
                "loading moderation history",
                entries -> showHistory(sender, found.name(), entries),
                failure -> writeFailed(sender, EssentialsCopy.adminModerationHistoryReadFailed())));
    return Cmd.OK;
  }

  private void resolveReady(CommandSender sender, String input, Consumer<Target> action) {
    runtime.onMain(
        players.loaded(),
        "loading known players",
        ready -> resolve(sender, input).ifPresent(action),
        failure -> writeFailed(sender, EssentialsCopy.adminModerationPlayersLoadFailed()));
  }

  private void showHistory(CommandSender sender, String name, List<LoggedEntry> entries) {
    if (entries.isEmpty()) {
      Say.info(sender, Say.MODERATION, EssentialsCopy.adminModerationHistoryClean(name));
      return;
    }
    Say.info(
        sender, Say.MODERATION, EssentialsCopy.adminModerationHistoryHeader(name, entries.size()));
    for (var logged : entries) {
      var entry = logged.entry();
      var until =
          entry
              .expiresAt()
              .map(end -> EssentialsCopy.adminModerationHistoryUntil(WHEN.format(end)))
              .orElse("");
      var seen = seen(logged);
      Say.info(
          sender,
          Say.MODERATION,
          EssentialsCopy.adminModerationHistoryEntry(
              WHEN.format(entry.at()),
              entry.action().id(),
              entry.actor().name(),
              until,
              seen,
              entry.reason()));
    }
  }

  /** Whether a warning has been seen, for {@code /history}; empty for other actions. */
  private static String seen(LoggedEntry logged) {
    if (logged.entry().action() != ModerationAction.WARN) {
      return "";
    }
    return logged
        .deliveredAt()
        .map(at -> EssentialsCopy.adminModerationHistorySeen(WHEN.format(at)))
        .orElseGet(EssentialsCopy::adminModerationHistoryNotSeen);
  }

  /** A player by name (online, then last-known) or by UUID. Tells the sender if unknown. */
  private Optional<Target> resolve(CommandSender sender, String input) {
    var id = parseUuid(input);
    if (id.isPresent()) {
      var uuid = id.orElseThrow();
      var player = Optional.ofNullable(runtime.server().getPlayer(uuid));
      var name =
          player.map(Player::getName).or(() -> players.name(uuid)).orElse(PlayerNames.UNKNOWN);
      return Optional.of(new Target(uuid, name, player));
    }
    var online = PlayerHandles.online(runtime.server(), services.find(Nicknames.class), input);
    if (online.isPresent()) {
      return online.map(this::target);
    }
    var nick = services.find(Nicknames.class).flatMap(names -> names.named(input));
    if (nick.isPresent()) {
      var uuid = nick.orElseThrow();
      var name = players.name(uuid).orElse(input);
      return Optional.of(new Target(uuid, name, Optional.empty()));
    }
    var known = players.find(input);
    if (known.isEmpty()) {
      Say.error(sender, Say.MODERATION, EssentialsCopy.adminModerationUnknownPlayer(input));
      return Optional.empty();
    }
    var player = known.orElseThrow();
    return Optional.of(new Target(player.uuid(), player.name(), Optional.empty()));
  }

  private Target target(Player player) {
    return new Target(player.getUniqueId(), player.getName(), Optional.of(player));
  }

  private Optional<Player> online(String name) {
    return PlayerHandles.online(runtime.server(), services.find(Nicknames.class), name);
  }

  /** Refuses (and says why) when the target is exempt, or offline and the sender is not console. */
  private static boolean exempt(CommandSender sender, Target target, String exemption) {
    var who = sender instanceof Player ? Exemption.Sender.PLAYER : Exemption.Sender.CONSOLE;
    Exemption.Target state =
        target
            .online()
            .<Exemption.Target>map(p -> new Exemption.Target.Online(p.hasPermission(exemption)))
            .orElseGet(Exemption.Target.Offline::new);
    var refusal = Exemption.refusal(who, state);
    refusal.ifPresent(message -> Say.error(sender, Say.MODERATION, message));
    return refusal.isPresent();
  }

  private static Optional<UUID> parseUuid(String input) {
    if (input.length() != 36) {
      return Optional.empty();
    }
    try {
      return Optional.of(UUID.fromString(input));
    } catch (IllegalArgumentException e) {
      return Optional.empty();
    }
  }

  private static boolean tooLong(CommandSender sender, String reason) {
    if (reason.length() <= AuditEntry.MAX_REASON_LENGTH) {
      return false;
    }
    Say.error(
        sender,
        Say.MODERATION,
        EssentialsCopy.adminModerationReasonTooLong(AuditEntry.MAX_REASON_LENGTH));
    return true;
  }

  private void writeFailed(CommandSender sender, String what) {
    Say.error(sender, Say.MODERATION, EssentialsCopy.adminModerationWriteFailed(what));
  }

  private void staff(String message) {
    runtime.server().getOnlinePlayers().stream()
        .filter(player -> player.hasPermission(EssentialsPermissions.KICK))
        .forEach(player -> Say.info(player, Say.MODERATION, message));
    Say.info(runtime.server().getConsoleSender(), Say.MODERATION, message);
  }

  private SuggestionProvider<CommandSourceStack> knownPlayers() {
    return Cmd.suggest(() ->
        Stream.concat(
                runtime.server().getOnlinePlayers().stream().map(Player::getName),
                players.names().stream())
            .distinct()
            .toList());
  }

  private static Actor actor(CommandSender sender) {
    return sender instanceof Player player
        ? Actor.player(player.getUniqueId(), player.getName())
        : Actor.CONSOLE;
  }
}
