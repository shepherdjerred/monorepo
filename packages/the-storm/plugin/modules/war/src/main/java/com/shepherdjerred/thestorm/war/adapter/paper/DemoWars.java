package com.shepherdjerred.thestorm.war.adapter.paper;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.schedule.Cancellable;
import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import com.shepherdjerred.thestorm.sndbots.app.battle.BattleBots;
import com.shepherdjerred.thestorm.sndbots.app.battle.Spot;
import com.shepherdjerred.thestorm.war.domain.Gear;
import com.shepherdjerred.thestorm.war.domain.Side;
import com.shepherdjerred.thestorm.war.domain.War;
import com.shepherdjerred.thestorm.war.domain.WarConfig;
import com.shepherdjerred.thestorm.war.domain.WarCopy;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.CompletableFuture;
import net.kyori.adventure.text.Component;
import org.bukkit.Difficulty;
import org.bukkit.GameRules;
import org.bukkit.NamespacedKey;
import org.bukkit.World;
import org.bukkit.command.CommandSender;
import org.bukkit.entity.Player;
import org.jspecify.annotations.Nullable;

/** Starts, runs and ends demo wars, one at a time, on the configured town. Main thread only. */
public final class DemoWars {

  private static final Duration STEP = Duration.ofMillis(250);
  private static final long NOON = 6000;

  /** What to start. */
  record Request(Role role, int size, Gear gear) {}

  /** What the person who starts a war does in it. */
  enum Role {
    ATTACK,
    DEFEND,
    WATCH,
    /** Watches attackers take a town nobody defends. */
    DRILL;

    @Nullable Side side() {
      return switch (this) {
        case ATTACK -> Side.ATTACKERS;
        case DEFEND -> Side.DEFENDERS;
        case WATCH, DRILL -> null;
      };
    }
  }

  private final ModuleContext context;
  private final WarConfig config;
  private final BattleBots bots;
  private final WarKits kits;
  private @Nullable CompletableFuture<BattleBots.Survey> survey;

  /** The ground of the war that is on, or of the last one until it is as it was. */
  private @Nullable Restore ground;

  private final Owed owed = new Owed();
  private CompletableFuture<Void> restored = CompletableFuture.completedFuture(null);
  private boolean preparing;
  private @Nullable DemoWar running;
  private @Nullable Cancellable clock;

  public DemoWars(ModuleContext context, WarConfig config, BattleBots bots) {
    this.context = context;
    this.config = config;
    this.bots = bots;
    this.kits =
        new WarKits(
            new NamespacedKey(context.plugin(), "war_cap_armor"),
            new Tags(context.plugin(), config.arms().explosives().tnt()));
  }

  Optional<DemoWar> running() {
    return Optional.ofNullable(running);
  }

  /** Maps the town, which takes about a minute, so that it is ready when a war is asked for. */
  public void prepare() {
    var _ =
        mapped()
            .whenCompleteAsync(
                (ground, failure) -> {
                  if (failure == null) {
                    context
                        .logger()
                        .info(
                            "war: mapped {} in {} ms: {} walkable cells, {} chunks with posts",
                            config.demo().town().name(),
                            ground.took().toMillis(),
                            ground.walkable(),
                            ground.posts().size());
                  } else {
                    context.logger().error("The demo town could not be mapped", failure);
                  }
                },
                context.scheduler().mainThread());
  }

  /** The town's map, made again if the last try failed. */
  private CompletableFuture<BattleBots.Survey> mapped() {
    var current = survey;
    if (current == null || current.isCompletedExceptionally()) {
      current = bots.survey(field(world()));
      survey = current;
    }
    return current;
  }

