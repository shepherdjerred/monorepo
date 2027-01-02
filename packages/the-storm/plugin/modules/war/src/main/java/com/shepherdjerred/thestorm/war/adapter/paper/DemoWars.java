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
    WATCH;

    @Nullable Side side() {
      return switch (this) {
        case ATTACK -> Side.ATTACKERS;
        case DEFEND -> Side.DEFENDERS;
        case WATCH -> null;
      };
    }
  }

  private final ModuleContext context;
  private final WarConfig config;
  private final BattleBots bots;
  private final WarKits kits;
  private @Nullable CompletableFuture<BattleBots.Survey> survey;
  private boolean preparing;
  private @Nullable DemoWar running;
  private @Nullable Cancellable clock;

  public DemoWars(ModuleContext context, WarConfig config, BattleBots bots) {
    this.context = context;
    this.config = config;
    this.bots = bots;
    this.kits =
        new WarKits(
            new NamespacedKey(context.plugin(), "war_cap_armor"), new Tags(context.plugin()));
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
    preparing = true;
    var ground = mapped();
    if (!ground.isDone()) sender.sendMessage(info(WarCopy.preparing(config.demo().town().name())));
    var _ =
        ground
            .thenAcceptAsync(
                survey -> begin(sender, request, new Setup.Site(world, survey)),
                context.scheduler().mainThread())
            .whenComplete((ignored, failure) -> {
              preparing = false;
              if (failure == null) return;
              stop();
              fail(sender, failure);
            });
    return 1;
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
    prepare(site.world());
    var war =
        new DemoWar(
            new Setup(
                new Setup.Tools(context, config, kits),
                site,
                bots,
                new Setup.Forces(request.size(), request.gear())));
    running = war;
    clock = context.scheduler().repeatOnMainThread(STEP, STEP, this::step);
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
        case WATCH -> {}
      }
      if (request.role() != Role.WATCH) player.sendMessage(info(WarCopy.armTip()));
    }
    sender.sendMessage(
        info(
            WarCopy.began(
                config.demo().town().name(),
                String.valueOf(conquest.needed()),
                String.valueOf(conquest.tiles().size()))));
  }

  /** Keeps everything but the war out of the world: other modules, mobs, night and weather. */
  private void prepare(World world) {
    context.services().require(SealedWorlds.class).seal(world);
    world.setDifficulty(Difficulty.NORMAL);
    world.setGameRule(GameRules.SPAWN_MOBS, false);
    world.setGameRule(GameRules.ADVANCE_TIME, false);
    world.setGameRule(GameRules.ADVANCE_WEATHER, false);
    world.setGameRule(GameRules.FIRE_SPREAD_RADIUS_AROUND_PLAYER, 0);
    world.setGameRule(GameRules.PVP, true);
    world.setTime(NOON);
    world.setStorm(false);
  }

  private void step() {
    var war = running;
    if (war == null) return;
    war.step()
        .ifPresent(ending -> {
          war.report();
          context.logger().info("war: over, {}: {} win", ending, ending.winner());
          war.tell(text(ending));
          stop();
        });
  }

  private String text(War.Ending ending) {
    var town = config.demo().town().name();
    return switch (ending) {
      case CONQUERED -> WarCopy.endingConquered(town);
      case ROUTED -> WarCopy.endingRouted(town);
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

  /** Ends the running war, if any, and puts everyone and everything back. */
  public void stop() {
    var ticking = clock;
    clock = null;
    if (ticking != null) ticking.cancel();
    var war = running;
    running = null;
    if (war != null) war.close();
  }

  private static Component info(String text) {
    return HouseStyle.info(WarCopy.label(), Component.text(text));
  }

  private static Component error(String text) {
    return HouseStyle.error(WarCopy.label(), Component.text(text));
  }
}
