package com.shepherdjerred.thestorm.sndbots.adapter.paper;

import com.shepherdjerred.thestorm.snd.app.BotActions;
import com.shepherdjerred.thestorm.snd.app.MatchEvents;
import com.shepherdjerred.thestorm.snd.app.MatchNotification;
import com.shepherdjerred.thestorm.snd.app.view.MatchState;
import com.shepherdjerred.thestorm.snd.app.view.Transition;
import com.shepherdjerred.thestorm.sndbots.adapter.record.GzipTraceFiles;
import com.shepherdjerred.thestorm.sndbots.app.BotProfile;
import com.shepherdjerred.thestorm.sndbots.app.CheatPlan;
import com.shepherdjerred.thestorm.sndbots.app.MatchSettlement;
import com.shepherdjerred.thestorm.sndbots.app.NavCatalog;
import com.shepherdjerred.thestorm.sndbots.app.PersonalityStats;
import com.shepherdjerred.thestorm.sndbots.app.PersonalityStatsStore;
import com.shepherdjerred.thestorm.sndbots.app.StatsCache;
import com.shepherdjerred.thestorm.sndbots.app.ThinkLoop;
import com.shepherdjerred.thestorm.sndbots.domain.difficulty.LeverCurves;
import com.shepherdjerred.thestorm.sndbots.domain.director.Rating;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Facing;
import com.shepherdjerred.thestorm.sndbots.domain.world.CombatantId;
import com.shepherdjerred.thestorm.sndbots.domain.world.TeamId;
import java.time.InstantSource;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.function.Consumer;
import net.kyori.adventure.text.logger.slf4j.ComponentLogger;
import org.bukkit.Location;
import org.bukkit.World;
import org.jspecify.annotations.Nullable;

/**
 * Listens to rwf's match transitions and keeps the bots in step: confirms the map's nav artifact
 * when a map is chosen, picks each bot's kit when it joins, starts the think loop with every bot's
 * profile when the match goes live, bumps a bot's life epoch when it dies, is teleported, spectates
 * or rewinds, tallies kills, deaths, plants and defuses, and settles the personality records and
 * the trace file when the match ends. Main thread only.
 */
public final class MatchBridge implements Consumer<MatchNotification> {

  private final Parts parts;
  private MatchEvents.@Nullable Subscription subscription;
  private boolean live;
  private CheatPlan cheating = CheatPlan.NONE;
  private Map<UUID, TeamId> humanTeams = Map.of();

  /**
   * What the bridge works with.
   *
   * @param roster the bots
   * @param loop the think loop
   * @param actions the rules' actions, for kit picks
   * @param nav the nav artifacts
   * @param stats the cached records and their store
   * @param store where records are written
   * @param traces the trace files, when enabled
   * @param world the match world
   * @param stimuli where fuse clicks are reported
   * @param time the clock
   * @param logger the module logger
   * @param lobby plans each bot's kits in the lobby
   * @param cheats the cheating bots' stat buffs
   */
  public record Parts(
      Roster roster,
      ThinkLoop loop,
      BotActions actions,
      NavCatalog nav,
      StatsCache stats,
      PersonalityStatsStore store,
      Optional<GzipTraceFiles> traces,
      World world,
      StimulusCollector stimuli,
      InstantSource time,
      ComponentLogger logger,
      LobbyTicker lobby,
      com.shepherdjerred.thestorm.sndbots.app.learning.MatchLearning learning,
      com.shepherdjerred.thestorm.snd.app.MatchView view,
      com.shepherdjerred.thestorm.snd.app.MatchSummons summons,
      com.shepherdjerred.thestorm.snd.app.NameTags nameTags,
      com.shepherdjerred.thestorm.snd.app.MatchCrates crates,
      BondRuntime bonds,
      CheatRuntime cheats) {}

  public MatchBridge(Parts parts) {
    this.parts = parts;
  }

  public void subscribe(MatchEvents events) {
    subscription = events.subscribe(this);
  }

  public void close() {
    var current = subscription;
    if (current != null) {
      current.close();
      subscription = null;
    }
  }

  @Override
  public void accept(MatchNotification notification) {
    var transition = Transition.of(notification);
    change(transition.change(), transition.after());
    for (var effect : transition.effects()) {
      effect(effect, transition.after());
    }
    phase(transition.after());
  }

