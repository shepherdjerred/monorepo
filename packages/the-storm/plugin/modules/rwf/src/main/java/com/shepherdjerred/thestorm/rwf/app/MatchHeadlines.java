package com.shepherdjerred.thestorm.rwf.app;

import com.shepherdjerred.thestorm.rwf.domain.RwfCopy;
import com.shepherdjerred.thestorm.rwf.domain.combat.AttackType;
import com.shepherdjerred.thestorm.rwf.domain.combatant.CombatantId;
import com.shepherdjerred.thestorm.rwf.domain.combatant.TeamColor;
import com.shepherdjerred.thestorm.rwf.domain.match.MatchEffect;
import com.shepherdjerred.thestorm.rwf.domain.match.MatchSnapshot;
import com.shepherdjerred.thestorm.rwf.domain.match.Notice;
import com.shepherdjerred.thestorm.rwf.domain.match.NoticeKind;
import com.shepherdjerred.thestorm.rwf.domain.match.Outcome;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import org.jspecify.annotations.Nullable;

/**
 * Picks the human-focused transitions worth announcing outside the game from the {@link
 * MatchEvents} stream: a lobby a human opens, a match with humans starting or finishing, human
 * kills/deaths, 3+ killstreaks, human bomb/nuke plays, and human last-man-standing moments.
 * Bots-only showcases and bot-only plays stay silent. Main thread only, like the stream it reads.
 */
public final class MatchHeadlines {

  static final int MIN_STREAK = 3;

  private Optional<UUID> matchId = Optional.empty();
  private MatchSnapshot.PhaseKind phase = MatchSnapshot.PhaseKind.LOBBY;
  private int humans;
  private Optional<Instant> liveSince = Optional.empty();
  private final Map<CombatantId, String> knownNames = new HashMap<>();
  private final Map<CombatantId, Integer> humanStreaks = new HashMap<>();
  private final Set<String> humanArmedBombs = new HashSet<>();

  /** What, if anything, {@code notification} is worth announcing, in order. */
  public List<Headline> accept(MatchNotification notification) {
    var after = notification.after();
    syncMatch(after);
    var present = humansIn(after);
    var out = new ArrayList<Headline>();
    collectPreGame(after, present, out);
    if (phase == MatchSnapshot.PhaseKind.LIVE || after.phase() == MatchSnapshot.PhaseKind.LIVE) {
      collectLiveEvents(notification, out);
    }
    collectFinished(after, present, out);
    phase = after.phase();
    humans = present.size();
    return List.copyOf(out);
  }

  private void syncMatch(MatchSnapshot after) {
    if (matchId.filter(after.matchId()::equals).isEmpty()
        || after.phase() == MatchSnapshot.PhaseKind.RESETTING) {
      knownNames.clear();
      humanStreaks.clear();
      humanArmedBombs.clear();
      matchId = Optional.of(after.matchId());
    }
    for (var view : after.combatants()) {
      knownNames.put(view.id(), view.name());
    }
  }

  private void collectPreGame(
      MatchSnapshot after, List<MatchSnapshot.CombatantView> present, List<Headline> out) {
    if (humans == 0 && !present.isEmpty() && preGame(after.phase())) {
      out.add(new Headline.LobbyOpened(present.getFirst().name()));
    }
    if (phase != MatchSnapshot.PhaseKind.LIVE && after.phase() == MatchSnapshot.PhaseKind.LIVE) {
      liveSince = Optional.of(after.now());
      if (!present.isEmpty() && after.mapId().isPresent()) {
        out.add(
            new Headline.Started(
                after.mapId().orElseThrow(),
                present.stream().map(MatchSnapshot.CombatantView::name).toList()));
      }
    }
  }

  private void collectLiveEvents(MatchNotification notification, List<Headline> out) {
    collectBombs(notification, out);
    collectDeaths(notification, out);
    collectKillstreaks(notification, out);
    collectLastManStanding(notification, out);
  }

  private void collectBombs(MatchNotification notification, List<Headline> out) {
    var after = notification.after();
    var participants =
        new BombParticipants(
            humanStatNames(notification.effects(), "Armed", after),
            humanStatNames(notification.effects(), "Defused", after));
    @Nullable PendingExplosion explosion = null;
    for (var effect : notification.effects()) {
      switch (effect) {
        case MatchEffect.BombArmed(var bombId) -> {
          if (!participants.armers().isEmpty()) {
            humanArmedBombs.add(bombId);
          }
        }
        case MatchEffect.BombRestored(var bombId) -> humanArmedBombs.remove(bombId);
        case MatchEffect.Explode(var bombId, var _) -> {
          flushExplosion(explosion, out);
          explosion = new PendingExplosion(humanArmedBombs.remove(bombId));
        }
        case MatchEffect.BombRemoved(var bombId) -> humanArmedBombs.remove(bombId);
        case MatchEffect.Death(var victim, var attribution) -> {
          if (explosion != null
              && victim instanceof CombatantId.Human
              && attribution.cause().equals(AttackType.BOMB_EXPLODE)) {
            explosion.humanKilled = true;
          }
        }
        case MatchEffect.Announce(var notice) ->
            handleBombNotice(notice, participants, explosion, out);
        default -> {}
      }
    }
    flushExplosion(explosion, out);
  }

