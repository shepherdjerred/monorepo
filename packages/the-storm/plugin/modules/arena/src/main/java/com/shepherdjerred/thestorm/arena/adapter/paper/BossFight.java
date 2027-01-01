package com.shepherdjerred.thestorm.arena.adapter.paper;

import com.shepherdjerred.thestorm.arena.domain.ArenaCopy;
import com.shepherdjerred.thestorm.arena.domain.boss.BossTactics;
import com.shepherdjerred.thestorm.arena.domain.boss.HeartState;
import com.shepherdjerred.thestorm.arena.domain.geometry.BlockPos;
import com.shepherdjerred.thestorm.arena.domain.geometry.Point;
import com.shepherdjerred.thestorm.arena.domain.wave.AbilitySpec;
import com.shepherdjerred.thestorm.arena.domain.wave.AbilityType;
import com.shepherdjerred.thestorm.arena.domain.wave.BarColor;
import com.shepherdjerred.thestorm.arena.domain.wave.BossOrder;
import com.shepherdjerred.thestorm.core.boss.AbilityClock;
import com.shepherdjerred.thestorm.core.boss.Push;
import com.shepherdjerred.thestorm.core.boss.Targets;
import java.time.Instant;
import java.util.ArrayDeque;
import java.util.Collection;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import net.kyori.adventure.bossbar.BossBar;
import net.kyori.adventure.text.Component;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.Particle;
import org.bukkit.Sound;
import org.bukkit.attribute.Attribute;
import org.bukkit.block.data.BlockData;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;
import org.bukkit.potion.PotionEffect;
import org.bukkit.potion.PotionEffectType;
import org.bukkit.util.Vector;
import org.jspecify.annotations.Nullable;

/**
 * A boss in play: its health bar, its abilities on their cooldowns and, for the Creaking, its
 * heart. Main thread only.
 */
final class BossFight {

  private static final int TICKS_PER_SECOND = 20;

  private final LivingEntity entity;
  private final BossOrder order;
  private final ArenaWorld arena;
  private final BossBar bar;
  private final BossMechanics mechanics;
  private final Set<UUID> viewers = new HashSet<>();
  private AbilityClock<AbilitySpec> clock;
  private Optional<HeartState> heart;
  private int heartSpot;
  private @Nullable BlockData replaced;

  private record Cast(AbilitySpec ability, Point origin, Instant resolvesAt) {}

  private final ArrayDeque<AbilitySpec> queued = new ArrayDeque<>();
  private Optional<Cast> cast = Optional.empty();
  private boolean enraged;

  BossFight(LivingEntity entity, BossOrder order, ArenaWorld arena, Instant now) {
    this.entity = entity;
    this.order = order;
    this.arena = arena;
    this.mechanics = new BossMechanics(entity, order, arena);
    this.bar =
        BossBar.bossBar(
            Component.text(order.boss().name()),
            1,
            color(order.boss().bar()),
            BossBar.Overlay.PROGRESS);
    var abilities = BossTactics.abilities(order.boss().abilities(), order.players(), false);
    this.clock = AbilityClock.start(abilities, AbilitySpec::cooldown, now);
    this.heart =
        abilities.stream()
            .filter(ability -> ability.type() == AbilityType.HEART)
            .findFirst()
            .map(HeartState::of);
    this.heartSpot = arena.randomMobSpawn();
    if (heart.isPresent()) {
      placeHeart();
    }
  }

  LivingEntity entity() {
    return entity;
  }

  String name() {
    return order.boss().name();
  }

  boolean alive() {
    return entity.isValid() && !entity.isDead();
  }

  /** Whether only breaking its heart can hurt the boss. */
  boolean guardedByHeart() {
    return heart.isPresent();
  }