  private void change(Transition.Change change, MatchState after) {
    switch (change) {
      case Transition.Change.MapReady chosen ->
          parts
              .nav()
              .confirm(chosen.mapId(), chosen.blocksSha256())
              .ifPresent(problem ->
                  parts
                      .logger()
                      .error("sndbots: map {} runs humans-only: {}", chosen.mapId(), problem));
      case Transition.Change.Joined joined -> joined(joined.uuid(), after);
      case Transition.Change.Died died -> died(died);
      case Transition.Change.BombClicked click -> clicked(click, after);
      case Transition.Change.Left left ->
          parts
              .roster()
              .bot(left.uuid())
              .flatMap(BotBody::profile)
              .ifPresent(p -> parts.loop().unregister(p.id()));
      case Transition.Change.Damaged damaged ->
          parts.bonds().onDamaged(damaged.victim(), damaged.attacker());
      case Transition.Change.KitPicked _,
          Transition.Change.Rejoined _,
          Transition.Change.Ticked _,
          Transition.Change.ForceStarted _,
          Transition.Change.Stopped _,
          Transition.Change.Reset _,
          Transition.Change.LookedAround _,
          Transition.Change.KitActed _,
          Transition.Change.MapFailed _,
          Transition.Change.BallotOpened _,
          Transition.Change.Voted _,
          Transition.Change.Operated _ -> {}
    }
  }

  /** A bot walked into the lobby: it picks the first kit of its lobby plan. */
  private void joined(UUID uuid, MatchState after) {
    parts
        .roster()
        .bot(uuid)
        .ifPresent(bot -> {
          var kit =
              parts.roster().harness().controlled(after.matchId())
                  ? "trooper"
                  : parts.lobby().arrived(bot, after);
          parts
              .actions()
              .pickKit(uuid, kit)
              .ifPresent(refusal ->
                  parts
                      .logger()
                      .warn("sndbots: {} could not pick kit {}: {}", bot.name(), kit, refusal));
          parts.bonds().onLobbyJoined(uuid, after);
        });
  }

  /**
   * The rules killed {@code victim} (a bomb): no world death event will count it, so the death is
   * tallied here.
   */
  private void killed(UUID victim) {
    var bot = parts.roster().bot(victim);
    if (bot.isEmpty()) {
      bump(victim);
      return;
    }
    bot.orElseThrow().tally(bot.orElseThrow().tally().death());
    newLife(bot.orElseThrow());
  }

  private void died(Transition.Change.Died died) {
    parts
        .roster()
        .bot(died.victim())
        .ifPresent(bot -> {
          bot.tally(bot.tally().death());
          newLife(bot);
        });
    died.killer()
        .flatMap(parts.roster()::bot)
        .ifPresent(killer -> killer.tally(killer.tally().kill()));
    parts.bonds().onDied(died.victim(), died.killer());
  }

  private void clicked(Transition.Change.BombClicked click, MatchState after) {
    parts.bonds().onBombClicked(click.uuid(), click.bombId());
    after
        .bomb(click.bombId())
        .ifPresent(bomb ->
            parts
                .stimuli()
                .fuseClicked(
                    click.uuid(),
                    new Location(parts.world(), bomb.x() + 0.5, bomb.y() + 0.5, bomb.z() + 0.5)));
  }

  private void effect(Transition.Effect effect, MatchState after) {
    switch (effect) {
      case Transition.Effect.Teleported teleported -> bump(teleported.uuid());
      case Transition.Effect.Spectating spectating -> bump(spectating.uuid());
      case Transition.Effect.Restored restored ->
          parts
              .roster()
              .bot(restored.uuid())
              .flatMap(BotBody::profile)
              .ifPresent(profile -> parts.loop().unregister(profile.id()));
      case Transition.Effect.StatRecorded stat -> stat(stat, after);
      case Transition.Effect.Killed killed -> killed.victims().forEach(this::killed);
      case Transition.Effect.Equipped _,
          Transition.Effect.Frozen _,
          Transition.Effect.Unfrozen _ -> {}
    }
  }

