package com.shepherdjerred.thestorm.sndbots.adapter.paper;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.schedule.Cancellable;
import com.shepherdjerred.thestorm.core.world.ChunkTickets;
import com.shepherdjerred.thestorm.snd.app.BattleSoundLog;
import com.shepherdjerred.thestorm.snd.app.view.MatchState;
import com.shepherdjerred.thestorm.sndbots.adapter.content.SndBotsConfig;
import com.shepherdjerred.thestorm.sndbots.app.BotProfile;
import com.shepherdjerred.thestorm.sndbots.app.DecisionGate;
import com.shepherdjerred.thestorm.sndbots.app.Director;
import com.shepherdjerred.thestorm.sndbots.app.Doctrine;
import com.shepherdjerred.thestorm.sndbots.app.Governor;
import com.shepherdjerred.thestorm.sndbots.app.ThinkLoop;
import com.shepherdjerred.thestorm.sndbots.app.ThinkStats;
import com.shepherdjerred.thestorm.sndbots.app.TraceSink;
import com.shepherdjerred.thestorm.sndbots.app.battle.BattleBots;
import com.shepherdjerred.thestorm.sndbots.app.battle.Cell;
import com.shepherdjerred.thestorm.sndbots.app.battle.Danger;
import com.shepherdjerred.thestorm.sndbots.app.battle.Order;
import com.shepherdjerred.thestorm.sndbots.app.battle.Spot;
import com.shepherdjerred.thestorm.sndbots.domain.battle.FrontDealer;
import com.shepherdjerred.thestorm.sndbots.domain.battle.Pilots;
import com.shepherdjerred.thestorm.sndbots.domain.battle.Surveyed;
import com.shepherdjerred.thestorm.sndbots.domain.difficulty.LeverCurves;
import com.shepherdjerred.thestorm.sndbots.domain.director.Rating;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Facing;
import com.shepherdjerred.thestorm.sndbots.domain.live.BlockWork;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockView;
import com.shepherdjerred.thestorm.sndbots.domain.map.UnknownBlockStateException;
import com.shepherdjerred.thestorm.sndbots.domain.personality.Personality;
import com.shepherdjerred.thestorm.sndbots.domain.personality.PersonalityCatalog;
import com.shepherdjerred.thestorm.sndbots.domain.work.Craft;
import com.shepherdjerred.thestorm.sndbots.domain.work.Crew;
import com.shepherdjerred.thestorm.sndbots.domain.world.CombatantId;
import com.shepherdjerred.thestorm.sndbots.domain.world.Kit;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.Random;
import java.util.Set;
import java.util.UUID;
import java.util.function.Supplier;
import java.util.stream.Collectors;
import org.bukkit.GameMode;
import org.bukkit.Location;
import org.bukkit.World;
import org.bukkit.attribute.Attribute;
import org.bukkit.entity.Player;
import org.bukkit.event.HandlerList;
import org.jspecify.annotations.Nullable;

/**
 * One battle's bots: their bodies, the think loop that plans for them and the clock that drives
 * both. It reuses Search and Destroy's perception, movement and combat, with positions from the
 * {@link FrontDealer} and damage from vanilla ({@link VanillaActions}). Main thread only.
 */
final class BattleRuntime implements BattleBots.Battle {

  private static final java.time.Duration TICK = java.time.Duration.ofMillis(50);

  /** What a battle needs from the module. */
  record Parts(
      ModuleContext context,
      SndBotsConfig config,
      PersonalityCatalog personalities,
      Bodies bodies) {}

  /** A fighter's place in the battle. */
  private record Member(String side, String name, Optional<BotBody> bot) {}

  private final Parts parts;
  private final Surveyed survey;
  private final World world;
  private final ThinkLoop loop;
  private final FrontDealer dealer;
  private final StimulusCollector stimuli;
  private final BattleDriver driver;
  private final Cancellable clock;
  private final MatchSession session;
  private final Map<UUID, Member> members = new LinkedHashMap<>();
  private final ArrayDeque<Personality> muster;
  private final ThinkStats sections = new ThinkStats();
  private final Governor governor;
  private final BattleBeasts beasts;
  private final LiveWorldFeed feed;
  private final BattleWork work;

