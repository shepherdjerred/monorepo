package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import org.bukkit.entity.Player;

/** Opens a portable crafting table. */
final class Workbench implements Spell {

  private final Toolbox tools;

  Workbench(Toolbox tools) {
    this.tools = tools;
  }

  @Override
  public SpellKind kind() {
    return SpellKind.WORKBENCH;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    return Result.ok(
        new Effect() {
          @Override
          public void beforeCommit(Runnable commit, Runnable failed) {
            if (!tools.openWorkbench().test(caster)) {
              failed.run();
              return;
            }
            commit.run();
          }

          @Override
          public void apply() {
            tools.fx().cast(kind(), Magic.at(caster));
          }
        });
  }
}
