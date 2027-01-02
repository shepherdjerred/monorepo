package com.shepherdjerred.thestorm.arena.adapter.paper;

import com.shepherdjerred.thestorm.arena.domain.ArenaCopy;
import com.shepherdjerred.thestorm.arena.domain.duel.Duel;
import com.shepherdjerred.thestorm.arena.domain.duel.Duel.Team;
import com.shepherdjerred.thestorm.core.hud.ActionBarChannel;
import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.messages.app.GameAnnouncements;
import java.time.Duration;
import java.time.Instant;
import java.util.EnumMap;
import java.util.Map;
import java.util.Optional;
import java.util.function.Consumer;
import java.util.stream.Collectors;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import net.kyori.adventure.text.format.TextColor;
import net.kyori.adventure.title.Title;
import org.bukkit.Particle;
import org.bukkit.Sound;
import org.bukkit.entity.Player;
import org.jspecify.annotations.Nullable;

/** One set of announcements for the whole match, including its final intermission. */
final class DuelPresentation {
  private final PaperContext context;
  private final DuelMatches matches;
  private final String court;
  private final Map<Team, String> names = new EnumMap<>(Team.class);
  private Optional<Instant> start = Optional.empty();
  private Optional<Instant> end = Optional.empty();

  DuelPresentation(PaperContext context, DuelMatches matches, String court) {
    this.context = context;
    this.matches = matches;
    this.court = court;
  }

  boolean started() {
    return start.isPresent();
  }

  void countdown(Duel game) {
    var rules = game.rules();
    var summary =
        ArenaCopy.playSummary(
            DuelCommands.sizeName(game.size()), DuelLobby.gear(game), rules.wins(), rules.lives());
    var round = Component.text(ArenaCopy.playRound(game.round()), HouseStyle.BRAND);
    each(game, player -> title(player, round, summary, 2));
  }

  static void count(Player player, Team team, long seconds) {
    title(player, Component.text(seconds, color(team)), DuelLobby.teamName(team), 1);
  }

  void fight(Duel game) {
    game.players()
        .forEach((id, team) -> {
          var player = context.server().getPlayer(id);
          if (player != null) {
            title(
                player,
                Component.text(ArenaCopy.playFight(), color(team)),
                ArenaCopy.duelStart(DuelLobby.teamName(team)),
                1);
            sound(player, Sound.BLOCK_NOTE_BLOCK_PLING, 1.3f);
          }
        });
    if (started()) return;
    start = Optional.of(context.time().instant());
    for (var team : Team.values()) {
      names.put(
          team,
          game.players().entrySet().stream()
              .filter(entry -> entry.getValue() == team)
              .map(entry -> context.server().getPlayer(entry.getKey()))
              .filter(java.util.Objects::nonNull)
              .map(Player::getName)
              .collect(Collectors.joining(" & ")));
    }
    if (game.rules().visibility() != Duel.Visibility.PUBLIC) return;
    var text =
        ArenaCopy.playStart(
            roster(Team.RED),
            roster(Team.BLUE),
            DuelLobby.title(court),
            DuelCommands.sizeName(game.size()),
            DuelLobby.gear(game));
    context.guarded(
        "announcing a duel",
        () ->
            context
                .announcements()
                .ifPresent(channel ->
                    channel.announce(
                        "duel:" + court,
                        GameAnnouncements.Kind.STARTED,
                        GameAnnouncements.line(
                            text, ArenaCopy.playWatch(court), "/duel spectate " + court),
                        id ->
                            java.util.concurrent.CompletableFuture.completedFuture(
                                !matches.active(id)))));
    context.guarded(
        "relaying a duel",
        () -> context.discord().ifPresent(relay -> relay.onDuelStart(text, court)));
  }

  void defeat(Player player, @Nullable Player killer, Duel game) {
    var reason =
        killer == null
            ? ArenaCopy.duelDefeated(player.getName())
            : ArenaCopy.playDefeated(killer.getName());
    if (game.phase() != Duel.Phase.FIGHTING) {
      DuelTexts.info(player, reason);
      return;
    }
    var next =
        game.lives(player.getUniqueId()) > 0
            ? ArenaCopy.playNextLife(game.rules().respawnSeconds())
            : ArenaCopy.playOut();
    title(player, Component.text(reason, NamedTextColor.RED), next, 1);
  }

