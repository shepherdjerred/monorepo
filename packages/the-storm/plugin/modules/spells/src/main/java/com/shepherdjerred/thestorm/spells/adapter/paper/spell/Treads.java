package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.protection.ProtectedAction;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.adapter.paper.PaperNames;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import com.shepherdjerred.thestorm.spells.domain.geometry.Shapes;
import com.shepherdjerred.thestorm.spells.domain.temporary.Replaceability;
import java.time.Duration;
import org.bukkit.Material;
import org.bukkit.entity.Player;
import org.bukkit.potion.PotionEffectType;

/**
 * Frostwalk (II) and Emberwalk (III): for a while, still liquid around the caster's feet turns
 * solid as they walk, where they may build: water into temporary ice, lava into temporary basalt.
 * Each block reverts on its own to the same water or lava source. Emberwalk's caster resists fire
 * until the last basalt has melted, so nobody is dropped into lava unprotected.
 */
final class Treads implements Spell {

  private final SpellKind kind;
  private final SpellSettings.Stride settings;
  private final Toolbox tools;
  private final Material material;

  Treads(SpellKind kind, SpellSettings.Stride settings, Toolbox tools) {
    if (kind != SpellKind.FROSTWALK && kind != SpellKind.EMBERWALK) {
      throw new IllegalArgumentException("Treads is Frostwalk or Emberwalk, not " + kind);
    }
    this.kind = kind;
    this.settings = settings;
    this.tools = tools;
    this.material =
        PaperNames.solid(settings.material())
            .orElseThrow(
                () -> new IllegalStateException(kind.id() + " material " + settings.material()));
  }

  @Override
  public SpellKind kind() {
    return kind;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    return Result.ok(() -> {
      if (mode() == Replaceability.Mode.LAVA) {
        Magic.potion(
            caster,
            PotionEffectType.FIRE_RESISTANCE,
            settings.durationSeconds() + settings.blockSeconds(),
            0);
      }
      tools
          .lasting()
          .strides()
          .start(caster, kind, Duration.ofSeconds(settings.durationSeconds()), this::solidify);
      tools.fx().cast(kind, Magic.at(caster));
    });
  }

  private Replaceability.Mode mode() {
    return kind == SpellKind.EMBERWALK ? Replaceability.Mode.LAVA : Replaceability.Mode.WATER;
  }

  /**
   * One step: still liquid within the radius at the level under the walker's feet becomes the
   * spell's block, where they may build. Nothing forms while they are in the liquid themselves (no
   * trapping anyone under a lid), nor where a creature is.
   */
  private void solidify(Player walker) {
    var feet = Magic.at(walker).getBlock();
    var under = feet.getRelative(0, -1, 0);
    if (feet.isLiquid() || under.isLiquid() || under.getType() == Material.AIR) {
      return;
    }
    var candidates =
        Aim.blocks(walker.getWorld(), Shapes.cylinder(Aim.pos(under), settings.radius(), 0, 0));
    var eligible = tools.blocks().eligible(candidates, mode());
    var allowed = tools.guard().blocks(walker, ProtectedAction.BUILD, eligible).allowed();
    if (!allowed.isEmpty()) {
      tools
          .blocks()
          .place(allowed, material.createBlockData(), Duration.ofSeconds(settings.blockSeconds()));
    }
  }
}
