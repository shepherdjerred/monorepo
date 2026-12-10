package com.shepherdjerred.thestorm.returning.adapter.paper;

import static com.mojang.brigadier.arguments.StringArgumentType.getString;
import static com.mojang.brigadier.arguments.StringArgumentType.greedyString;
import static com.mojang.brigadier.arguments.StringArgumentType.word;
import static java.time.ZoneOffset.UTC;

import com.mojang.brigadier.Command;
import com.mojang.brigadier.builder.RequiredArgumentBuilder;
import com.mojang.brigadier.suggestion.Suggestions;
import com.mojang.brigadier.suggestion.SuggestionsBuilder;
import com.mojang.brigadier.tree.LiteralCommandNode;
import com.shepherdjerred.thestorm.core.commands.CommandRegistrar;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.players.KnownPlayer;
import com.shepherdjerred.thestorm.core.players.PlayerDirectory;
import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.returning.app.LegacyRegistry;
import com.shepherdjerred.thestorm.returning.domain.LegacyGrant;
import com.shepherdjerred.thestorm.returning.domain.ReturningCopy;
import io.papermc.paper.command.brigadier.CommandSourceStack;
import io.papermc.paper.command.brigadier.Commands;
import java.time.format.DateTimeFormatter;
import java.util.Locale;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.function.BiConsumer;
import java.util.function.Consumer;
import net.kyori.adventure.text.Component;
import org.bukkit.command.CommandSender;
import org.bukkit.entity.Player;
import org.jspecify.annotations.Nullable;

/**
 * {@code /legacy check|add|remove <player>}: staff tools for legacy (OG) status. A player is named
 * by account name or UUID and must have joined since the revival, except that {@code check} also
 * finds roster entries by their archived name. Replies follow a database round trip and come back
 * on the main thread.
 */
public final class LegacyCommands {

  private static final String LABEL = ReturningCopy.label();
  private static final String PLAYER = "player";
  private static final String REASON = "reason";
  private static final DateTimeFormatter DATE = DateTimeFormatter.ISO_LOCAL_DATE.withZone(UTC);

  private final ModuleContext context;
  private final LegacyRegistry registry;
  private final PlayerDirectory directory;

  public LegacyCommands(ModuleContext context, LegacyRegistry registry, PlayerDirectory directory) {
    this.context = context;
    this.registry = registry;
    this.directory = directory;
  }

  public void register(CommandRegistrar registrar) {
    registrar.register(tree());
  }

  LiteralCommandNode<CommandSourceStack> tree() {
    return Commands.literal("legacy")
        .requires(source -> source.getSender().hasPermission(ReturningPermissions.ADMIN))
        .executes(command -> usage(command.getSource().getSender()))
        .then(
            Commands.literal("check")
                .then(
                    player()
                        .executes(command ->
                            check(command.getSource().getSender(), getString(command, PLAYER)))))
        .then(
            Commands.literal("add")
                .then(
                    player()
                        .executes(command ->
                            add(command.getSource().getSender(), getString(command, PLAYER), null))
                        .then(
                            Commands.argument(REASON, greedyString())
                                .executes(command ->
                                    add(
                                        command.getSource().getSender(),
                                        getString(command, PLAYER),
                                        getString(command, REASON))))))
        .then(
            Commands.literal("remove")
                .then(
                    player()
                        .executes(command ->
                            remove(command.getSource().getSender(), getString(command, PLAYER)))))
        .build();
  }

  private RequiredArgumentBuilder<CommandSourceStack, String> player() {
    return Commands.argument(PLAYER, word()).suggests((command, builder) -> suggest(builder));
  }

  private CompletableFuture<Suggestions> suggest(SuggestionsBuilder builder) {
    var prefix = builder.getRemainingLowerCase();
    for (var online : context.plugin().getServer().getOnlinePlayers()) {
      if (online.getName().toLowerCase(Locale.ROOT).startsWith(prefix)) {
        builder.suggest(online.getName());
      }
    }
    return builder.buildFuture();
  }

  private static int usage(CommandSender actor) {
    actor.sendMessage(HouseStyle.info(LABEL, Component.text(ReturningCopy.usage())));
    return Command.SINGLE_SUCCESS;
  }

  private int check(CommandSender actor, String input) {
    resolve(
        actor,
        input,
        found -> {
          if (found.isEmpty()) {
            checkRoster(actor, input);
            return;
          }
          var player = found.orElseThrow();
          var profile = registry.profile(player.uuid());
          var grant = registry.grant(player.uuid());
          if (profile.isPresent()) {
            var archived = profile.orElseThrow();
            info(
                actor,
                ReturningCopy.checkArchived(
                    player.lastName(), archived.name(), archived.firstArchive()));
            archived.forumName().ifPresent(forum -> info(actor, ReturningCopy.checkForum(forum)));
          } else if (grant.isPresent()) {
            var granted = grant.orElseThrow();
            info(
                actor,
                ReturningCopy.checkGranted(
                    player.lastName(), granted.grantedBy(), DATE.format(granted.grantedAt())));
            granted.reason().ifPresent(reason -> info(actor, ReturningCopy.checkReason(reason)));
          } else {
            info(actor, ReturningCopy.checkNotLegacy(player.lastName()));
          }
        });
    return Command.SINGLE_SUCCESS;
  }

