package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.protection.ProtectedAction;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.adapter.paper.Harm;
import com.shepherdjerred.thestorm.spells.adapter.paper.PaperNames;
import com.shepherdjerred.thestorm.spells.adapter.paper.SpellProjectiles;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import com.shepherdjerred.thestorm.spells.domain.geometry.Shapes;
import com.shepherdjerred.thestorm.spells.domain.temporary.Replaceability;
import java.time.Duration;
import java.util.Optional;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.block.Block;
import org.bukkit.entity.Player;
import org.bukkit.entity.Snowball;
import org.bukkit.potion.PotionEffectType;

/**
 * Frostbolt (II): a bolt of frost that hurts and slows what it hits. Still water it skims over
 * turns to temporary ice for a while, where the caster may build and no creature is in the way.
 */
final class Frostbolt implements Spell {

  /** How far above the water the bolt may fly and still freeze it, in blocks. */
  private static final int SKIM_HEIGHT = 2;

  private final SpellSettings.Frostbolt settings;
  private final Toolbox tools;
  private final Material ice;

  Frostbolt(SpellSettings.Frostbolt settings, Toolbox tools) {
    this.settings = settings;
    this.tools = tools;
    this.ice =
        PaperNames.solid(settings.iceMaterial())
            .orElseThrow(
                () -> new IllegalStateException("frostbolt material " + settings.iceMaterial()));
  }

  @Override
  public SpellKind kind() {
    return SpellKind.FROSTBOLT;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    var blow =
        Harm.Blow.none()
            .withDamage(settings.damage())
            .withPotion(
                PotionEffectType.SLOWNESS,
                Magic.ticks(settings.slowSeconds()),
                settings.slowAmplifier());
    return Bolts.thrown(
        tools,
        caster,
        new SpellProjectiles.Shot(
            kind(),
            Snowball.class,
            Optional.empty(),
            settings.speed(),
            Bolts.LIFETIME,
            (target, heading) -> blow,
            this::skim));
  }

  /** Ices the still water surface just under the bolt, where the caster may build. */
  private void skim(Player caster, Location where) {
    var surface = surface(where.getBlock());
    if (surface.isEmpty()) {
      return;
    }
    var candidates =
        Aim.blocks(where.getWorld(), Shapes.platform(Aim.pos(surface.get()), 3)).stream()
            .filter(water -> water.getRelative(0, 1, 0).getType().isAir())
            .toList();
    var water = tools.blocks().eligible(candidates, Replaceability.Mode.WATER);
    var allowed = tools.guard().blocks(caster, ProtectedAction.BUILD, water).allowed();
    if (!allowed.isEmpty()) {
      tools
          .blocks()
          .place(allowed, ice.createBlockData(), Duration.ofSeconds(settings.iceSeconds()));
    }
  }

  /** The topmost water block at or up to {@link #SKIM_HEIGHT} below {@code at}. */
  private static Optional<Block> surface(Block at) {
    for (var down = 0; down <= SKIM_HEIGHT; down++) {
      var block = at.getRelative(0, -down, 0);
      if (block.getType() == Material.WATER) {
        return Optional.of(block);
      }
      if (!block.getType().isAir()) {
        return Optional.empty();
      }
    }
    return Optional.empty();
  }
}
