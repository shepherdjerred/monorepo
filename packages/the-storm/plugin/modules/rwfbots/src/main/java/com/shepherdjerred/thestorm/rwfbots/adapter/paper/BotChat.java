package com.shepherdjerred.thestorm.rwfbots.adapter.paper;

import com.shepherdjerred.thestorm.chat.app.ChatChannel;
import com.shepherdjerred.thestorm.chat.app.NpcChat;
import com.shepherdjerred.thestorm.core.schedule.Cancellable;
import com.shepherdjerred.thestorm.core.schedule.Scheduler;
import com.shepherdjerred.thestorm.rwf.app.MatchEvents;
import com.shepherdjerred.thestorm.rwf.app.MatchNotification;
import com.shepherdjerred.thestorm.rwf.app.view.MatchState;
import com.shepherdjerred.thestorm.rwf.app.view.Transition;
import com.shepherdjerred.thestorm.rwfbots.app.ChatGate;
import com.shepherdjerred.thestorm.rwfbots.app.ChatMoments;
import com.shepherdjerred.thestorm.rwfbots.app.TeamReport;
import com.shepherdjerred.thestorm.rwfbots.app.ThinkLoop;
import com.shepherdjerred.thestorm.rwfbots.domain.RwfbotsCopy;
import com.shepherdjerred.thestorm.rwfbots.domain.chat.CalloutLines;
import com.shepherdjerred.thestorm.rwfbots.domain.chat.CalloutLog;
import com.shepherdjerred.thestorm.rwfbots.domain.chat.ChatDirector;
import com.shepherdjerred.thestorm.rwfbots.domain.chat.ChatMoment;
import com.shepherdjerred.thestorm.rwfbots.domain.chat.ChatScene;
import com.shepherdjerred.thestorm.rwfbots.domain.chat.ChatSettings;
import com.shepherdjerred.thestorm.rwfbots.domain.chat.SpeechControl;
import com.shepherdjerred.thestorm.rwfbots.domain.chat.Utterance;
import com.shepherdjerred.thestorm.rwfbots.domain.personality.Personality;
import com.shepherdjerred.thestorm.rwfbots.domain.team.Callout;
import com.shepherdjerred.thestorm.rwfbots.domain.world.CombatantView;
import com.shepherdjerred.thestorm.rwfbots.domain.world.MatchPhase;
import com.shepherdjerred.thestorm.rwfbots.domain.world.WorldSnapshot;
import java.time.Duration;
import java.time.Instant;
import java.time.InstantSource;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import java.util.SplittableRandom;
import java.util.UUID;
import java.util.function.Consumer;
import java.util.function.Function;
import net.kyori.adventure.text.format.NamedTextColor;
import net.kyori.adventure.text.logger.slf4j.ComponentLogger;
import org.bukkit.World;
import org.jspecify.annotations.Nullable;

/**
 * Lets the bots talk. Listens to rwf's match transitions, reads them as chat moments, asks one
 * {@link ChatDirector} per match (seeded from the match, alive from its lobby to its end) who says
 * what, and says each line when it is due through chat's {@link NpcChat}: team calls (a plant, a
 * defuse, the last of a team) in Team chat, everything else in Global, either way heard only by the
 * human players in the match world (members and watchers), never Discord or anyone elsewhere, and
 * subject to chat's filters, hidden channels and ignores. A line reads like player chat in its
 * channel's format, with the {@code ✦} bot marker after the name and, once teams exist, a mark in
 * the bot's team colour before it. In the lobby bots greet as they walk in, answer a human who
 * chats there, make small talk and remark on the countdown's last seconds. In the match the think
 * loop's sightings and objective calls ({@link Callout}) are said in Team chat in the speaker's
 * voice ({@link CalloutLines}): those nearest a human first, urgent calls ahead of sightings, and
 * none a teammate just made about the same place ({@link CalloutLog}). Every second it offers the
 * director an idle moment and, every {@code flagRefresh}, evaluates the managed flag off the main
 * thread; the cached answer gates every line, so the flag off, an evaluation failure or no answer
 * yet keeps bots silent. Main thread only.
 */
public final class BotChat implements Consumer<MatchNotification>, BodyActivity {

  static final String MARKER = " ✦";

