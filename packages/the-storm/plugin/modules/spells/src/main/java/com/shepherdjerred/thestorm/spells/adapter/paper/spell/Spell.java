package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import org.bukkit.entity.Player;

/**
 * One spell's behavior. {@link #prepare} does all targeting and protection checks and changes
 * nothing; only the returned {@link Effect} acts, and the caster pays just before it runs. A
 * refused preparation therefore costs nothing.
 *
 * <p>Implementations are package-private classes in this package, built only by {@link Spells},
 * whose factory table, one line per {@link SpellKind}, is the registry.
 */
public interface Spell {

  SpellKind kind();

  Result<Effect, CastProblem> prepare(Player caster);
}
