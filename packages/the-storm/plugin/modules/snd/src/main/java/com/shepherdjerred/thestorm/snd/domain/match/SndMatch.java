// Ported from libraryaddict's Red Warfare
// (redwarfare-arcade/src/me/libraryaddict/arcade/game/searchanddestroy/SearchAndDestroy.java);
// see packages/the-storm/NOTICE.
package com.shepherdjerred.thestorm.snd.domain.match;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.snd.domain.ability.Abilities;
import com.shepherdjerred.thestorm.snd.domain.bomb.Bomb;
import com.shepherdjerred.thestorm.snd.domain.combat.DamageLog;
import com.shepherdjerred.thestorm.snd.domain.combatant.CombatantId;
import com.shepherdjerred.thestorm.snd.domain.combatant.TeamColor;
import com.shepherdjerred.thestorm.snd.domain.map.MapDefinition;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.SplittableRandom;
import java.util.UUID;
import java.util.random.RandomGenerator;
import java.util.stream.Collectors;

/**
 * One Search and Destroy match: an immutable state and its transitions. Each event gives the next
 * state and the effects the server must carry out, or the reason the request is refused. Time and
 * world facts arrive with the events and randomness comes from the seed, so the rules are
 * deterministic and a match can be replayed.
 *
 * <p>The flow is lobby (join, pick a kit, vote for a map) → countdown (the vote closes and the
 * chosen map loads) → preparing (only while the map is still loading) → preview (fly over the map)
 * → freeze (teams, kits and spawns dealt) → live (one life each; arm the enemy's bombs, defuse your
 * own, survive the poison) → ended → resetting → lobby, with the humans carried into the next
 * match.
 *
 * @param settings the fixed rules
 * @param matchId this match
 * @param seed the match's randomness: the night roll, the vote's tie-break, team tie-breaks and
 *     poison rolls
 * @param phase where the match is
 * @param map the chosen map, once it is ready
 * @param members everyone in the match, in join order
 * @param departed combatants who left after the match went live, kept for rewards
 * @param bombs the map's bombs once live
 * @param damage every living combatant's recent damage, for kills and assists
 * @param pinned teams an operator assigned members to before the teams are dealt
 * @param abilities every kit ability's state once live
 * @param friends who each member was friends with when they joined, for dealing friends onto one
 *     team
 */