  /** Starts the war once the town is mapped, and adds {@code sender} to it. */
  int start(CommandSender sender, Request request) {
    if (running != null || preparing) {
      sender.sendMessage(error(WarCopy.busy()));
      return 0;
    }
    var world = world();
    // A copy still here belongs to a war whose ground could not be put back: try again.
    if (ground != null && restored.isDone()) stop();
    preparing = true;
    var map = mapped();
    var town = config.demo().town().name();
    if (!restored.isDone()) sender.sendMessage(info(WarCopy.restoring(town)));
    else if (!map.isDone()) sender.sendMessage(info(WarCopy.preparing(town)));
    var _ =
        restored
            .thenCombine(map, (ignored, survey) -> survey)
            .thenComposeAsync(
                survey ->
                    copy(world, request.size())
                        .thenAccept(plot -> begin(sender, request, new Setup.Site(plot, survey))),
                context.scheduler().mainThread())
            .whenCompleteAsync(
                (ignored, failure) -> {
                  preparing = false;
                  if (failure == null) return;
                  fail(sender, failure);
                  stop();
                },
                context.scheduler().mainThread());
    return 1;
  }

  /** Copies the ground a war of {@code size} may change, so that it can be put back. */
  private CompletableFuture<Restore.Plot> copy(World world, int size) {
    if (ground != null) throw new IllegalStateException("the last war's ground is not back yet");
    var area = config.demo().field(size).grown(config.physics().spill());
    var land =
        new Restore(
            new Restore.Plot(context, world, area, chunk -> List.of(chunk.getTileEntities(true))),
            owed);
    ground = land;
    return land.copy().thenApply(ignored -> land.plot());
  }

  /** The ground a war has hold of, from before it begins until it is as it was. */
  Optional<Restore.Plot> plot() {
    return Optional.ofNullable(ground).map(Restore::plot);
  }

  boolean fireSpreads() {
    return config.physics().fireSpreads();
  }

  private void fail(CommandSender sender, Throwable failure) {
    context.logger().error("The demo war could not start", failure);
    sender.sendMessage(error(WarCopy.failed()));
  }

  private World world() {
    var name = config.demo().town().world();
    var world = context.plugin().getServer().getWorld(name);
    if (world == null) throw new IllegalStateException("no world named " + name + " for the demo");
    return world;
  }

  private BattleBots.Field field(World world) {
    var demo = config.demo();
    var field = demo.field();
    return new BattleBots.Field(
        world.getUID(),
        new BattleBots.Extent(
            Battlefield.cell(field.from()),
            Battlefield.cell(field.to()),
            demo.walk().minY(),
            demo.walk().maxY()),
        Map.of(
            Side.ATTACKERS.key(), spot(demo.bases().attackers()),
            Side.DEFENDERS.key(), spot(demo.bases().defenders())));
  }

  private static Spot spot(WarConfig.Block block) {
    return new Spot(block.x() + 0.5, block.y(), block.z() + 0.5);
  }

  private void begin(CommandSender sender, Request request, Setup.Site site) {
    prepare(site.plot().world());
    var war =
        new DemoWar(
            new Setup(
                new Setup.Tools(context, config, kits),
                site,
                bots,
                new Setup.Forces(request.size(), request.gear(), request.role() == Role.DRILL)));
    running = war;
    clock = context.scheduler().repeatOnMainThread(STEP, STEP, () -> carryOn(sender, request));
    var conquest = war.war().conquest();
    context
        .logger()
        .info(
            "war: began over {} chunks, {} {} automatons a side",
            conquest.tiles().size(),
            request.size(),
            request.gear().key());
    if (sender instanceof Player player && player.isOnline()) {
      war.join(player, request.role().side());
      switch (request.role()) {
        case ATTACK -> player.sendMessage(info(WarCopy.roleAttack()));
        case DEFEND -> player.sendMessage(info(WarCopy.roleDefend()));
        case WATCH, DRILL -> {}
      }
      if (request.role().side() != null) player.sendMessage(info(WarCopy.armTip()));
    }
    var town = config.demo().town().name();
    var needed = String.valueOf(conquest.needed());
    var tiles = String.valueOf(conquest.tiles().size());
    sender.sendMessage(
        info(
            request.role() == Role.DRILL
                ? WarCopy.drillBegan(town, needed, tiles)
                : WarCopy.began(town, needed, tiles)));
  }