  /** Shown before a bot's name, in its team's colour, once the match is live. */
  static final String TEAM_MARK = "●";

  private static final Duration IDLE_EVERY = Duration.ofSeconds(1);

  /** How long a deferred call waits before trying again: one body tick. */
  private static final Duration LANDING = Duration.ofMillis(50);

  private static final long CHAT_SALT = 0x63686174L;

  /** The countdown's last seconds a bot may remark on. */
  static final Duration COUNTDOWN_CALL = Duration.ofSeconds(10);

  /** An enemy this close, or a hit this recent, means the bot is not safe to type. */
  static final double SPEAK_CLEARANCE = 6;

  static final int SPEAK_HURT_TICKS = 15;

  /** Armed bomb fuse threshold in seconds at which defending bots call out urgency once. */
  static final int FUSE_URGENT_SECONDS = 15;

  private final Parts parts;
  private final Map<String, String> teamsByName = new HashMap<>();
  private final Map<UUID, Speech> speeches = new HashMap<>();
  private final Map<UUID, Integer> killStreaks = new HashMap<>();
  private final Set<String> urgentBombsCalled = new HashSet<>();
  private Function<UUID, Set<UUID>> bondedBotsForHuman = human -> Set.of();
  private SpeechControl limits = new SpeechControl();
  private CalloutLog said = new CalloutLog();
  private Optional<ThinkLoop> thinking = Optional.empty();
  private Optional<org.bukkit.plugin.Plugin> plugin = Optional.empty();

  private record Speech(
      Utterance line,
      Instant starts,
      Instant ends,
      int lifeEpoch,
      Optional<TeamReport> report,
      Optional<Callout> callout,
      Optional<org.bukkit.entity.TextDisplay> indicator) {
    Speech withIndicator(org.bukkit.entity.TextDisplay display) {
      return new Speech(line, starts, ends, lifeEpoch, report, callout, Optional.of(display));
    }

    /** An objective call or a teammate in need, which goes before sightings. */
    boolean urgent() {
      return callout.filter(call -> call.kind().urgent()).isPresent();
    }
  }

  private MatchEvents.@Nullable Subscription subscription;
  private @Nullable Cancellable clock;
  private @Nullable MatchState previous;
  private Optional<WorldSnapshot> seen = Optional.empty();
  private @Nullable ChatDirector director;
  private @Nullable UUID directorMatch;
  private boolean countdownCalled;
  private boolean enabled;
  private boolean checking;
  private boolean closed;
  private Instant nextCheck = Instant.MIN;

  /**
   * What chat works with.
   *
   * @param settings how much bots talk
   * @param flagRefresh how often the flag is evaluated again
   * @param gate the managed rollout flag
   * @param roster the bots, for their personalities and to keep their bodies out of the audience
   * @param worlds the match and lobby worlds, whose human players hear the bots
   * @param npc chat, which checks, routes and delivers each line
   * @param scheduler the main thread
   * @param time the clock
   * @param logger the module logger
   */
  public record Parts(
      ChatSettings settings,
      Duration flagRefresh,
      ChatGate gate,
      Roster roster,
      List<World> worlds,
      NpcChat npc,
      Scheduler scheduler,
      InstantSource time,
      ComponentLogger logger) {}

  public BotChat(Parts parts) {
    this.parts = parts;
  }

  /** Subscribes to the match, starts the idle clock and asks the flag for the first time. */
  public void start(MatchEvents events) {
    subscription = events.subscribe(this);
    clock = parts.scheduler().repeatOnMainThread(IDLE_EVERY, IDLE_EVERY, this::second);
    refresh();
  }

  /** Whether the flag's cached answer lets bots talk. */
  public boolean enabled() {
    return enabled;
  }

  /** Wires the live controller after construction, without changing the lobby chat contract. */
  public void compose(ThinkLoop loop, org.bukkit.plugin.Plugin owner) {
    thinking = Optional.of(loop);
    plugin = Optional.of(owner);
  }

  /** Supplies live bot UUIDs currently bonded with a given human speaker. */
  public void bondedBots(Function<UUID, Set<UUID>> supplier) {
    this.bondedBotsForHuman = Objects.requireNonNull(supplier);
  }