  private void stat(Transition.Effect.StatRecorded stat, MatchState after) {
    switch (stat.stat()) {
      case "Armed" -> {
        parts.roster().bot(stat.uuid()).ifPresent(bot -> bot.tally(bot.tally().plant()));
        parts.bonds().onObjectiveCompleted(stat.uuid(), true, after);
      }
      case "Defused" -> {
        parts.roster().bot(stat.uuid()).ifPresent(bot -> bot.tally(bot.tally().defuse()));
        parts.bonds().onObjectiveCompleted(stat.uuid(), false, after);
      }
      default -> {}
    }
  }

  private void bump(UUID uuid) {
    parts.roster().bot(uuid).ifPresent(this::newLife);
  }

  /** The bot's body is somewhere new: the think loop and the reflex start a new life. */
  public void newLife(BotBody bot) {
    bot.profile().ifPresent(profile -> parts.loop().bumpEpoch(profile.id()));
    var facing =
        parts
            .roster()
            .bodies()
            .entity(bot.uuid())
            .map(Places::at)
            .map(at -> new Facing(at.getYaw(), Math.clamp(at.getPitch(), -90, 90)))
            .orElse(Facing.SOUTH);
    bot.newLife(facing);
  }

  /** A bot's Rewind landed: its body moved without a match effect. */
  public void rewound(BotBody bot) {
    newLife(bot);
  }

  /** The phase moved: start the match's session when it goes live, settle it when it ends. */
  private void phase(MatchState after) {
    var nowLive = after.phase() == MatchState.Phase.LIVE;
    if (nowLive && !live) {
      live = true;
      wentLive(after);
    } else if (!nowLive && live) {
      live = false;
      ended(after);
    }
  }

  private void wentLive(MatchState after) {
    var mapId = after.mapId().orElseThrow(() -> new IllegalStateException("live without a map"));
    var ours = parts.roster().live();
    if (ours.isEmpty()) {
      return;
    }
    var nav = parts.nav().forMap(mapId);
    if (nav.isEmpty()) {
      throw new IllegalStateException("bots were drafted for " + mapId + " without a nav artifact");
    }
    var seed =
        parts
            .roster()
            .harness()
            .seed(after.matchId())
            .orElseGet(() -> parts.roster().experience(after.matchId()).seed());
    var ids = new IdMap();
    var capture =
        new SnapshotCapture(
            ids,
            parts.roster()::anyEntity,
            new SnapshotCapture.Sources(
                parts.stimuli(), parts.summons(), parts.nameTags(), parts.crates()),
            new SnapshotCapture.Capabilities(parts.view()::noFallUntil, parts.time()));
    parts
        .roster()
        .session(new MatchSession(after.matchId(), seed, nav.orElseThrow(), ids, capture));
    parts.loop().beginMatch(seed, nav.orElseThrow());
    cheating = plan(after);
    parts.loop().unhelped(cheating.unhelped());
    var buffed = new HashSet<UUID>();
    var slot = 0;
    for (var bot : ours) {
      var fighter = after.combatant(bot.uuid());
      if (fighter.isEmpty() || fighter.orElseThrow().team().isEmpty()) {
        continue;
      }
      var profile = profile(bot, fighter.orElseThrow(), ids, slot++);
      bot.profile(profile, ThinkLoop.seed(seed, profile.id().value(), 0));
      parts.loop().register(profile);
      if (cheating.buffed(profile.team())) buffed.add(bot.uuid());
    }
    parts.cheats().beginMatch(buffed);
    parts.bonds().beginMatch(after, ids, cheating.helpersOff());
    if (!parts.roster().harness().active(after.matchId()))
      parts
          .learning()
          .begin(
              new com.shepherdjerred.thestorm.sndbots.app.learning.LearningGate.Context(
                  after.matchId(), mapId, parts.world().getName(), seed));
    parts
        .traces()
        .ifPresent(traces -> logFailure(traces.begin(after.matchId()), "open the trace file"));
    parts.logger().info("sndbots: {} bots thinking in match {}", ours.size(), after.matchId());
  }

  /**
   * Who cheats this match, from the cheats frozen with the draft and who is on which team; keeps
   * the humans' teams for the wallhacks.
   */
  private CheatPlan plan(MatchState after) {
    var teams = new HashSet<TeamId>();
    var humans = new HashMap<UUID, TeamId>();
    for (var fighter : after.combatants()) {
      if (fighter.team().isEmpty()) continue;
      var team = IdMap.team(fighter.team().orElseThrow());
      teams.add(team);
      if (!fighter.bot()) humans.put(fighter.uuid(), team);
    }
    humanTeams = Map.copyOf(humans);
    return CheatPlan.of(parts.roster().cheats(after.matchId()), teams, Set.copyOf(humans.values()));
  }