  /** Updates the health bar for {@code audience} and uses any abilities that are ready. */
  void tick(Instant now, Collection<Player> fighters, Collection<Player> audience) {
    updateBar(audience);
    if (!alive()) {
      return;
    }
    var damageScale = order.damage() * (enraged ? 1.2 : 1.0);
    mechanics.tick(now, fighters, heart.map(_ -> arena.mobSpawnBlock(heartSpot)), damageScale);
    if (mechanics.isStunned(now)) {
      return;
    }
    var maximum = entity.getAttribute(Attribute.MAX_HEALTH);
    if (!enraged && maximum != null && entity.getHealth() <= maximum.getValue() * 0.4) {
      enraged = true;
      clock =
          AbilityClock.start(
              BossTactics.abilities(order.boss().abilities(), order.players(), true),
              AbilitySpec::cooldown,
              now);
      fighters.forEach(player -> Texts.info(player, ArenaCopy.bossEnraged(name())));
    }
    var fired = clock.fire(now);
    clock = fired.clock();
    for (var ability : fired.due()) {
      if (!queued.contains(ability)
          && cast.stream().noneMatch(pending -> pending.ability().equals(ability))) {
        queued.addLast(ability);
      }
    }
    if (cast.isPresent()) {
      var pending = cast.orElseThrow();
      mark(pending);
      if (!now.isBefore(pending.resolvesAt())) {
        use(pending.ability(), fighters, pending.origin(), now);
        cast = Optional.empty();
      }
    } else if (!queued.isEmpty()) {
      var ability = queued.removeFirst();
      cast = Optional.of(new Cast(ability, Places.point(entity.getLocation()), now.plusSeconds(2)));
      fighters.forEach(player ->
          Texts.info(
              player, ArenaCopy.bossWarningLine(name(), BossTactics.warning(ability.type()))));
      mark(cast.orElseThrow());
    }
  }

  private void mark(Cast pending) {
    if (pending.ability().radius() == 0) {
      return;
    }
    var origin = pending.origin();
    for (var i = 0; i < 32; i++) {
      var angle = i * Math.PI * 2 / 32;
      entity
          .getWorld()
          .spawnParticle(
              Particle.FLAME,
              new Location(
                  entity.getWorld(),
                  origin.x() + Math.cos(angle) * pending.ability().radius(),
                  origin.y() + 0.2,
                  origin.z() + Math.sin(angle) * pending.ability().radius()),
              1,
              0,
              0,
              0,
              0);
    }
  }

  private void updateBar(Collection<Player> audience) {
    var max = entity.getAttribute(Attribute.MAX_HEALTH);
    var progress = max == null || !alive() ? 0 : entity.getHealth() / max.getValue();
    bar.progress((float) Math.clamp(progress, 0, 1));
    var current = new HashSet<UUID>();
    for (var player : audience) {
      current.add(player.getUniqueId());
      arena.bossBars().show(player, bar);
    }
    viewers.stream().filter(id -> !current.contains(id)).forEach(this::hide);
    viewers.clear();
    viewers.addAll(current);
  }

  private void use(AbilitySpec ability, Collection<Player> fighters, Point origin, Instant now) {
    var positions = positions(fighters);
    var from = Places.fighter(origin);
    switch (ability.type()) {
      case LIGHTNING_AURA -> {
        Targets.within(from, positions, ability.radius())
            .forEach(id -> strike(player(fighters, id), ability.power()));
        mechanics.onLightningCast(fighters, now);
      }
      case CHAIN_LIGHTNING -> {
        Targets.chain(from, positions, ability.radius(), ability.count())
            .forEach(id -> strike(player(fighters, id), ability.power()));
        mechanics.onLightningCast(fighters, now);
      }
      case DISORIENT ->
          Targets.within(from, positions, ability.radius())
              .forEach(id -> disorient(player(fighters, id), ability.power()));
      case SUMMON_ADDS ->
          arena.summon(
              ability.summon().orElseThrow(),
              ability.count(),
              entity.getLocation(),
              order.damage());
      case KNOCKBACK_SLAM ->
          Targets.within(from, positions, ability.radius())
              .forEach(id -> slam(player(fighters, id), origin, ability.power()));
      case SHIELD_BREAK ->
          Targets.within(from, positions, ability.radius())
              .forEach(id -> breakShield(player(fighters, id), ability.power()));
      case HEART -> moveHeart();
      case SOLAR_OBELISKS,
          GALE_BARRIER,
          HALL_OF_MIRRORS,
          ROOT_SNARE,
          STORM_CONDUITS,
          PILLAR_CHARGE,
          SHOCKWAVE_RINGS,
          SCULK_RESONANCE ->
          mechanics.trigger(ability, fighters, origin, now);
    }
  }

  boolean hitStructure(BlockPos pos, Player hitter, Collection<Player> fighters, Instant now) {
    return mechanics.hitStructure(pos, hitter, fighters, now);
  }

  BossMechanics.DamageDecision onDamaged(
      Player attacker, boolean melee, Collection<Player> fighters, Instant now) {
    return mechanics.onBossDamaged(attacker, melee, fighters, now);
  }

  boolean isMirage(org.bukkit.entity.Entity candidate) {
    return mechanics.isMirage(candidate);
  }

  void popMirage(LivingEntity mirage, Player attacker) {
    mechanics.popMirage(mirage, attacker);
  }