  /** Feeds an external chat moment (bond reunion, bond event, or save) to the director. */
  public void moment(ChatMoment moment) {
    var state = previous;
    if (!enabled || closed || state == null) {
      return;
    }
    var now = parts.time().instant();
    director(state, now)
        .on(moment, scene(state), now, new ChatDirector.Speakers(uuid -> true, this::safeToSpeak))
        .forEach(line -> say(line, now));
  }

  @Override
  public boolean typing(UUID uuid) {
    var speech = speeches.get(uuid);
    if (speech == null) return false;
    var now = parts.time().instant();
    if (!casualOpportunity(speech, now)) {
      cancel(uuid);
      return false;
    }
    return !now.isBefore(speech.starts());
  }

  /**
   * Whether {@code uuid} is typing an urgent team call (the objective, a teammate in need), which a
   * bot stops to type even on its way somewhere, as a player would.
   */
  public boolean typingUrgently(UUID uuid) {
    var speech = speeches.get(uuid);
    return speech != null && speech.urgent() && typing(uuid);
  }

  /**
   * An urgent call waits out a jump or fall and is typed once the bot lands, as a player would: the
   * think loop calls each objective moment once, so a call dropped mid-air was never made (a
   * planter leaping on its way lost its plant call). Anything else is dropped.
   */
  @Override
  public void defer(UUID uuid) {
    var speech = speeches.get(uuid);
    if (speech == null) return;
    if (!speech.urgent()) {
      cancel(uuid);
      return;
    }
    var now = parts.time().instant();
    if (now.isBefore(speech.starts())) return;
    var typing = Duration.between(speech.starts(), speech.ends());
    var restart = now.plus(LANDING);
    speeches.put(
        uuid,
        new Speech(
            speech.line(),
            restart,
            restart.plus(typing),
            speech.lifeEpoch(),
            speech.report(),
            speech.callout(),
            speech.indicator()));
  }

  @Override
  public void cancel(UUID uuid) {
    var speech = speeches.remove(uuid);
    if (speech != null) speech.indicator().ifPresent(org.bukkit.entity.Entity::remove);
  }

  private void clearSpeech() {
    List.copyOf(speeches.keySet()).forEach(this::cancel);
  }

  /** Every body tick, before commands: danger/fuse work cancel typing and reports age out. */
  public void tick(Optional<WorldSnapshot> snapshot) {
    seen = snapshot;
    var now = parts.time().instant();
    thinking.ifPresent(loop -> loop.composedCommunication(enabled));
    if (!enabled || closed) {
      clearSpeech();
      return;
    }
    if (snapshot.isPresent()) {
      var world = snapshot.orElseThrow();
      // Sightings nearest a human go first, so the team's budget goes on what they can use.
      thinking.ifPresent(loop ->
          loop.drainReports().stream()
              .sorted(
                  java.util.Comparator.comparingDouble(TeamReport::usefulness)
                      .thenComparing(report -> report.sighting().reporter()))
              .forEach(report -> report(report, world, now)));
    }
    thinking.ifPresent(loop -> loop.drainCallouts().forEach(callout -> callout(callout, now)));
    for (var uuid : List.copyOf(speeches.keySet())) advance(uuid, snapshot, now);
  }

  private void advance(UUID uuid, Optional<WorldSnapshot> snapshot, Instant now) {
    var speech = java.util.Objects.requireNonNull(speeches.get(uuid));
    var body = parts.roster().bodies().entity(uuid);
    if (body.isEmpty()
        || body.orElseThrow().isDead()
        || stale(speech, snapshot)
        || !casualOpportunity(speech, now)) {
      cancel(uuid);
      return;
    }
    if (now.isBefore(speech.starts())) return;
    speech = indicator(speech, body.orElseThrow());
    speeches.put(uuid, speech);
    if (now.isBefore(speech.ends())) return;
    var repeat = speech.callout().filter(call -> said.repeats(call, now)).isPresent();
    if (!repeat
        && limits.deliver(
            new SpeechControl.Line(
                uuid, channel(speech.line()), speech.line().text(), speech.urgent()),
            now)
        && show(speech.line())) {
      var completed = speech;
      completed.callout().ifPresent(call -> said.said(call, now));
      thinking.ifPresent(loop -> completed.report().ifPresent(loop::delivered));
    }
    cancel(uuid);
  }