public record SndMatch(
    MatchSettings settings,
    UUID matchId,
    long seed,
    Phase phase,
    Optional<MapDefinition> map,
    List<Combatant> members,
    List<Combatant> departed,
    List<Bomb> bombs,
    DamageLog damage,
    Map<CombatantId, TeamColor> pinned,
    Abilities abilities,
    Map<CombatantId, Set<CombatantId>> friends) {

  public SndMatch {
    members = List.copyOf(members);
    departed = List.copyOf(departed);
    bombs = List.copyOf(bombs);
    pinned = Map.copyOf(pinned);
    friends = Map.copyOf(friends);
  }

  /** An empty lobby. */
  public static SndMatch open(MatchSettings settings, UUID matchId, long seed) {
    return new SndMatch(
        settings,
        matchId,
        seed,
        Phase.Lobby.EMPTY,
        Optional.empty(),
        List.of(),
        List.of(),
        List.of(),
        DamageLog.EMPTY,
        Map.of(),
        Abilities.NONE,
        Map.of());
  }

  /**
   * The next match in the lobby this one reset to, with the members it carried over. Their kits
   * stay picked and their belongings stay held; the vote opens afresh.
   */
  public SndMatch successor(
      MatchSettings nextSettings, UUID nextMatchId, long nextSeed, Instant now) {
    if (!(phase instanceof Phase.Lobby)) {
      throw new IllegalStateException("only a reset lobby has a successor: " + phase);
    }
    var carried = members.stream().map(member -> member.carried(now)).toList();
    return new SndMatch(
        nextSettings,
        nextMatchId,
        nextSeed,
        carried.isEmpty() ? Phase.Lobby.EMPTY : new Phase.Lobby(Optional.of(now), Ballot.NONE),
        Optional.empty(),
        carried,
        List.of(),
        List.of(),
        DamageLog.EMPTY,
        Map.of(),
        Abilities.NONE,
        carriedFriends(carried));
  }

  private Map<CombatantId, Set<CombatantId>> carriedFriends(List<Combatant> carried) {
    var ids = carried.stream().map(Combatant::id).collect(Collectors.toUnmodifiableSet());
    return friends.entrySet().stream()
        .filter(entry -> ids.contains(entry.getKey()))
        .collect(Collectors.toUnmodifiableMap(Map.Entry::getKey, Map.Entry::getValue));
  }

  /** Applies {@code event}. */
  public Result<Step, MatchError> on(MatchEvent event) {
    var draft = new Draft(this);
    Optional<MatchError> refusal =
        switch (event) {
          case MatchEvent.Join join -> Roster.join(draft, join);
          case MatchEvent.Leave leave -> Roster.leave(draft, leave.id(), leave.now());
          case MatchEvent.Rejoin rejoin -> Roster.rejoin(draft, rejoin.id());
          case MatchEvent.Disconnect disconnect -> {
            Roster.disconnect(draft, disconnect.id(), disconnect.now());
            yield Optional.empty();
          }
          case MatchEvent.PickKit pick ->
              Roster.pickKit(draft, pick.id(), pick.kitId(), Optional.of(pick.access()));
          case MatchEvent.PickStreaks pick -> Roster.pickStreaks(draft, pick);
          case MatchEvent.ForceKit force ->
              Roster.pickKit(draft, force.id(), force.kitId(), Optional.empty());
          case MatchEvent.BallotOpened opened ->
              Voting.opened(draft, opened.candidates(), opened.visitLength());
          case MatchEvent.CandidatesReady ready ->
              Voting.visitsReady(draft, ready.mapIds(), ready.now());
          case MatchEvent.Vote vote -> Voting.cast(draft, vote.id(), vote.mapId());
          case MatchEvent.CloseVote _ -> Voting.closeVote(draft);
          case MatchEvent.SetMap set -> Voting.set(draft, set.candidate());
          case MatchEvent.MapReady ready -> Flow.mapReady(draft, ready.map(), ready.now());
          case MatchEvent.MapFailed failed -> Voting.failed(draft, failed.mapId());
          case MatchEvent.MapQuarantined quarantined ->
              Voting.quarantined(draft, quarantined.mapId());
          case MatchEvent.Tick tick -> {
            Flow.tick(draft, tick);
            yield Optional.empty();
          }
          case MatchEvent.ForceStart start -> Flow.forceStart(draft, start.now());
          case MatchEvent.Skip skip -> Flow.skip(draft, skip.now());
          case MatchEvent.Extend extend -> Flow.extend(draft, extend.by());
          case MatchEvent.AssignTeam assign -> Roster.assignTeam(draft, assign.id(), assign.team());
          case MatchEvent.Stop _ -> Flow.stop(draft);
          case MatchEvent.Damaged damaged -> {
            Standings.damaged(draft, damaged);
            yield Optional.empty();
          }
          case MatchEvent.Died died -> {
            Standings.died(draft, died);
            yield Optional.empty();
          }
          case MatchEvent.BombClicked click -> Bombs.click(draft, click);
          case MatchEvent.BombHeld held -> Bombs.hold(draft, held);
          case MatchEvent.LookedAround looked -> {
            Standings.lookedAround(draft, looked.id());
            yield Optional.empty();
          }
          case MatchEvent.ResetDone _ -> Flow.resetDone(draft);
          case MatchEvent.Ability ability -> Kits.act(draft, ability);
          case MatchEvent.Online online -> {
            Kits.online(draft, online.players());
            yield Optional.empty();
          }
        };
    return refusal
        .<Result<Step, MatchError>>map(Result::err)
        .orElseGet(() -> Result.ok(draft.step()));
  }

  public Optional<Combatant> member(CombatantId id) {
    return members.stream().filter(member -> member.id().equals(id)).findFirst();
  }

  public Optional<Bomb> bomb(String bombId) {
    return bombs.stream().filter(bomb -> bomb.id().equals(bombId)).findFirst();
  }

  /** The match's randomness at {@code now}, derived from the seed so replays agree. */
  public RandomGenerator random(Instant now) {
    return new SplittableRandom(seed ^ now.toEpochMilli());
  }

  /** The map vote, while the lobby and the countdown run. */
  public Optional<Ballot> ballot() {
    return phase.vote();
  }

  /** Whether this match is played at night: one in {@link Flow#NIGHT_ODDS}, from the seed. */
  public boolean night() {
    return Flow.night(seed);
  }

  /** Fixed world time at the start, also used to settle a seeded showcase before combat. */
  public long startingWorldTime() {
    return Flow.startingWorldTime(seed);
  }

  /** The same lobby under {@code next} rules; only a lobby with no vote open yet may change. */
  public SndMatch withSettings(MatchSettings next) {
    if (!(phase instanceof Phase.Lobby lobby) || lobby.ballot().opened()) {
      throw new IllegalStateException("only a lobby with no vote open changes its rules");
    }
    return new SndMatch(
        next, matchId, seed, phase, map, members, departed, bombs, damage, pinned, abilities,
        friends);
  }

  /** Reconfigures only an empty lobby, preserving its identity, map, ballot and rules. */
  public SndMatch reseedEmptyLobby(long nextSeed) {
    if (!(phase instanceof Phase.Lobby) || !members.isEmpty()) {
      throw new IllegalStateException("Only an empty lobby can be reseeded.");
    }
    return new SndMatch(
        settings, matchId, nextSeed, phase, map, members, departed, bombs, damage, pinned,
        abilities, friends);
  }

  /**
   * A transition's outcome.
   *
   * @param match the match afterwards
   * @param effects what the server must do, in order
   */
  public record Step(SndMatch match, List<MatchEffect> effects) {

    public Step {
      effects = List.copyOf(effects);
    }
  }
}
