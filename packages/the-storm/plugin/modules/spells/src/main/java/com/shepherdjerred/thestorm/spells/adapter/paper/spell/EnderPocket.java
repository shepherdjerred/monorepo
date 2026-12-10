package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import org.bukkit.entity.Player;

/**
 * Ender Pocket (II): opens the caster's own ender chest wherever they are. It moves no items by
 * itself and creates none; the ender chest is the same one any ender chest block opens.
 */
final class EnderPocket implements Spell {

  private final Toolbox tools;

  EnderPocket(Toolbox tools) {
    this.tools = tools;
  }

  @Override
  public SpellKind kind() {
    return SpellKind.ENDERPOCKET;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    return Result.ok(() -> {
      caster.openInventory(caster.getEnderChest());
      tools.fx().cast(kind(), caster.getEyeLocation());
    });
  }
}