  private boolean casualOpportunity(Speech speech, Instant now) {
    if (!nonurgent(speech.line()) || previous == null || previous.phase() != MatchState.Phase.LIVE)
      return true;
    return stationaryOpportunity(speech.line().speaker())
        .orElseGet(() -> now.isBefore(speech.starts()));
  }

  private Optional<Boolean> stationaryOpportunity(UUID speaker) {
    return parts
        .roster()
        .session()
        .flatMap(session -> session.ids().known(speaker))
        .flatMap(id -> thinking.flatMap(loop -> loop.board().of(id)))
        .map(thought -> idleOpportunity(thought.decision()));
  }

  private boolean idleSpeaker(UUID speaker) {
    return !speeches.containsKey(speaker) && stationaryOpportunity(speaker).orElse(false);
  }

  private static boolean nonurgent(Utterance line) {
    return !line.teamOnly()
        && switch (line.moment()) {
          case GREET, TAUNT, LOBBY -> true;
          default -> false;
        };
  }

  static boolean idleOpportunity(
      com.shepherdjerred.thestorm.rwfbots.domain.world.Decision decision) {
    return (decision.option() == com.shepherdjerred.thestorm.rwfbots.domain.world.Option.HOLD_SLOT
            || decision.option()
                == com.shepherdjerred.thestorm.rwfbots.domain.world.Option.HOLD_ANGLE)
        && decision.waypoints().isEmpty()
        && decision.target().isEmpty()
        && decision.ability().isEmpty()
        && decision.routeFailure().isEmpty();
  }

  private Speech indicator(Speech speech, org.bukkit.entity.Player player) {
    if (plugin.isEmpty()) return speech;
    if (speech.indicator().isEmpty()) {
      var display =
          player
              .getWorld()
              .spawn(
                  Places.at(player).add(0, 2.5, 0),
                  org.bukkit.entity.TextDisplay.class,
                  made -> {
                    made.setVisibleByDefault(false);
                    made.setBillboard(org.bukkit.entity.Display.Billboard.CENTER);
                    made.text(
                        net.kyori.adventure.text.Component.text(
                            RwfbotsCopy.chatTypingIndicator(), NamedTextColor.GRAY));
                    made.setPersistent(false);
                  });
      speech = speech.withIndicator(display);
    }
    var display = speech.indicator().orElseThrow();
    display.teleport(Places.at(player).add(0, 2.5, 0));
    for (var viewer : player.getWorld().getPlayers()) {
      if (indicatorVisible(player, viewer)) viewer.showEntity(plugin.orElseThrow(), display);
      else viewer.hideEntity(plugin.orElseThrow(), display);
    }
    return speech;
  }

  private boolean indicatorVisible(
      org.bukkit.entity.Player speaker, org.bukkit.entity.Player viewer) {
    var state = previous;
    if (state == null
        || speaker.getUniqueId().equals(viewer.getUniqueId())
        || parts.roster().isBot(viewer.getUniqueId())) return false;
    var teammate =
        state
            .combatant(speaker.getUniqueId())
            .flatMap(MatchState.Fighter::team)
            .filter(team ->
                state
                    .combatant(viewer.getUniqueId())
                    .flatMap(MatchState.Fighter::team)
                    .filter(team::equals)
                    .isPresent())
            .isPresent();
    return teammate
        && Places.at(viewer).distanceSquared(Places.at(speaker)) <= 24 * 24
        && viewer.hasLineOfSight(speaker);
  }

  private static Optional<String> channel(Utterance line) {
    return line.teamOnly() ? line.team() : Optional.empty();
  }

