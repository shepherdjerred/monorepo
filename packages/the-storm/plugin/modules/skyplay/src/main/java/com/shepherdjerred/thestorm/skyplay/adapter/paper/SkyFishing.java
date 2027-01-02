package com.shepherdjerred.thestorm.skyplay.adapter.paper;

import com.shepherdjerred.thestorm.core.hud.ActionBarChannel;
import com.shepherdjerred.thestorm.core.hud.ActionBarChannel.Source;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.players.Humans;
import com.shepherdjerred.thestorm.core.schedule.Cancellable;
import com.shepherdjerred.thestorm.core.world.ArenaSessions;
import com.shepherdjerred.thestorm.shards.app.StormShards;
import com.shepherdjerred.thestorm.skygear.app.SkyMaterials;
import com.shepherdjerred.thestorm.skyplay.domain.SkyplayCopy;
import com.shepherdjerred.thestorm.skyplay.domain.fishing.FishingConfig;
import com.shepherdjerred.thestorm.skyplay.domain.fishing.Line;
import com.shepherdjerred.thestorm.spells.app.SpellScrolls;
import java.time.Duration;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.function.Predicate;
import java.util.random.RandomGenerator;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.GameMode;
import org.bukkit.Location;
import org.bukkit.Particle;
import org.bukkit.Sound;
import org.bukkit.SoundCategory;
import org.bukkit.Statistic;
import org.bukkit.Tag;
import org.bukkit.entity.Entity;
import org.bukkit.entity.ExperienceOrb;
import org.bukkit.entity.FishHook;
import org.bukkit.entity.Item;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.HandlerList;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerFishEvent;
import org.bukkit.event.player.PlayerFishEvent.State;
import org.bukkit.util.Vector;

/**
 * Fishing in the void. Vanilla lets a hook fall until the server takes it back, so here one that
 * has dropped over open void hangs there until it is reeled in.
 *
 * <p>A catch is announced as an ordinary caught fish, so skills, quests and seasons count it, and
 * it lands at the angler's feet, because anything that flies up from the hook can fall back down.
 */
public final class SkyFishing implements Listener {

  private static final Duration TICK = Duration.ofMillis(50);

  /** The longest wait vanilla gives a hook, in ticks; skills shorten it on the hook. */
  private static final double USUAL_WAIT = 600;

  private static final int MOST_EXPERIENCE = 6;

  private final FishingConfig config;
  private final VoidStock stock;
  private final RandomGenerator random;
  private final Around around;
  private final Map<UUID, Cast> casts = new HashMap<>();

  /** What fishing needs to know and say about a player. */
  record Around(Predicate<Player> mayFish, ActionBarChannel bars) {}

  SkyFishing(FishingConfig config, VoidStock stock, RandomGenerator random, Around around) {
    this.config = config;
    this.stock = stock;
    this.random = random;
    this.around = around;
  }

  /** What stops the fishing again. */
  public record Running(SkyFishing fishing, Cancellable ticking) {
    public void stop() {
      ticking.cancel();
      HandlerList.unregisterAll(fishing);
      fishing.close();
    }
  }