  /** Why the ground can no longer be read, once it cannot. */
  private @Nullable UnknownBlockStateException lost;

  private boolean closed;

  BattleRuntime(Parts parts, Surveyed survey, World world) {
    this.parts = parts;
    this.survey = survey;
    this.world = world;
    var context = parts.context();
    var config = parts.config();
    governor = new Governor(config.governor().toSettings());
    loop =
        new ThinkLoop(
            new ThinkLoop.Parts(
                context.compute(),
                config.thinkRates(),
                governor,
                TraceSink.none(),
                System::nanoTime));
    stimuli = new StimulusCollector(new BattleSoundLog(context.time()), context.time());
    var ids = new IdMap();
    dealer = new FrontDealer(survey.ground().posts(), named -> ids.combatant(member(named)));
    beasts = new BattleBeasts(context.plugin().getServer());
    var capture =
        new SnapshotCapture(
            ids,
            this::body,
            new SnapshotCapture.Sources(stimuli, beasts, player -> false),
            new SnapshotCapture.Capabilities(
                player -> Optional.empty(), context.time(), Grounding.FOOTPRINT));
    var id = new UUID(context.random().nextLong(), context.random().nextLong());
    session = new MatchSession(id, MatchSession.seedOf(id), survey.nav(), ids, capture);
    var pilots = new Pilots(this::ground, survey.nav().graph(), this::work);
    driver =
        new BattleDriver(
            new BattleDriver.Parts(
                new BattleDriver.Minds(
                    loop,
                    new DecisionGate(config.think().maxDecisionAgeTicks()),
                    pilots,
                    this::ground),
                new BattleDriver.Limbs(
                    parts.bodies(),
                    new BodyDriver(
                        new BodyDriver.Parts(
                            parts.bodies(),
                            new VanillaActions(this::fighting, this::allied, beasts::living),
                            world,
                            stimuli,
                            bot -> {},
                            bot -> false))),
                session,
                context.logger()));
    var roster = new ArrayList<>(parts.personalities().active());
    Collections.shuffle(roster, Random.from(context.random()));
    muster = new ArrayDeque<>(roster);
    var tickets = context.services().require(ChunkTickets.class);
    var chunks = BattleField.cells(survey.field());
    chunks.forEach(cell -> tickets.hold(world, cell.x(), cell.z()));
    context.plugin().getServer().getPluginManager().registerEvents(stimuli, context.plugin());
    loop.beginMatch(
        session.seed(),
        survey.nav(),
        new Doctrine(Optional.of(dealer), pilots, Optional.of(this::ground)));
    clock = context.scheduler().repeatOnMainThread(TICK, TICK, this::tick);
    // Last, so that its listener cannot be left behind by something else that fails to start.
    feed =
        new LiveWorldFeed(
            new LiveWorldFeed.Host(
                context.plugin(),
                context.compute(),
                context.scheduler().mainThread(),
                context.logger()),
            world,
            survey.terrain().blocks(),
            chunks);
    work =
        new BattleWork(
            new BattleWork.Parts(world, feed.makeup(), parts.bodies(), new VanillaMasonry()));
    driver.work(work);
  }

  @Override
  public BattleBots.Soldier enlist(BattleBots.Recruit recruit) {
    requireSide(recruit.side());
    var personality = muster.poll();
    if (personality == null) throw new IllegalStateException("no personality left to enlist");
    var drafted =
        new Director.Drafted(
            personality,
            recruit.archer() ? Kit.LONGBOW : Kit.BERSERKER,
            LeverCurves.at(recruit.skill(), personality.leverOffsets()),
            Rating.DEFAULT);
    var id = parts.bodies().create(personality);
    var bot = new BotBody(id, drafted);
    var profile = profile(bot, recruit.side());
    bot.profile(profile, ThinkLoop.seed(session.seed(), profile.id().value(), 0));
    members.put(id, new Member(recruit.side(), personality.name(), Optional.of(bot)));
    loop.register(profile);
    var hands = bot.loadout();
    return new BattleBots.Soldier(
        id,
        personality.name(),
        new BattleBots.Hands(
            hands.swordSlot(), hands.hasBow() ? Optional.of(hands.bowSlot()) : Optional.empty()));
  }