  /**
   * A drafted bot plays a kit from the draft, which names known kits only; an operator may still
   * put a bot on a kit bots do not know, which {@code kit} reads from what its body shows. A
   * cheating bot's levers pass the human-like range, and its wallhacks reveal the enemy humans.
   */
  private BotProfile profile(BotBody bot, MatchState.Fighter fighter, IdMap ids, int slot) {
    var kit = SnapshotCapture.kitOf(fighter, parts.roster().bodies().entity(bot.uuid()));
    var team = IdMap.team(fighter.team().orElseThrow());
    var levers = bot.drafted().levers();
    return new BotProfile(
        ids.combatant(bot.uuid()),
        slot,
        bot.personalityId(),
        team,
        kit,
        cheating.superhuman(team) ? LeverCurves.cheating(levers) : levers,
        bot.drafted().style(),
        bot.drafted().personality().roles(),
        bot.drafted().personality().archetype(),
        bot.drafted().personality().quirks(),
        cheating.wallhacks(team) ? enemyHumans(team, ids) : Set.of());
  }

  /** The humans who went live on a team other than {@code team}. */
  private Set<CombatantId> enemyHumans(TeamId team, IdMap ids) {
    var out = new HashSet<CombatantId>();
    humanTeams.forEach((uuid, theirs) -> {
      if (!theirs.equals(team)) out.add(ids.combatant(uuid));
    });
    return out;
  }

  private void ended(MatchState after) {
    // A match won or lost with bot cheats says nothing about the personalities' fair skill.
    var shouldSettle =
        after.phase() == MatchState.Phase.ENDED
            && !parts.roster().harness().controlled(after.matchId())
            && cheating.cheating().isEmpty();
    var bonded =
        after.phase() == MatchState.Phase.ENDED
            && !parts.roster().harness().controlled(after.matchId());
    cheating = CheatPlan.NONE;
    humanTeams = Map.of();
    parts.cheats().endMatch();
    parts.bonds().endMatch(after, bonded);
    parts.learning().end();
    parts.loop().endMatch();
    parts.roster().session(null);
    parts.traces().ifPresent(traces -> logFailure(traces.end(), "close the trace file"));
    if (shouldSettle) {
      settle(after);
    }
  }

  /** Every team's members through one rating update; stopped matches rate nobody. */
  private void settle(MatchState after) {
    var now = parts.time().instant();
    var teams = new LinkedHashMap<TeamId, List<MatchSettlement.Member>>();
    var records = new java.util.HashMap<String, PersonalityStats>();
    for (var fighter : after.combatants()) {
      var team = fighter.team();
      if (team.isEmpty()) {
        continue;
      }
      var members = teams.computeIfAbsent(IdMap.team(team.orElseThrow()), t -> new ArrayList<>());
      var bot = parts.roster().bot(fighter.uuid());
      if (bot.isEmpty()) {
        members.add(
            new MatchSettlement.Member(
                Optional.empty(), Rating.DEFAULT, PersonalityStats.Tally.NONE));
        continue;
      }
      var body = bot.orElseThrow();
      var current = parts.stats().orFresh(body.personalityId(), body.drafted().rating(), now);
      records.put(body.personalityId(), current);
      members.add(
          new MatchSettlement.Member(
              Optional.of(body.personalityId()), current.rating(), body.tally()));
    }
    if (records.isEmpty() || teams.size() < 2) {
      return;
    }
    var updated = MatchSettlement.settle(teams, after.winner().map(IdMap::team), records, now);
    parts.stats().put(updated);
    logFailure(parts.store().save(updated), "save personality records");
    parts
        .logger()
        .info("sndbots: rated {} personalities after match {}", updated.size(), after.matchId());
  }

  private void logFailure(java.util.concurrent.CompletableFuture<?> future, String what) {
    var _ =
        future.whenComplete((value, failure) -> {
          if (failure != null) {
            parts.logger().error("sndbots: could not {}", what, failure);
          }
        });
  }
}