  /** Lets players fish below {@code world}. */
  public static Running start(ModuleContext context, FishingConfig config, String world) {
    var services = context.services();
    var prizes =
        new Prizes(
            new Prizes.Makers(
                services.require(SkyMaterials.class),
                services.require(StormShards.class),
                services.require(SpellScrolls.class)),
            context.random());
    Predicate<Player> mayFish =
        player ->
            Humans.isHuman(player)
                && player.getGameMode() == GameMode.SURVIVAL
                && player.getWorld().getName().equals(world)
                && services
                    .find(ArenaSessions.class)
                    .filter(arena -> arena.contains(player.getUniqueId()))
                    .isEmpty();
    var fishing =
        new SkyFishing(
            config,
            new VoidStock(config, prizes, context.random()),
            context.random(),
            new Around(mayFish, context.hud().actionBars()));
    var plugin = context.plugin();
    plugin.getServer().getPluginManager().registerEvents(fishing, plugin);
    return new Running(fishing, context.scheduler().repeatOnMainThread(TICK, TICK, fishing::tick));
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onCast(PlayerFishEvent event) {
    var player = event.getPlayer();
    var hand = event.getHand();
    if (event.getState() != State.FISHING || hand == null || !around.mayFish().test(player)) {
      return;
    }
    var before = casts.put(player.getUniqueId(), new Cast(player, event.getHook(), hand));
    if (before != null) {
      before.close();
    }
  }

  /** First, so that nothing takes a hanging hook for one that has caught a creature. */
  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  void onReel(PlayerFishEvent event) {
    var id = event.getPlayer().getUniqueId();
    var cast = casts.get(id);
    if (cast == null || !cast.hook().equals(event.getHook()) || event.getState() == State.FISHING) {
      return;
    }
    casts.remove(id);
    var line = cast.line();
    if (line.isEmpty()) {
      return;
    }
    event.setCancelled(true);
    if (line.orElseThrow().biting()) {
      land(cast);
    }
    cast.close();
  }

  void tick() {
    for (var cast : List.copyOf(casts.values())) {
      if (!cast.hook().isValid()) {
        drop(cast);
      } else if (cast.line().isPresent()) {
        wait(cast, cast.line().orElseThrow());
      } else {
        sink(cast);
      }
    }
  }

  private void drop(Cast cast) {
    casts.remove(cast.angler().getUniqueId());
    cast.close();
  }

  /** Hangs the hook once it is low enough over nothing; one that hit something stays vanilla's. */
  private void sink(Cast cast) {
    var hook = cast.hook();
    if (hook.getState() != FishHook.HookState.UNHOOKED || hook.isOnGround()) {
      casts.remove(cast.angler().getUniqueId());
      return;
    }
    if (hook.getY() > cast.angler().getY() - config.depth() || !overVoid(hook.getLocation())) {
      return;
    }
    var share = hook.getMaxWaitTime() / USUAL_WAIT;
    cast.hang(new Line(config.bite(), new Line.Help(cast.lure(), share), random));
    say(cast.angler(), Component.text(SkyplayCopy.fishingCast(), NamedTextColor.GRAY));
  }

  private static boolean overVoid(Location at) {
    var world = at.getWorld();
    for (var y = at.getBlockY(); y >= world.getMinHeight(); y--) {
      if (!world.getBlockAt(at.getBlockX(), y, at.getBlockZ()).isEmpty()) {
        return false;
      }
    }
    return true;
  }

  private void wait(Cast cast, Line line) {
    switch (line.tick()) {
      case NONE -> {}
      case BITE -> {
        cast.pull(true);
        var at = cast.hook().getLocation();
        at.getWorld().spawnParticle(Particle.CLOUD, at, 12, 0.2, 0.1, 0.2, 0.05);
        sound(cast.angler(), Sound.ENTITY_FISHING_BOBBER_SPLASH, 1.4f);
        say(cast.angler(), Component.text(SkyplayCopy.fishingBite(), NamedTextColor.YELLOW));
      }
      case GOT_AWAY -> {
        cast.pull(false);
        say(cast.angler(), Component.text(SkyplayCopy.fishingGotAway(), NamedTextColor.GRAY));
      }
    }
  }

  private void land(Cast cast) {
    var player = cast.angler();
    // Entity's location, not OfflinePlayer's nullable one: an angler is always somewhere.
    Entity body = player;
    var feet = body.getLocation();
    var world = body.getWorld();
    var item =
        world.dropItem(
            feet,
            stock.draw(cast.luck()),
            dropped -> {
              dropped.setVelocity(new Vector());
              dropped.setPickupDelay(0);
              // Their own drop, so a private claim lets them have it.
              dropped.setThrower(player.getUniqueId());
            });
    var caught = new PlayerFishEvent(player, item, cast.hook(), cast.hand(), State.CAUGHT_FISH);
    caught.setExpToDrop(1 + random.nextInt(MOST_EXPERIENCE));
    if (!caught.callEvent()) {
      item.remove();
      return;
    }
    if (caught.getExpToDrop() > 0) {
      world.spawn(feet, ExperienceOrb.class, orb -> orb.setExperience(caught.getExpToDrop()));
    }
    player.damageItemStack(cast.hand(), 1);
    announce(player, item);
  }

  private void announce(Player player, Item item) {
    var stack = item.getItemStack();
    if (Tag.ITEMS_FISHES.isTagged(stack.getType())) {
      player.incrementStatistic(Statistic.FISH_CAUGHT);
    }
    sound(player, Sound.ENTITY_FISHING_BOBBER_RETRIEVE, 1.2f);
    say(
        player,
        Component.text(SkyplayCopy.fishingCaught(stack.getAmount()), NamedTextColor.GREEN)
            .appendSpace()
            .append(stack.effectiveName()));
  }

  private void say(Player player, Component message) {
    around.bars().show(player, Source.ABILITY, message);
  }

  private static void sound(Player player, Sound sound, float pitch) {
    player.playSound(player, sound, SoundCategory.PLAYERS, 0.6f, pitch);
  }

  void close() {
    casts.values().forEach(Cast::close);
    casts.clear();
  }
}