  private BotProfile profile(BotBody bot, String side) {
    var drafted = bot.drafted();
    var personality = drafted.personality();
    return new BotProfile(
        session.ids().combatant(bot.uuid()),
        members.size(),
        personality.id(),
        IdMap.team(side),
        drafted.kit(),
        drafted.levers(),
        drafted.style(),
        personality.roles(),
        personality.archetype(),
        personality.quirks(),
        Set.of());
  }

  @Override
  public void spawn(UUID id, Spot at) {
    var bot = bot(id);
    var profile = bot.profile().orElseThrow();
    var feet = new Location(world, at.x(), at.y(), at.z());
    if (parts.bodies().entity(id).isPresent()) parts.bodies().move(id, feet);
    else parts.bodies().spawn(id, feet);
    parts.bodies().entity(id).ifPresent(BattleRuntime::refresh);
    loop.bumpEpoch(profile.id());
    bot.newLife(Facing.SOUTH);
    work.begin(id, new Craft.Self(profile.id(), sideOf(id)));
  }

  private String sideOf(UUID id) {
    return Optional.ofNullable(members.get(id)).orElseThrow().side();
  }

  /** What the body of {@code id} can dig and build now, if it is alive. Any thread may ask. */
  Optional<BlockWork> work(CombatantId id) {
    return work.of(id);
  }

  /** Everybody alive, and where. */
  private List<Crew.Member> crew() {
    return members.entrySet().stream()
        .flatMap(entry ->
            fighting(entry.getKey()).stream()
                .map(body ->
                    new Crew.Member(
                        session.ids().combatant(entry.getKey()),
                        entry.getValue().side(),
                        SnapshotCapture.vec(Places.at(body)))))
        .toList();
  }

  private UUID member(UUID id) {
    if (!members.containsKey(id))
      throw new IllegalArgumentException("no " + id + " in this battle");
    return id;
  }

  private BotBody bot(UUID id) {
    var member = members.get(id);
    if (member == null || member.bot().isEmpty()) {
      throw new IllegalArgumentException("no bot " + id + " in this battle");
    }
    return member.bot().orElseThrow();
  }

  /** A body keeps what it had when it is moved, and a new life starts without any of it. */
  private static void refresh(Player body) {
    body.getInventory().clear();
    body.setHealth(
        Objects.requireNonNull(body.getAttribute(Attribute.MAX_HEALTH), "no health").getValue());
    body.setFireTicks(0);
  }

  @Override
  public boolean alive(UUID id) {
    if (lost != null) throw new IllegalStateException("the battlefield cannot be read", lost);
    return parts.bodies().entity(bot(id).uuid()).filter(body -> !body.isDead()).isPresent();
  }

  @Override
  public void join(UUID human, String side) {
    requireSide(side);
    members.put(human, new Member(side, human.toString(), Optional.empty()));
  }

  @Override
  public void leave(UUID human) {
    members.remove(human);
  }

  @Override
  public void unleash(UUID entity, BattleBots.Beast beast, String side) {
    requireSide(side);
    beasts.add(entity, beast, side);
  }

  private void requireSide(String side) {
    if (!survey.field().bases().containsKey(side)) {
      throw new IllegalArgumentException("no side " + side + " in this battle");
    }
  }

  @Override
  public void orders(String side, List<Order> orders) {
    requireSide(side);
    dealer.orders(IdMap.team(side), orders);
  }

  @Override
  public void avoid(List<Danger> dangers) {
    driver.avoid(dangers);
  }