  /** Keeps everything but the war out of the world: other modules, mobs, night and weather. */
  private void prepare(World world) {
    context.services().require(SealedWorlds.class).seal(world);
    world.setDifficulty(Difficulty.NORMAL);
    world.setGameRule(GameRules.SPAWN_MOBS, false);
    world.setGameRule(GameRules.ADVANCE_TIME, false);
    world.setGameRule(GameRules.ADVANCE_WEATHER, false);
    var fire = GameRules.FIRE_SPREAD_RADIUS_AROUND_PLAYER;
    world.setGameRule(fire, fireSpreads() ? fire.getDefaultValue() : 0);
    world.setGameRule(GameRules.PVP, true);
    world.setTime(NOON);
    world.setStorm(false);
  }

  /** A war that breaks down is called off, and the town put back, rather than left half running. */
  private void carryOn(CommandSender sender, Request request) {
    var done = false;
    try {
      step(sender, request);
      done = true;
    } catch (IllegalStateException failure) {
      context.logger().error("The demo war broke down", failure);
    } finally {
      // Anything else goes on to the server, which logs it, but ends the war all the same.
      if (!done) callOff(sender);
    }
  }

  private void callOff(CommandSender sender) {
    sender.sendMessage(error(WarCopy.broken()));
    stop();
  }

  private void step(CommandSender sender, Request request) {
    var war = running;
    if (war == null) return;
    war.step()
        .ifPresent(ending -> {
          war.report();
          if (request.role() == Role.DRILL) {
            sender.sendMessage(info(drilled(war.war(), ending, request.size())));
          } else {
            context.logger().info("war: over, {}: {} win", ending, ending.winner());
            war.tell(text(ending));
          }
          stop();
        });
  }

  /** Logs how a drill of {@code size} attackers went, and says it in words. */
  private String drilled(War war, War.Ending ending, int size) {
    var conquest = war.conquest();
    var held = conquest.held(Side.ATTACKERS);
    context
        .logger()
        .info(
            "war: drill over, {}: {} attackers took {} of the {} chunks they need in {} s",
            ending,
            size,
            held,
            conquest.needed(),
            war.seconds());
    var town = config.demo().town().name();
    var clock = WarDisplay.clock(war.seconds());
    return ending.winner() == Side.ATTACKERS
        ? WarCopy.drillWon(town, clock)
        : WarCopy.drillLost(town, clock, String.valueOf(held), String.valueOf(conquest.needed()));
  }

  private String text(War.Ending ending) {
    var town = config.demo().town().name();
    return switch (ending) {
      case CONQUERED -> WarCopy.endingConquered(town);
      case ROUTED -> WarCopy.endingRouted(town);
      case OVERRUN -> WarCopy.endingOverrun(town);
      case HELD -> WarCopy.endingHeld(town);
    };
  }

  /** Ends the war on {@code sender}'s word. */
  int stop(CommandSender sender) {
    if (running == null) {
      sender.sendMessage(error(WarCopy.none()));
      return 0;
    }
    stop();
    sender.sendMessage(info(WarCopy.stopped()));
    return 1;
  }

  /** Ends the running war, if any, sends everyone home and starts putting the town back. */
  private void stop() {
    try {
      dismiss();
    } finally {
      putBack();
    }
  }

  private void putBack() {
    var land = ground;
    if (land == null || !restored.isDone()) return;
    restored =
        land.restore()
            .whenComplete((ignored, failure) -> {
              if (failure == null) ground = null;
              else context.logger().error("The demo town could not be put back", failure);
            });
  }

  private void dismiss() {
    var ticking = clock;
    clock = null;
    if (ticking != null) ticking.cancel();
    var war = running;
    running = null;
    if (war != null) war.close();
  }

  /** The module is going away: ends everything and puts the town back before returning. */
  public void close() {
    try {
      dismiss();
    } finally {
      var land = ground;
      ground = null;
      if (land != null) land.restoreNow();
    }
  }

  private static Component info(String text) {
    return HouseStyle.info(WarCopy.label(), Component.text(text));
  }

  private static Component error(String text) {
    return HouseStyle.error(WarCopy.label(), Component.text(text));
  }
}