  private boolean stale(Speech speech, Optional<WorldSnapshot> snapshot) {
    if (snapshot.isEmpty()) return false;
    var world = snapshot.orElseThrow();
    var session = parts.roster().session();
    if (session.isEmpty()) return true;
    var id = session.orElseThrow().ids().known(speech.line().speaker());
    var self = id.flatMap(world::combatant);
    if (self.isEmpty() || !self.orElseThrow().alive()) return true;
    var me = self.orElseThrow();
    if (speech.lifeEpoch() >= 0
        && thinking.filter(loop -> loop.epoch(me.id()) != speech.lifeEpoch()).isPresent())
      return true;
    var busy =
        thinking
            .flatMap(loop -> loop.board().of(me.id()))
            .map(thought -> thought.decision().option())
            .filter(option ->
                option == com.shepherdjerred.thestorm.rwfbots.domain.world.Option.DEFUSE
                    || option == com.shepherdjerred.thestorm.rwfbots.domain.world.Option.ARM
                    || option == com.shepherdjerred.thestorm.rwfbots.domain.world.Option.HELP_ARM)
            .flatMap(option ->
                thinking
                    .flatMap(loop -> loop.board().of(me.id()))
                    .flatMap(thought -> thought.decision().bomb()))
            .flatMap(world::bomb)
            .filter(bomb ->
                bomb.pos().distance(me.eye())
                    <= com.shepherdjerred.thestorm.rwfbots.domain.reflex.Reflex.BOMB_REACH)
            .isPresent();
    if (busy
        || parts
            .roster()
            .bot(speech.line().speaker())
            .filter(bot -> bot.shieldUntil() > world.tick())
            .isPresent()) return true;
    // An urgent call is a few words a player types even mid-fight: a sighting is not.
    if (speech.urgent()) return false;
    return threatened(me, world)
        || speech
            .report()
            .filter(report ->
                world.tick() - report.sighting().seenTick() > 120
                    || !report.team().equals(me.team()))
            .isPresent();
  }

  /**
   * Whether {@code speaker} may start a round line. With no snapshot yet, or outside the live
   * round, the line is allowed; the director still drops the last living member of a team.
   */
  private boolean safeToSpeak(UUID speaker) {
    var snapshot = seen;
    if (snapshot.isEmpty()) return true;
    var world = snapshot.orElseThrow();
    if (world.matchPhase() != MatchPhase.LIVE) return true;
    var session = parts.roster().session();
    if (session.isEmpty()) return true;
    var self = session.orElseThrow().ids().known(speaker).flatMap(world::combatant);
    if (self.isEmpty()) return true;
    return !threatened(self.orElseThrow(), world);
  }

  /** An enemy inside {@link #SPEAK_CLEARANCE}, or a hit within {@link #SPEAK_HURT_TICKS}. */
  private boolean threatened(CombatantView me, WorldSnapshot world) {
    if (me.lastHurtTick() >= 0 && world.tick() - me.lastHurtTick() <= SPEAK_HURT_TICKS) return true;
    return thinking
        .flatMap(loop -> loop.board().of(me.id()))
        .map(thought -> thought.percept().visible())
        .orElseGet(List::of)
        .stream()
        .anyMatch(other -> other.alive() && other.pos().distance(me.pos()) < SPEAK_CLEARANCE);
  }

  private void report(TeamReport report, WorldSnapshot snapshot, Instant now) {
    if (snapshot.tick() - report.sighting().seenTick() > 120) return;
    if (said.repeats(report.callout(), now)) return;
    var session = parts.roster().session().orElseThrow();
    session
        .ids()
        .uuid(report.sighting().reporter())
        .ifPresent(uuid -> say(uuid, report.callout(), Optional.of(report), now));
  }

  /** An objective call from the team step, said by its speaker in team chat. */
  private void callout(Callout callout, Instant now) {
    if (said.repeats(callout, now)) return;
    parts
        .roster()
        .session()
        .flatMap(session -> session.ids().uuid(callout.speaker()))
        .ifPresent(uuid -> say(uuid, callout, Optional.empty(), now));
  }

  /**
   * Queues {@code callout} for {@code uuid} in team chat, in its voice. An urgent call takes the
   * place of a sighting or banter the bot has not finished typing.
   */
  private void say(UUID uuid, Callout callout, Optional<TeamReport> report, Instant now) {
    var bot = parts.roster().bot(uuid);
    if (bot.isEmpty()) return;
    var pending = speeches.get(uuid);
    if (pending != null) {
      if (!callout.kind().urgent() || pending.urgent()) return;
      cancel(uuid);
    }
    var state = previous;
    var fighter = state == null ? Optional.<MatchState.Fighter>empty() : state.combatant(uuid);
    var team = fighter.flatMap(MatchState.Fighter::team).map(ChatMoments::teamName);
    if (team.isEmpty()) return;
    var subject =
        callout
            .subject()
            .flatMap(id -> parts.roster().session().flatMap(session -> session.ids().uuid(id)))
            .flatMap(id -> state == null ? Optional.empty() : state.combatant(id))
            .map(MatchState.Fighter::name);
    var text =
        CalloutLines.line(
            callout,
            subject,
            Optional.of(bot.orElseThrow().drafted().personality()),
            bot.orElseThrow().random());
    var line =
        new Utterance(
            uuid,
            bot.orElseThrow().name(),
            team,
            com.shepherdjerred.thestorm.rwfbots.domain.personality.Lines.Moment.ON_LAST_ALIVE,
            text,
            text,
            now);
    queue(line, report, Optional.of(callout));
  }

