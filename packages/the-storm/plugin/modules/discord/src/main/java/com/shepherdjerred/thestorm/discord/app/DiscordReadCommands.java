package com.shepherdjerred.thestorm.discord.app;

import com.shepherdjerred.thestorm.core.players.KnownPlayer;
import com.shepherdjerred.thestorm.core.players.PlayerDirectory;
import com.shepherdjerred.thestorm.core.players.PlayerNames;
import com.shepherdjerred.thestorm.core.schedule.Scheduler;
import com.shepherdjerred.thestorm.economy.app.CurrencyId;
import com.shepherdjerred.thestorm.economy.app.MoneyFormatter;
import com.shepherdjerred.thestorm.economy.app.PlayerLeaderboard;
import com.shepherdjerred.thestorm.economy.app.RankedPlayer;
import com.shepherdjerred.thestorm.towns.app.TownRead;
import java.util.Optional;
import java.util.concurrent.CompletableFuture;
import java.util.function.Consumer;
import org.slf4j.Logger;

/** Read-only Discord slash command use cases. JDA callbacks may call these from any thread. */
public final class DiscordReadCommands {

  private static final int PAGE_SIZE = 10;

  private final PlayerLeaderboard leaderboard;
  private final MoneyFormatter formatter;
  private final TownRead towns;
  private final Scheduler scheduler;
  private final PlayerNames names;
  private final PlayerDirectory directory;
  private final DiscordRelay relay;
  private final Logger logger;

  /** Read-only module ports needed by the Discord commands. */
  public record Ports(
      PlayerLeaderboard leaderboard,
      MoneyFormatter formatter,
      TownRead towns,
      Scheduler scheduler,
      PlayerNames names,
      PlayerDirectory directory) {}

  public DiscordReadCommands(Ports ports, DiscordRelay relay, Logger logger) {
    this.leaderboard = ports.leaderboard();
    this.formatter = ports.formatter();
    this.towns = ports.towns();
    this.scheduler = ports.scheduler();
    this.names = ports.names();
    this.directory = ports.directory();
    this.relay = relay;
    this.logger = logger;
  }

  public CompletableFuture<Optional<KnownPlayer>> profile(String name) {
    return directory.byName(name.strip());
  }

  public void map(Optional<String> player, Optional<String> town, Consumer<String> reply) {
    if (player.isPresent() && town.isPresent()) {
      reply.accept("Choose either a player or a town.");
    } else if (player.isPresent()) {
      var _ =
          profile(player.orElseThrow())
              .whenComplete((found, failure) -> {
                if (failure != null) {
                  logger.error("Could not read the Discord player profile", failure);
                  reply.accept("Could not read player profiles right now.");
                } else {
                  reply.accept(
                      found
                          .map(known ->
                              "[Find "
                                  + DiscordRelay.escape(known.lastName())
                                  + " on LiveMap]("
                                  + PublicLinks.playerOnMap(known.lastName())
                                  + ")")
                          .orElse("That player hasn't joined The Storm."));
                }
              });
    } else if (town.isPresent()) {
      scheduler.runOnMainThread(() ->
          reply.accept(
              towns
                  .mapPoint(town.orElseThrow().strip())
                  .map(point -> "[Open town on LiveMap](" + PublicLinks.mapAt(point) + ")")
                  .orElse("That town has no public boundary on LiveMap.")));
    } else {
      reply.accept("[Open The Storm's LiveMap](" + PublicLinks.MAP + ")");
    }
  }

  /** Reads the bounded crystal leaderboard from the economy's database thread. */
  public void baltop(Consumer<String> reply) {
    if (relay.isStopping()) {
      reply.accept(relay.stopMessage());
      return;
    }
    var _ =
        leaderboard
            .leaderboard(CurrencyId.CRYSTALS, PAGE_SIZE)
            .thenCompose(ranked -> RankedPlayer.named(ranked, names))
            .whenComplete((ranked, failure) -> {
              if (relay.isStopping()) {
                reply.accept(relay.stopMessage());
              } else if (failure != null) {
                logger.error("Could not load Discord /baltop", failure);
                reply.accept("Could not read crystal standings right now.");
              } else {
                reply.accept(DiscordCommandReplies.baltop(ranked, formatter));
              }
            });
  }

  /** Reads the bounded public town snapshot on Paper's main thread. */
  public void towns(int page, Optional<String> name, Consumer<String> reply) {
    scheduler.runOnMainThread(() -> {
      if (relay.isStopping()) {
        reply.accept(relay.stopMessage());
      } else {
        reply.accept(
            name.map(requested ->
                    towns
                        .info(requested)
                        .map(DiscordCommandReplies::town)
                        .orElse("That town or historic site is not in the public directory."))
                .orElseGet(() ->
                    DiscordCommandReplies.towns(towns.page(page, PAGE_SIZE), page, PAGE_SIZE)));
      }
    });
  }
}