  /** A player who has not joined: look the input up as an archived UUID or archived name. */
  private void checkRoster(CommandSender actor, String input) {
    var archived =
        uuid(input)
            .map(id -> registry.roster().profile(id).stream().toList())
            .orElseGet(() -> registry.roster().named(input));
    if (archived.isEmpty()) {
      error(actor, ReturningCopy.errorUnknownPlayer(input));
      return;
    }
    for (var profile : archived) {
      info(
          actor,
          ReturningCopy.checkRosterOnly(profile.name(), profile.uuid(), profile.firstArchive()));
      profile.forumName().ifPresent(forum -> info(actor, ReturningCopy.checkForum(forum)));
    }
  }

  private int add(CommandSender actor, String input, @Nullable String reason) {
    resolve(
        actor,
        input,
        found -> {
          if (found.isEmpty()) {
            error(actor, ReturningCopy.errorUnknownPlayer(input));
            return;
          }
          var player = found.orElseThrow();
          var grantedBy =
              actor instanceof Player staff ? staff.getUniqueId().toString() : LegacyGrant.CONSOLE;
          var grant =
              new LegacyGrant(
                  player.uuid(),
                  player.lastName(),
                  Optional.ofNullable(reason).map(String::strip).filter(text -> !text.isEmpty()),
                  grantedBy,
                  context.time().instant());
          reply(
              actor,
              registry.add(grant),
              (outcome, sender) -> {
                switch (outcome) {
                  case GRANTED -> success(sender, ReturningCopy.addGranted(player.lastName()));
                  case ON_ROSTER -> info(sender, ReturningCopy.addOnRoster(player.lastName()));
                  case ALREADY_GRANTED ->
                      info(sender, ReturningCopy.addAlreadyGranted(player.lastName()));
                }
              });
        });
    return Command.SINGLE_SUCCESS;
  }

  private int remove(CommandSender actor, String input) {
    resolve(
        actor,
        input,
        found -> {
          if (found.isEmpty()) {
            error(actor, ReturningCopy.errorUnknownPlayer(input));
            return;
          }
          var player = found.orElseThrow();
          reply(
              actor,
              registry.remove(player.uuid()),
              (outcome, sender) -> {
                switch (outcome) {
                  case REVOKED -> success(sender, ReturningCopy.removeRemoved(player.lastName()));
                  case ON_ROSTER -> info(sender, ReturningCopy.removeOnRoster(player.lastName()));
                  case NOT_GRANTED ->
                      info(sender, ReturningCopy.removeNotGranted(player.lastName()));
                }
              });
        });
    return Command.SINGLE_SUCCESS;
  }

  /** Looks {@code input} up as a UUID or account name, then continues on the main thread. */
  private void resolve(CommandSender actor, String input, Consumer<Optional<KnownPlayer>> then) {
    var lookup = uuid(input).map(directory::byId).orElseGet(() -> directory.byName(input));
    var _ =
        lookup.whenCompleteAsync(
            (found, failure) -> {
              if (failure != null) {
                context.logger().error("Could not look up legacy target {}", input, failure);
                error(actor, ReturningCopy.errorLookupFailed(input));
                return;
              }
              then.accept(found);
            },
            context.scheduler().mainThread());
  }

  /** {@code input} as a canonical UUID, or empty when it names an account. */
  private static Optional<UUID> uuid(String input) {
    try {
      var id = UUID.fromString(input);
      return id.toString().equalsIgnoreCase(input) ? Optional.of(id) : Optional.empty();
    } catch (IllegalArgumentException notUuid) {
      return Optional.empty();
    }
  }

  private <T> void reply(
      CommandSender actor, CompletableFuture<T> change, BiConsumer<T, CommandSender> then) {
    var _ =
        change.whenCompleteAsync(
            (outcome, failure) -> {
              if (failure != null) {
                context.logger().error("Could not change a legacy grant", failure);
                error(actor, ReturningCopy.errorSaveFailed());
                return;
              }
              then.accept(outcome, actor);
            },
            context.scheduler().mainThread());
  }

  private static void info(CommandSender actor, String text) {
    actor.sendMessage(HouseStyle.info(LABEL, Component.text(text)));
  }

  private static void success(CommandSender actor, String text) {
    actor.sendMessage(HouseStyle.success(LABEL, Component.text(text)));
  }

  private static void error(CommandSender actor, String text) {
    actor.sendMessage(HouseStyle.error(LABEL, Component.text(text)));
  }
}