  @Override
  public void accept(MatchNotification notification) {
    var transition = Transition.of(notification);
    var after = transition.after();
    for (var team : after.teams()) {
      teamsByName.put(ChatMoments.teamName(team), team);
    }
    var before = previous;
    previous = after;
    if (before == null) {
      // The first transition only tells us where the match is.
      return;
    }
    if (!before.matchId().equals(after.matchId())
        || (before.phase() != after.phase() && after.phase() != MatchState.Phase.COUNTDOWN)) {
      clearSpeech();
      killStreaks.clear();
      urgentBombsCalled.clear();
    }
    after.combatants().stream()
        .filter(fighter -> !fighter.alive())
        .filter(fighter ->
            before.combatant(fighter.uuid()).filter(MatchState.Fighter::alive).isPresent())
        .forEach(fighter -> cancel(fighter.uuid()));
    var now = parts.time().instant();
    var lines = new ArrayList<Utterance>();
    var currentScene = scene(after);
    var speakers = new ChatDirector.Speakers(uuid -> true, this::safeToSpeak);
    var moments = ChatMoments.of(before, transition);
    for (var moment : moments) {
      lines.addAll(director(after, now).on(moment, currentScene, now, speakers));
      trackKillStreak(moment)
          .ifPresent(
              multi -> lines.addAll(director(after, now).on(multi, currentScene, now, speakers)));
    }
    for (var urgent : urgentFuseMoments(after)) {
      lines.addAll(director(after, now).on(urgent, currentScene, now, speakers));
    }
    if (after.phase() == MatchState.Phase.RESETTING) {
      clearSpeech();
      killStreaks.clear();
      urgentBombsCalled.clear();
      limits = new SpeechControl();
      said = new CalloutLog();
      director = null;
      directorMatch = null;
    }
    lines.forEach(line -> say(line, now));
  }

  private Optional<ChatMoment.MultiKill> trackKillStreak(ChatMoment moment) {
    if (!(moment instanceof ChatMoment.Died died)) {
      return Optional.empty();
    }
    killStreaks.remove(died.victim());
    if (died.killer().isEmpty()) {
      return Optional.empty();
    }
    var killer = died.killer().orElseThrow();
    var streak = killStreaks.merge(killer, 1, Integer::sum);
    if (streak == 3 || streak == 5) {
      return Optional.of(new ChatMoment.MultiKill(killer, streak));
    }
    return Optional.empty();
  }

  private List<ChatMoment.FuseUrgent> urgentFuseMoments(MatchState state) {
    if (state.phase() != MatchState.Phase.LIVE) {
      return List.of();
    }
    var out = new ArrayList<ChatMoment.FuseUrgent>();
    for (var bomb : state.bombs()) {
      if (bomb.status() instanceof MatchState.Status.Armed armed) {
        if (armed.remainingSeconds() > 0
            && armed.remainingSeconds() <= FUSE_URGENT_SECONDS
            && urgentBombsCalled.add(bomb.id())) {
          addUrgentBomb(out, state, bomb, armed.remainingSeconds());
        }
      } else if (bomb.status() instanceof MatchState.Status.Idle) {
        urgentBombsCalled.remove(bomb.id());
      }
    }
    return out;
  }

  private static void addUrgentBomb(
      List<ChatMoment.FuseUrgent> out, MatchState state, MatchState.Bomb bomb, int secondsLeft) {
    var bombName = ChatMoments.bombName(bomb);
    if (!bomb.nuke()) {
      bomb.team()
          .ifPresent(owner ->
              out.add(
                  new ChatMoment.FuseUrgent(ChatMoments.teamName(owner), bombName, secondsLeft)));
      return;
    }
    var arming = bomb.team();
    for (var team : state.teams()) {
      if (arming.filter(team::equals).isEmpty()) {
        out.add(new ChatMoment.FuseUrgent(ChatMoments.teamName(team), bombName, secondsLeft));
      }
    }
  }

