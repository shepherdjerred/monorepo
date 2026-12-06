package com.shepherdjerred.thestorm.rwf.adapter.discord;

import com.shepherdjerred.thestorm.core.players.PlayerDirectory;
import com.shepherdjerred.thestorm.discord.app.DiscordCommand;
import com.shepherdjerred.thestorm.discord.app.DiscordRelay;
import com.shepherdjerred.thestorm.rwf.app.store.MatchStore;
import com.shepherdjerred.thestorm.rwf.domain.RwfCopy;
import java.time.Duration;
import java.util.List;
import java.util.Locale;
import java.util.function.Consumer;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.logger.slf4j.ComponentLogger;

/** {@code /rwf-stats <player>}: a player's Search and Destroy record. Reads off the main thread. */
public final class RwfStatsCommand {

  private final MatchStore matches;
  private final PlayerDirectory players;
  private final ComponentLogger logger;

  public RwfStatsCommand(MatchStore matches, PlayerDirectory players, ComponentLogger logger) {
    this.matches = matches;
    this.players = players;
    this.logger = logger;
  }

  public DiscordCommand command() {
    return new DiscordCommand(
        "rwf-stats",
        RwfCopy.discordStatsDescription(),
        List.of(new DiscordCommand.Option("player", RwfCopy.discordStatsOptionPlayer(), true)),
        Duration.ZERO,
        this::answer);
  }

  private void answer(DiscordCommand.Request request, Consumer<String> reply) {
    var name = request.options().get("player");
    if (name == null || name.isBlank()) {
      reply.accept(RwfCopy.discordStatsNamePlayer());
      return;
    }
    var _ =
        players
            .byName(name.strip())
            .thenCompose(found ->
                found
                    .map(player ->
                        matches
                            .career(player.uuid())
                            .thenApply(career -> text(player.lastName(), career)))
                    .orElseGet(() ->
                        java.util.concurrent.CompletableFuture.completedFuture(
                            RwfCopy.discordStatsNeverPlayed(DiscordRelay.escape(name)))))
            .whenComplete((text, failure) -> {
              if (failure != null) {
                logger.error(Component.text("rwf: reading stats for Discord failed"), failure);
                reply.accept(RwfCopy.discordStatsReadFailed());
              } else {
                reply.accept(text);
              }
            });
  }

  static String text(String player, MatchStore.Career career) {
    var name = "**" + DiscordRelay.escape(player) + "**";
    if (career.matches() == 0) {
      return RwfCopy.discordStatsNoMatches(name);
    }
    var ratio =
        career.deaths() == 0
            ? Integer.toString(career.kills())
            : String.format(Locale.ROOT, "%.2f", (double) career.kills() / career.deaths());
    return RwfCopy.discordStatsSummary(
        name,
        career.matches(),
        career.wins(),
        career.losses(),
        career.kills(),
        career.deaths(),
        ratio);
  }
}