  boolean isFallImmune(UUID player, Instant now) {
    return mechanics.isFallImmune(player, now);
  }

  private static Map<UUID, com.shepherdjerred.thestorm.core.boss.Point> positions(
      Collection<Player> fighters) {
    var positions = new HashMap<UUID, com.shepherdjerred.thestorm.core.boss.Point>();
    fighters.forEach(player ->
        positions.put(player.getUniqueId(), Places.fighter(Places.point(Places.at(player)))));
    return positions;
  }

  private static Player player(Collection<Player> fighters, UUID id) {
    return fighters.stream()
        .filter(player -> player.getUniqueId().equals(id))
        .findFirst()
        .orElseThrow(() -> new IllegalStateException("targets come from the fighters"));
  }

  private void strike(Player target, double damage) {
    target.getWorld().strikeLightningEffect(Places.at(target));
    target.damage(damage * order.damage() * (enraged ? 1.2 : 1), entity);
  }

  private static void disorient(Player target, double seconds) {
    var ticks = (int) Math.round(seconds * TICKS_PER_SECOND);
    target.addPotionEffect(new PotionEffect(PotionEffectType.NAUSEA, ticks, 0));
    target.addPotionEffect(new PotionEffect(PotionEffectType.SLOWNESS, ticks, 1));
  }

  private void slam(Player target, Point origin, double strength) {
    var push =
        Push.away(
            Places.fighter(origin), Places.fighter(Places.point(Places.at(target))), strength);
    target.damage(strength * 2 * order.damage() * (enraged ? 1.2 : 1), entity);
    target.setVelocity(new Vector(push.x(), push.y(), push.z()));
  }

  private static void breakShield(Player target, double seconds) {
    target.setCooldown(Material.SHIELD, (int) Math.round(seconds * TICKS_PER_SECOND));
    target.getWorld().playSound(Places.at(target), Sound.ITEM_SHIELD_BREAK, 1, 1);
  }

  /** Whether {@code block} is the boss's heart. */
  boolean isHeart(BlockPos block) {
    return heart.isPresent() && arena.mobSpawnBlock(heartSpot).equals(block);
  }

  /**
   * A fighter hit the heart. Returns true if it broke: the boss loses its share of max health and
   * the heart grows back elsewhere.
   */
  boolean hitHeart() {
    var state = heart.orElseThrow(() -> new IllegalStateException("this boss has no heart"));
    var hit = state.hit();
    heart = Optional.of(hit.heart());
    return switch (hit) {
      case HeartState.Hit.Cracked _ -> {
        entity.getWorld().playSound(entity.getLocation(), Sound.BLOCK_CREAKING_HEART_HIT, 1, 1);
        yield false;
      }
      case HeartState.Hit.Broken broken -> {
        var max = entity.getAttribute(Attribute.MAX_HEALTH);
        var lost = (max == null ? entity.getHealth() : max.getValue()) * broken.damageFraction();
        entity.setHealth(Math.max(0, entity.getHealth() - lost));
        moveHeart();
        yield true;
      }
    };
  }

  private void moveHeart() {
    if (heart.isEmpty()) {
      return;
    }
    removeHeart();
    heartSpot = arena.relocate(heartSpot);
    placeHeart();
  }

  private void placeHeart() {
    var block = arena.block(arena.mobSpawnBlock(heartSpot));
    replaced = block.getBlockData();
    arena.setBlock(arena.mobSpawnBlock(heartSpot), Material.CREAKING_HEART);
  }

  private void removeHeart() {
    var previous = replaced;
    if (previous != null) {
      arena.setBlock(arena.mobSpawnBlock(heartSpot), previous);
      replaced = null;
    }
  }

  /** Ends the fight: the bar disappears, hazards clear and any temporary blocks are put back. */
  void end() {
    viewers.forEach(this::hide);
    viewers.clear();
    mechanics.end();
    removeHeart();
    heart = Optional.empty();
  }

  private void hide(UUID id) {
    var player = entity.getServer().getPlayer(id);
    if (player != null) arena.bossBars().hide(player, bar);
  }

  private static BossBar.Color color(BarColor color) {
    return switch (color) {
      case PINK -> BossBar.Color.PINK;
      case BLUE -> BossBar.Color.BLUE;
      case RED -> BossBar.Color.RED;
      case GREEN -> BossBar.Color.GREEN;
      case YELLOW -> BossBar.Color.YELLOW;
      case PURPLE -> BossBar.Color.PURPLE;
      case WHITE -> BossBar.Color.WHITE;
    };
  }
}