  void celebrate(Duel game, @Nullable Team winner, boolean timeout) {
    boolean over = game.phase() == Duel.Phase.FINISHED;
    if (over) end = Optional.of(context.time().instant());
    var score = score(game);
    var subtitle =
        timeout
            ? ArenaCopy.duelDraw()
            : ArenaCopy.playResult(
                DuelLobby.teamName(java.util.Objects.requireNonNull(winner)), score);
    each(
        game,
        player -> {
          var side = game.players().get(player.getUniqueId());
          var won = winner != null && side == winner;
          var headline = headline(side, over, won, timeout);
          var color = resultColor(side, won, timeout);
          title(player, Component.text(headline, color), subtitle, over ? 5 : 3);
          effects(player, won);
        });
  }

  private static TextColor resultColor(@Nullable Team side, boolean won, boolean timeout) {
    if (side == null || timeout) return HouseStyle.BRAND;
    return won ? NamedTextColor.GREEN : NamedTextColor.RED;
  }

  private void effects(Player player, boolean won) {
    sound(player, won ? Sound.ENTITY_PLAYER_LEVELUP : Sound.BLOCK_NOTE_BLOCK_BASS, 1);
    if (won) {
      var at = Places.at(player).add(0, 1.5, 0);
      player.getWorld().spawnParticle(Particle.HAPPY_VILLAGER, at, 12, .5, .4, .5, .02);
    }
  }

  private static String headline(@Nullable Team side, boolean over, boolean won, boolean timeout) {
    if (timeout) return ArenaCopy.playDraw();
    if (side == null) return over ? ArenaCopy.playGameOver() : ArenaCopy.playRoundOver();
    if (over) return won ? ArenaCopy.playVictory() : ArenaCopy.playDefeat();
    return won ? ArenaCopy.playRoundWin() : ArenaCopy.playRoundLoss();
  }

  void intermission(Duel game, Instant deadline) {
    long seconds =
        Math.ceilDiv(Duration.between(context.time().instant(), deadline).toMillis(), 1000);
    String line =
        game.phase() == Duel.Phase.FINISHED
            ? ArenaCopy.playReturning(seconds)
            : ArenaCopy.playNext(seconds);
    each(
        game,
        player ->
            context
                .hud()
                .actionBars()
                .show(
                    player,
                    ActionBarChannel.Source.ARENA,
                    Component.text(
                        game.contains(player.getUniqueId()) ? line : ArenaCopy.playViewerExit(line),
                        HouseStyle.BRAND),
                    Duration.ofMillis(500)));
  }

  void finish(Duel game, String message, Optional<String> leader) {
    var began = start;
    start = Optional.empty();
    var elapsed = began.map(time -> Duration.between(time, end.orElseGet(context.time()::instant)));
    end = Optional.empty();
    if (elapsed.isEmpty() || game.rules().visibility() != Duel.Visibility.PUBLIC) return;
    var duration = elapsed.orElseThrow();
    var result =
        game.winner()
            .map(team ->
                ArenaCopy.playResult(
                    team == Team.RED
                        ? ArenaCopy.playRedTeam(roster(team))
                        : ArenaCopy.playBlueTeam(roster(team)),
                    score(game)))
            .orElse(message);
    if (game.winner().filter(team -> game.score(team) < game.rules().wins()).isPresent())
      result = ArenaCopy.playForfeit(result);
    var summary =
        ArenaCopy.playFinal(
            DuelLobby.title(court), result, duration.toMinutes(), duration.toSecondsPart());
    var detail =
        leader
            .map(name -> ArenaCopy.playDetails(summary, ArenaCopy.playLeader(name)))
            .orElse(summary);
    context.guarded(
        "relaying a duel result",
        () -> context.discord().ifPresent(relay -> relay.onDuelResult(detail)));
  }

  private String roster(Team team) {
    return java.util.Objects.requireNonNull(names.get(team));
  }

  private static String score(Duel game) {
    return ArenaCopy.playScore(game.score(Team.RED), game.score(Team.BLUE));
  }

  private void each(Duel game, Consumer<Player> action) {
    for (var id : game.players().keySet()) {
      var player = context.server().getPlayer(id);
      if (player != null && player.isOnline()) action.accept(player);
    }
    matches.spectators().each(game, action);
  }

  static NamedTextColor color(Team team) {
    return team == Team.RED ? NamedTextColor.RED : NamedTextColor.BLUE;
  }

  private static void title(Player player, Component line, String subtitle, long seconds) {
    player.showTitle(
        Title.title(
            line,
            Component.text(subtitle, NamedTextColor.GRAY),
            Title.Times.times(
                Duration.ZERO,
                Duration.ofSeconds(seconds).minusMillis(250),
                Duration.ofMillis(250))));
  }

  private void sound(Player player, Sound sound, float pitch) {
    if (context.hud().sounds(player.getUniqueId()))
      player.playSound(Places.at(player), sound, .6f, pitch);
  }
}
