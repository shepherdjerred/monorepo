package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.protection.ProtectedAction;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.adapter.paper.SpellFlight;
import com.shepherdjerred.thestorm.spells.adapter.paper.Summons;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import io.papermc.paper.datacomponent.item.ResolvableProfile;
import java.time.Duration;
import org.bukkit.entity.Mannequin;
import org.bukkit.entity.Player;

/**
 * Astral Projection (IV): the caster's body stays behind as a mannequin while their invisible
 * spirit floats for a few seconds, never in spectator mode and never past its tether, into land
 * they may build on only ({@link SpellFlight}). Any hit on the body, or the time running out,
 * returns the spirit to it. Refused in arenas and while already aloft, and where the caster stands
 * on land they may not build on.
 */
final class Astral implements Spell {

  /** The body outlasts the projection a little, so the projection always ends first. */
  private static final Duration BODY_GRACE = Duration.ofSeconds(2);

  private final SpellSettings.Astral settings;
  private final Toolbox tools;

  Astral(SpellSettings.Astral settings, Toolbox tools) {
    this.settings = settings;
    this.tools = tools;
  }

  @Override
  public SpellKind kind() {
    return SpellKind.ASTRAL;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    var refusal = tools.flight().refusal(caster);
    if (refusal.isPresent()) {
      return Result.err(CastProblem.refused(refusal.get()));
    }
    var at = Magic.at(caster);
    var denial = tools.guard().denial(caster, ProtectedAction.BUILD, at);
    if (denial.isPresent()) {
      return Result.err(new CastProblem.Protected(denial.get()));
    }
    var lasts = Duration.ofSeconds(settings.durationSeconds());
    var spec =
        new Summons.Spec<>(
            kind(),
            Mannequin.class,
            lasts.plus(BODY_GRACE),
            1,
            Summons.Hurt.VANISHES,
            0,
            body -> {
              body.setProfile(ResolvableProfile.resolvableProfile(caster.getPlayerProfile()));
              body.setImmovable(true);
            },
            Summons.Behaviour.none());
    return Result.ok(
        new Effect() {
          @Override
          public void beforeCommit(Runnable commit, Runnable failed) {
            if (tools.flight().refusal(caster).isPresent()) {
              failed.run();
              return;
            }
            tools
                .summons()
                .summon(caster, at, spec)
                .ifPresentOrElse(
                    body -> {
                      tools
                          .flight()
                          .project(
                              caster,
                              kind(),
                              lasts,
                              new SpellFlight.Tether(body, settings.tether()));
                      commit.run();
                    },
                    failed);
          }

          @Override
          public void apply() {
            tools.harm().breakStealth(caster);
            tools.fx().cast(kind(), Magic.chest(caster));
          }
        });
  }
}