  @Override
  public void changed(Spot at) {
    feed.changing(new Location(world, at.x(), at.y(), at.z()).getBlock());
  }

  @Override
  public BattleBots.Vitals vitals() {
    return new BattleBots.Vitals(
        driver.frozen(), driver.rescued(), sections.percentileMillis(0.95), governor.level());
  }

  /** A member's body, living or not; humans only while they are in the battle's world. */
  private Optional<Player> body(UUID id) {
    var bot = parts.bodies().entity(id);
    if (bot.isPresent()) return bot;
    return Optional.ofNullable(parts.context().plugin().getServer().getPlayer(id))
        .filter(player -> player.getWorld().equals(world));
  }

  private Optional<Player> fighting(UUID id) {
    return members.containsKey(id) ? body(id).filter(BattleRuntime::fighting) : Optional.empty();
  }

  private static boolean fighting(Player player) {
    return !player.isDead() && player.getGameMode() != GameMode.SPECTATOR;
  }

  private boolean allied(UUID one, UUID other) {
    var first = members.get(one);
    var second = members.get(other);
    return first != null && second != null && first.side().equals(second.side());
  }

  private void tick() {
    if (closed || lost != null) return;
    var started = System.nanoTime();
    var bots = members.values().stream().flatMap(member -> member.bot().stream()).toList();
    try {
      feed.tick(occupied(bots));
    } catch (UnknownBlockStateException unknown) {
      lost = unknown;
      return;
    }
    work.look(crew());
    driver.tick(bots, state());
    var elapsed = System.nanoTime() - started;
    sections.record(elapsed);
    var times = parts.context().plugin().getServer().getTickTimes();
    governor.observe(new Governor.Sample(BotTicker.msptP95(times), elapsed / 1_000_000.0));
  }

  /** The chunks living bots are in. */
  private Set<Cell> occupied(List<BotBody> bots) {
    return bots.stream()
        .flatMap(bot -> parts.bodies().entity(bot.uuid()).stream())
        .filter(body -> !body.isDead())
        .map(body -> Objects.requireNonNull(body.getLocation()))
        .map(at -> Cell.at(at.getBlockX(), at.getBlockZ()))
        .collect(Collectors.toUnmodifiableSet());
  }

  /** What the battlefield is made of now. Any thread may ask, once for each thing it works out. */
  Supplier<BlockView> blocks() {
    return this::ground;
  }

  private BlockView ground() {
    return feed.now();
  }

  /** The battle as a live match without bombs, which is how perception reads any fight. */
  private MatchState state() {
    var fighters = new ArrayList<MatchState.Fighter>();
    members.forEach((id, member) -> fighters.add(fighter(id, member)));
    return new MatchState(
        session.matchId(),
        MatchState.Phase.LIVE,
        Optional.of(survey.nav().mapId()),
        survey.field().bases().keySet().stream().sorted().toList(),
        fighters,
        List.of(),
        Optional.empty(),
        Optional.empty(),
        Optional.empty());
  }

  private MatchState.Fighter fighter(UUID id, Member member) {
    var drafted = member.bot().map(BotBody::drafted);
    return new MatchState.Fighter(
        id,
        member.name(),
        drafted.map(draft -> draft.personality().id()),
        Optional.of(member.side()),
        Optional.of(drafted.map(Director.Drafted::kit).orElse(Kit.BERSERKER).id()),
        fighting(id).isPresent(),
        false);
  }

  @Override
  public void close() {
    if (closed) return;
    closed = true;
    feed.close();
    work.close();
    clock.cancel();
    loop.close();
    HandlerList.unregisterAll(stimuli);
    members.forEach((id, member) -> member.bot().ifPresent(bot -> parts.bodies().despawn(id)));
    members.clear();
    var tickets = parts.context().services().require(ChunkTickets.class);
    BattleField.cells(survey.field()).forEach(cell -> tickets.release(world, cell.x(), cell.z()));
  }
}