  private static void handleBombNotice(
      Notice notice,
      BombParticipants participants,
      @Nullable PendingExplosion explosion,
      List<Headline> out) {
    switch (notice.kind()) {
      case BOMB_ARMED, NUKE_ARMED -> {
        if (!participants.armers().isEmpty()) {
          out.add(
              new Headline.BombArmed(
                  participants.armers(),
                  Optional.ofNullable(notice.values().get("owner")),
                  notice.kind() == NoticeKind.NUKE_ARMED));
        }
      }
      case BOMB_DEFUSED, NUKE_DEFUSED -> {
        if (!participants.defusers().isEmpty()) {
          out.add(
              new Headline.BombDefused(
                  participants.defusers(),
                  Optional.ofNullable(notice.values().get("owner")),
                  notice.kind() == NoticeKind.NUKE_DEFUSED));
        }
      }
      case BOMB_EXPLODED, NUKE_EXPLODED -> {
        if (explosion != null) {
          explosion.team = notice.values().get("team");
          explosion.nuke = notice.kind() == NoticeKind.NUKE_EXPLODED;
        }
      }
      default -> {}
    }
  }

  private static void flushExplosion(@Nullable PendingExplosion explosion, List<Headline> out) {
    if (explosion != null
        && explosion.team != null
        && (explosion.humanArmed || explosion.humanKilled)) {
      out.add(new Headline.BombExploded(explosion.team, explosion.nuke));
    }
  }

  private List<String> humanStatNames(List<MatchEffect> effects, String stat, MatchSnapshot after) {
    var names = new ArrayList<String>();
    for (var effect : effects) {
      if (effect instanceof MatchEffect.RecordStat(var id, var recorded)
          && id instanceof CombatantId.Human
          && stat.equals(recorded)) {
        names.add(nameOf(after, id));
      }
    }
    return List.copyOf(names);
  }

  private void collectDeaths(MatchNotification notification, List<Headline> out) {
    var after = notification.after();
    for (var effect : notification.effects()) {
      if (!(effect instanceof MatchEffect.Death(var victim, var attribution))) {
        continue;
      }
      var cause = attribution.cause();
      if (cause.equals(AttackType.QUIT) || cause.equals(AttackType.BOMB_EXPLODE)) {
        continue;
      }
      var killer = attribution.killer();
      var humanInvolved =
          victim instanceof CombatantId.Human
              || killer.filter(CombatantId.Human.class::isInstance).isPresent();
      if (humanInvolved) {
        out.add(
            new Headline.Death(
                cause.deathMessage(), nameOf(after, victim), killer.map(id -> nameOf(after, id))));
      }
    }
  }

  private void collectKillstreaks(MatchNotification notification, List<Headline> out) {
    var rewards = new HashMap<CombatantId, String>();
    for (var effect : notification.effects()) {
      if (effect instanceof MatchEffect.KillstreakEarned(var id, var earned)
          && id instanceof CombatantId.Human
          && earned.kills() >= MIN_STREAK) {
        rewards.put(id, earned.streak().title());
      }
    }
    for (var view : notification.after().combatants()) {
      if (!(view.id() instanceof CombatantId.Human)) {
        continue;
      }
      var current = view.score().streak();
      var previous = humanStreaks.getOrDefault(view.id(), 0);
      humanStreaks.put(view.id(), current);
      if (current >= MIN_STREAK && current > previous) {
        out.add(
            new Headline.Killstreak(
                view.name(), current, Optional.ofNullable(rewards.get(view.id()))));
      }
    }
  }

  private static void collectLastManStanding(MatchNotification notification, List<Headline> out) {
    var after = notification.after();
    for (var effect : notification.effects()) {
      if (!(effect instanceof MatchEffect.Announce(var notice))
          || notice.kind() != NoticeKind.LAST_MAN_STANDING) {
        continue;
      }
      var player = notice.values().get("player");
      var team = notice.values().get("team");
      if (player != null && team != null && isHumanOnTeam(after, player, team)) {
        out.add(new Headline.LastManStanding(player, team));
      }
    }
  }

  private static boolean isHumanOnTeam(MatchSnapshot after, String player, String team) {
    return after.combatants().stream()
        .anyMatch(view ->
            view.id() instanceof CombatantId.Human
                && view.name().equals(player)
                && view.team().map(TeamColor::displayName).filter(team::equals).isPresent());
  }

  private void collectFinished(
      MatchSnapshot after, List<MatchSnapshot.CombatantView> present, List<Headline> out) {
    if (phase != MatchSnapshot.PhaseKind.ENDED && after.phase() == MatchSnapshot.PhaseKind.ENDED) {
      finished(after, present).ifPresent(out::add);
    }
  }

