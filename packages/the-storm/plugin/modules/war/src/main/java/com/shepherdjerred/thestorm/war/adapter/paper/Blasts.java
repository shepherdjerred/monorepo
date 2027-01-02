package com.shepherdjerred.thestorm.war.adapter.paper;

import com.shepherdjerred.thestorm.war.domain.Side;
import com.shepherdjerred.thestorm.war.domain.WarConfig;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.bukkit.Location;
import org.bukkit.Particle;
import org.bukkit.Sound;
import org.bukkit.block.Block;
import org.bukkit.block.TileState;
import org.bukkit.entity.Entity;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;
import org.bukkit.entity.TNTPrimed;

/** What blows up: bomb arrows, thrown satchels and sappers. */
final class Blasts {

  /** How close a sapper gets before it lights its fuse. */
  private static final double SAPPER_REACH = 3;

  private static final double THROW = 0.9;
  private static final int TICKS = 20;

  private final WarConfig.Arms rules;
  private final Ranks ranks;
  private final Turrets turrets;
  private final Scars scars;
  private final Tags tags;
  private final Map<UUID, Double> fuses = new HashMap<>();
  private int blasts;
  private double harm = 1;

  Blasts(WarConfig.Arms rules, Ranks ranks, Turrets turrets, Ground ground) {
    this.rules = rules;
    this.ranks = ranks;
    this.turrets = turrets;
    this.scars = ground.scars();
    this.tags = ground.tags();
  }

  /** What a war's weapons leave their marks on and with. */
  record Ground(Scars scars, Tags tags) {}

  /** A bomb arrow of {@code level} fired by {@code shooter} landed. */
  void land(Entity arrow, Entity shooter, int level) {
    var at = arrow.getLocation();
    arrow.remove();
    harm = rules.bombBow().harm(level);
    blast(shooter, at, rules.bombBow().potencies().get(level).power());
    harm = 1;
  }

  private void blast(Entity source, Location at, double power) {
    blasts++;
    at.getWorld().createExplosion(source, at, (float) power, false, true);
  }

  /** What the blast going off now multiplies its damage to fighters by. */
  double harm() {
    return harm;
  }

  int count() {
    return blasts;
  }

  void toss(Player player, Side side) {
    var from = player.getEyeLocation();
    var satchel =
        player
            .getWorld()
            .spawn(
                from,
                TNTPrimed.class,
                tnt -> {
                  tnt.setSource(player);
                  tnt.setFuseTicks((int) Math.round(rules.satchel().fuseSeconds() * TICKS));
                  tnt.setYield((float) rules.satchel().power());
                  tags.side(tnt, side);
                });
    satchel.setVelocity(from.getDirection().multiply(THROW));
    player.getWorld().playSound(from, Sound.ENTITY_TNT_PRIMED, 1, 1);
  }

  /**
   * Keeps what a blast must not destroy out of {@code blocks}, and remembers the rest. Signs and
   * chests stay, because what is in them could not be put back; turrets do not.
   */
  void spare(List<Block> blocks) {
    blocks.removeIf(block -> block.getState(false) instanceof TileState && !turrets.is(block));
    scars.remember(blocks);
  }

  /** Burns the sapper's fuse, lighting it beside an enemy; it blows up with its charge. */
  void sap(LivingEntity sapper, Side side, double seconds) {
    var at = sapper.getLocation();
    var fuse = fuses.get(sapper.getUniqueId());
    if (fuse == null) {
      if (ranks.nearestFoe(side, at, SAPPER_REACH).isEmpty()
          && !turrets.foeNear(side, at, SAPPER_REACH)) return;
      fuses.put(sapper.getUniqueId(), rules.satchel().fuseSeconds());
      sapper.getWorld().playSound(at, Sound.ENTITY_CREEPER_PRIMED, 1.5F, 1);
      return;
    }
    sapper
        .getWorld()
        .spawnParticle(Particle.FLAME, at.clone().add(0, 1.2, 0), 8, 0.3, 0.4, 0.3, 0.02);
    if (fuse > seconds) {
      fuses.put(sapper.getUniqueId(), fuse - seconds);
      return;
    }
    fuses.remove(sapper.getUniqueId());
    blast(sapper, at.add(0, 0.5, 0), rules.satchel().power());
    if (!sapper.isDead()) sapper.setHealth(0);
  }

  /** A sapper beaten before it blew up takes its fuse with it. */
  void defuse(UUID sapper) {
    fuses.remove(sapper);
  }
}