  /** The match's director, made the first time the match (its lobby, or its start) needs one. */
  private ChatDirector director(MatchState state, Instant now) {
    var current = director;
    if (current != null && state.matchId().equals(directorMatch)) {
      return current;
    }
    var made =
        new ChatDirector(
            parts.settings(),
            new SplittableRandom(MatchSession.seedOf(state.matchId()) ^ CHAT_SALT),
            now);
    director = made;
    directorMatch = state.matchId();
    countdownCalled = false;
    return made;
  }

  /**
   * A human said {@code text} in Global chat; when they wait in this match's lobby or directly
   * mention a bot live, a bot may answer. Called on the main thread.
   */
  public void heard(UUID human, String text) {
    heard(human, false, text);
  }

  /**
   * A human said {@code text} in Global or Team chat. In the lobby or countdown bots may reply as
   * usual; during a live match bots reply to Team chat or direct mentions in Global, gated through
   * {@link #safeToSpeak}. Called on the main thread.
   */
  public void heard(UUID human, boolean teamChannel, String text) {
    var state = previous;
    if (closed || state == null) {
      return;
    }
    var speaker = state.combatant(human);
    if (speaker.isEmpty() || speaker.orElseThrow().bot()) {
      return;
    }
    var currentScene = scene(state);
    if (!canAnswerHuman(state, currentScene, teamChannel, text)) {
      return;
    }
    var now = parts.time().instant();
    var bonded = bondedBotsForHuman.apply(human);
    director(state, now)
        .on(
            new ChatMoment.HumanSaid(human, text, teamChannel, bonded),
            currentScene,
            now,
            new ChatDirector.Speakers(uuid -> true, this::safeToSpeak))
        .forEach(line -> say(line, now));
  }

  private static boolean canAnswerHuman(
      MatchState state, ChatScene scene, boolean teamChannel, String text) {
    if (lobby(state)) {
      return true;
    }
    return state.phase() == MatchState.Phase.LIVE
        && (teamChannel || ChatDirector.mentionsAnyBot(scene, text));
  }

  private static boolean lobby(MatchState state) {
    return state.phase() == MatchState.Phase.LOBBY || state.phase() == MatchState.Phase.COUNTDOWN;
  }

  /** Once a second: refresh the flag when due and offer an idle taunt during a live match. */
  private void second() {
    var now = parts.time().instant();
    if (!now.isBefore(nextCheck)) {
      refresh();
    }
    var state = previous;
    if (state == null) {
      return;
    }
    if (lobby(state) && state.combatants().stream().anyMatch(MatchState.Fighter::bot)) {
      var lobbyDirector = director(state, now);
      var callDue =
          state.startsAt().filter(start -> !now.isBefore(start.minus(COUNTDOWN_CALL))).isPresent();
      if (callDue && !countdownCalled) {
        countdownCalled = true;
        lobbyDirector
            .on(new ChatMoment.CountdownCall(), scene(state), now)
            .forEach(line -> say(line, now));
      }
      lobbyDirector.on(new ChatMoment.Idle(), scene(state), now).forEach(line -> say(line, now));
      return;
    }
    var current = director;
    if (current == null || state.phase() != MatchState.Phase.LIVE) {
      return;
    }
    current
        .on(
            new ChatMoment.Idle(),
            scene(state),
            now,
            new ChatDirector.Speakers(this::idleSpeaker, this::safeToSpeak))
        .forEach(line -> say(line, now));
  }

  private ChatScene scene(MatchState state) {
    return ChatMoments.scene(state, this::personality);
  }

  private Optional<Personality> personality(UUID uuid) {
    return parts.roster().bot(uuid).map(bot -> bot.drafted().personality());
  }

  /** Evaluates the flag off the main thread and caches the answer back on it. */
  private void refresh() {
    if (closed || checking) {
      return;
    }
    checking = true;
    var _ =
        parts
            .gate()
            .enabled()
            .whenCompleteAsync(
                (value, failure) -> {
                  checking = false;
                  nextCheck = parts.time().instant().plus(parts.flagRefresh());
                  if (closed) {
                    return;
                  }
                  enabled = failure == null && value;
                  if (failure != null) {
                    parts
                        .logger()
                        .warn(
                            "rwfbots: the chat flag could not be read; bots stay silent", failure);
                  }
                },
                parts.scheduler().mainThread());
  }

