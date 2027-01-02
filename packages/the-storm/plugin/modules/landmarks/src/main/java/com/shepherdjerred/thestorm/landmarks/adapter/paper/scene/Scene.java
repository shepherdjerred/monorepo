package com.shepherdjerred.thestorm.landmarks.adapter.paper.scene;

import com.shepherdjerred.thestorm.core.hud.ActionBarChannel;
import com.shepherdjerred.thestorm.landmarks.domain.Bounds;
import com.shepherdjerred.thestorm.landmarks.domain.Crowd;
import com.shepherdjerred.thestorm.landmarks.domain.Spot;
import java.time.Duration;
import java.time.Instant;
import java.util.Comparator;
import java.util.List;
import java.util.function.Consumer;
import java.util.random.RandomGenerator;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import net.kyori.adventure.title.Title;
import org.bukkit.Location;
import org.bukkit.Particle;
import org.bukkit.Sound;
import org.bukkit.World;
import org.bukkit.damage.DamageSource;
import org.bukkit.damage.DamageType;
import org.bukkit.entity.Entity;
import org.bukkit.entity.Mob;
import org.bukkit.entity.Player;

/** One site while its event runs: its spots, its level and those who fight in it. */
public final class Scene {
  private static final Title.Times TIMES =
      Title.Times.times(Duration.ofMillis(300), Duration.ofMillis(2600), Duration.ofMillis(500));

  private static final int RING = 20;

  private final Tools tools;
  private final Spots spots;
  private final int level;
  private final Bounds bounds;
  private List<Player> fighters = List.of();
  private long tick;

  /**
   * Waits for its first tick.
   *
   * @param bounds where its mobs have to stay
   */
  public Scene(Tools tools, Spots spots, int level, Bounds bounds) {
    this.tools = tools;
    this.spots = spots;
    this.level = level;
    this.bounds = bounds;
  }

  /** Takes note of who fights this tick. */
  public void next(List<Player> fighting) {
    fighters = List.copyOf(fighting);
    tick++;
  }

  /** Whether {@code every} ticks have passed again. */
  public boolean beat(int every) {
    return tick % every == 0;
  }

  public Tools tools() {
    return tools;
  }

  public Spots spots() {
    return spots;
  }

  public int level() {
    return level;
  }

  public List<Player> fighters() {
    return fighters;
  }

  /** How many the event is scaled for. */
  public int crowd() {
    return Math.clamp(fighters.size(), 1, Crowd.MOST);
  }

  public Instant now() {
    return tools.context().time().instant();
  }

  public RandomGenerator random() {
    return tools.context().random();
  }

  public World world() {
    return tools.world();
  }

  /** What a hazard does at this level. */
  public double damage(double base) {
    return base * tools.config().difficulty().strength().damage(level);
  }

  /** Spawns a mob that stays in this site. {@code dress} runs before it is in the world. */
  public Mob spawn(EventMobs.Order order, Spot at, Consumer<Mob> dress) {
    return tools.mobs().spawn(order, new EventMobs.Home(at, bounds), dress);
  }

  /** Sends a mob that has nobody to fight after the nearest player. */
  public void chase(Mob mob) {
    if (mob.getTarget() instanceof Player player && !player.isDead()) return;
    var at = at(mob);
    fighters.stream()
        .min(Comparator.comparingDouble(player -> at(player).distance(at)))
        .ifPresent(mob::setTarget);
  }

  public Location location(Spot at) {
    return new Location(world(), at.x(), at.y(), at.z());
  }

  /** Takes an {@link Entity} so a player resolves to where they are. */
  public static Spot at(Entity entity) {
    var at = entity.getLocation();
    return new Spot(at.getX(), at.getY(), at.getZ());
  }

  public void hint(Player player, String text, NamedTextColor color) {
    tools
        .context()
        .hud()
        .actionBars()
        .show(player, ActionBarChannel.Source.LANDMARK, Component.text(text, color));
  }

  public void hint(String text, NamedTextColor color) {
    fighters.forEach(player -> hint(player, text, color));
  }

  public void title(String title, String line) {
    var shown =
        Title.title(
            Component.text(title, NamedTextColor.GOLD),
            Component.text(line, NamedTextColor.WHITE),
            TIMES);
    fighters.forEach(player -> player.showTitle(shown));
  }

  public void sound(Spot at, Sound sound, float pitch) {
    world().playSound(location(at), sound, 1, pitch);
  }

  /** A ring of coloured dust just above a floor. */
  public void circle(Spot at, double radius, Particle.DustOptions dust) {
    for (var k = 0; k < RING; k++) {
      var angle = 2 * Math.PI * k / RING;
      world()
          .spawnParticle(
              Particle.DUST,
              at.x() + Math.cos(angle) * radius,
              at.y() + 0.15,
              at.z() + Math.sin(angle) * radius,
              1,
              0,
              0,
              0,
              0,
              dust);
    }
  }

  /** Lightning inside a room: a bright column and its crack, without the thunder of a real bolt. */
  public void bolt(Spot at) {
    for (var up = 0.0; up < 8; up += 0.4) {
      world()
          .spawnParticle(
              Particle.ELECTRIC_SPARK, at.x(), at.y() + up, at.z(), 3, 0.12, 0.1, 0.12, 0.02);
    }
    world().spawnParticle(Particle.END_ROD, at.x(), at.y() + 0.3, at.z(), 12, 0.3, 0.1, 0.3, 0.12);
    world().playSound(location(at), Sound.ENTITY_LIGHTNING_BOLT_IMPACT, 0.8F, 1.3F);
  }

  /** A blow that armour weakens. */
  public void strike(Player player, double damage) {
    player.damage(damage, DamageSource.builder(DamageType.MOB_ATTACK).build());
  }

  public void shock(Player player, double damage) {
    player.damage(damage, DamageSource.builder(DamageType.LIGHTNING_BOLT).build());
  }
}