  private Optional<Headline> finished(
      MatchSnapshot after, List<MatchSnapshot.CombatantView> present) {
    var started = liveSince;
    liveSince = Optional.empty();
    if (present.isEmpty() || started.isEmpty() || after.mapId().isEmpty()) {
      return Optional.empty();
    }
    var outcome = after.outcome().orElseThrow();
    if (outcome instanceof Outcome.Stopped) {
      return Optional.empty();
    }
    var winner = outcome.winner();
    var winners =
        present.stream()
            .filter(view -> winner.isPresent() && view.team().equals(winner))
            .map(MatchSnapshot.CombatantView::name)
            .toList();
    return Optional.of(
        new Headline.Finished(
            after.mapId().orElseThrow(),
            winner,
            winners,
            present.stream().map(MatchSnapshot.CombatantView::name).toList(),
            Duration.between(started.orElseThrow(), after.now()),
            present.stream().map(view -> view.id().uuid()).toList()));
  }

  private String nameOf(MatchSnapshot after, CombatantId id) {
    return after
        .combatant(id)
        .map(MatchSnapshot.CombatantView::name)
        .orElseGet(() -> knownNames.getOrDefault(id, "?"));
  }

  /** What the match is doing, for a status line; empty when no human is in it. */
  public static Optional<String> activity(MatchSnapshot snapshot) {
    var humans = humansIn(snapshot).size();
    if (humans == 0) {
      return Optional.empty();
    }
    return switch (snapshot.phase()) {
      case LIVE -> Optional.of(RwfCopy.discordActivityLive(humans));
      case LOBBY, COUNTDOWN -> Optional.of(RwfCopy.discordActivityLobby(humans));
      case PREPARING, PREVIEW, FREEZE -> Optional.of(RwfCopy.discordActivityStarting(humans));
      case ENDED, RESETTING -> Optional.empty();
    };
  }

  private static List<MatchSnapshot.CombatantView> humansIn(MatchSnapshot snapshot) {
    return snapshot.combatants().stream()
        .filter(view -> view.id() instanceof CombatantId.Human)
        .toList();
  }

  private static boolean preGame(MatchSnapshot.PhaseKind phase) {
    return phase == MatchSnapshot.PhaseKind.LOBBY || phase == MatchSnapshot.PhaseKind.COUNTDOWN;
  }

  private record BombParticipants(List<String> armers, List<String> defusers) {}

  private static final class PendingExplosion {
    private final boolean humanArmed;
    private boolean humanKilled;
    private @Nullable String team;
    private boolean nuke;

    private PendingExplosion(boolean humanArmed) {
      this.humanArmed = humanArmed;
    }
  }

  /** Something worth announcing. */
  public sealed interface Headline {

    /**
     * A human joined an empty lobby.
     *
     * @param player who opened it
     */
    record LobbyOpened(String player) implements Headline {}

    /**
     * A match with at least one human went live.
     *
     * @param mapId the map
     * @param players every human in the match
     */
    record Started(String mapId, List<String> players) implements Headline {

      public Started {
        players = List.copyOf(players);
      }
    }

    /**
     * A death where a human was the victim or the killer.
     *
     * @param template the attack type's death message template
     * @param victim who died
     * @param killer who killed them, if anyone
     */
    record Death(String template, String victim, Optional<String> killer) implements Headline {}

    /**
     * A human reached a whole killstreak step of 3 or higher.
     *
     * @param player who reached the streak
     * @param kills the whole killstreak count
     * @param reward the killstreak reward title earned at this step, if any
     */
    record Killstreak(String player, int kills, Optional<String> reward) implements Headline {}

    /**
     * One or more humans armed a bomb or nuke.
     *
     * @param players the human armers
     * @param owner the bomb's owning team display name; empty for a nuke
     * @param nuke whether it is a nuke
     */
    record BombArmed(List<String> players, Optional<String> owner, boolean nuke)
        implements Headline {

      public BombArmed {
        players = List.copyOf(players);
      }
    }

    /**
     * One or more humans defused a bomb or nuke.
     *
     * @param players the human defusers
     * @param owner the nuke's owning team display name; empty for a team's own bomb
     * @param nuke whether it is a nuke
     */
    record BombDefused(List<String> players, Optional<String> owner, boolean nuke)
        implements Headline {

      public BombDefused {
        players = List.copyOf(players);
      }
    }

    /**
     * A human-armed bomb or nuke exploded, or a bomb/nuke explosion killed a human.
     *
     * @param team the team display name on the announcement
     * @param nuke whether it is a nuke
     */
    record BombExploded(String team, boolean nuke) implements Headline {}

    /**
     * A human is the last surviving combatant on their team.
     *
     * @param player who is last man standing
     * @param team their team display name
     */
    record LastManStanding(String player, String team) implements Headline {}

    /**
     * A match humans played to a winner or a draw. Stopped matches are not announced.
     *
     * @param mapId the map
     * @param winner the winning team; empty for a draw
     * @param winners the humans on the winning team
     * @param players every human in the match at the end
     * @param length how long it was live
     * @param humans every human in the match at the end
     */
    record Finished(
        String mapId,
        Optional<TeamColor> winner,
        List<String> winners,
        List<String> players,
        Duration length,
        List<UUID> humans)
        implements Headline {

      public Finished {
        winners = List.copyOf(winners);
        players = List.copyOf(players);
        humans = List.copyOf(humans);
      }
    }
  }
}