  private void say(Utterance line, Instant now) {
    if (!now.isAfter(line.at().plusSeconds(4))) queue(line, Optional.empty(), Optional.empty());
  }

  private void queue(Utterance line, Optional<TeamReport> report, Optional<Callout> callout) {
    var bot = parts.roster().bot(line.speaker());
    if (!enabled || bot.isEmpty() || speeches.containsKey(line.speaker())) return;
    var now = parts.time().instant();
    if (line.at().isAfter(now.plusSeconds(4))) return;
    var channel = channel(line);
    var urgent = callout.filter(call -> call.kind().urgent()).isPresent();
    if (!limits.ready(new SpeechControl.Line(line.speaker(), channel, line.text(), urgent), now))
      return;
    var queued =
        speeches.values().stream().filter(speech -> channel(speech.line()).equals(channel)).count();
    if (queued >= limits.remaining(channel, now, urgent)) return;
    var starts = now.plus(SpeechControl.reaction(bot.orElseThrow().random()));
    var epoch =
        bot.orElseThrow()
            .profile()
            .flatMap(profile -> thinking.map(loop -> loop.epoch(profile.id())))
            .orElse(-1);
    speeches.put(
        line.speaker(),
        new Speech(
            line,
            starts,
            starts.plus(SpeechControl.typing(line.text(), bot.orElseThrow().random())),
            epoch,
            report,
            callout,
            Optional.empty()));
  }

  /**
   * Says {@code line} through chat: a team call in Team chat, everything else in Global, heard only
   * by the humans in the match world. Chat applies its filters, hidden channels and ignores; a line
   * it refuses is dropped.
   */
  private boolean show(Utterance line) {
    if (closed || !enabled) {
      return false;
    }
    var audience = new HashSet<UUID>();
    for (var world : parts.worlds()) {
      for (var player : world.getPlayers()) {
        if (!parts.roster().isBot(player.getUniqueId())) {
          audience.add(player.getUniqueId());
        }
      }
    }
    var channel = line.teamOnly() ? ChatChannel.TEAM : ChatChannel.GLOBAL;
    var refused =
        parts
            .npc()
            .say(
                new NpcChat.Line(
                    line.speaker(),
                    line.name() + MARKER,
                    channel,
                    line.text(),
                    prefix(line),
                    audience::contains));
    refused.ifPresent(why ->
        parts
            .logger()
            .debug("rwfbots: chat refused {}'s line in {}: {}", line.name(), channel, why));
    return refused.isEmpty();
  }

  /** A mark in the speaker's team colour before the name, once teams exist; none in the lobby. */
  private String prefix(Utterance line) {
    return line.team()
        .map(this::color)
        .map(color -> NamedTextColor.NAMES.keyOrThrow(color))
        .map(name -> "<" + name + ">" + TEAM_MARK + "</" + name + ">")
        .orElse("");
  }

  private NamedTextColor color(String teamName) {
    var team = teamsByName.get(teamName);
    if (team == null) {
      throw new IllegalStateException("a bot spoke for a team the match never had: " + teamName);
    }
    return switch (team) {
      case "red" -> NamedTextColor.RED;
      case "blue" -> NamedTextColor.BLUE;
      case "green" -> NamedTextColor.GREEN;
      case "purple" -> NamedTextColor.DARK_PURPLE;
      case "yellow" -> NamedTextColor.YELLOW;
      default -> throw new IllegalStateException("rwf has no team colour " + team);
    };
  }

  /** Unsubscribes, stops the clock, drops lines not yet said and closes the flag client. */
  public void close() {
    closed = true;
    var current = subscription;
    if (current != null) {
      current.close();
      subscription = null;
    }
    var running = clock;
    if (running != null) {
      running.cancel();
      clock = null;
    }
    clearSpeech();
    killStreaks.clear();
    urgentBombsCalled.clear();
    thinking.ifPresent(loop -> loop.composedCommunication(false));
    director = null;
    directorMatch = null;
    parts.gate().close();
  }
}
