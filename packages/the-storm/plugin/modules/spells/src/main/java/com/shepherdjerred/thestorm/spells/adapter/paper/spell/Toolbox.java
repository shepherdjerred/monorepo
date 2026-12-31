package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.world.BlockChanges;
import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import com.shepherdjerred.thestorm.spells.adapter.paper.Allies;
import com.shepherdjerred.thestorm.spells.adapter.paper.Fx;
import com.shepherdjerred.thestorm.spells.adapter.paper.Guard;
import com.shepherdjerred.thestorm.spells.adapter.paper.Harm;
import com.shepherdjerred.thestorm.spells.adapter.paper.Lasting;
import com.shepherdjerred.thestorm.spells.adapter.paper.MobControl;
import com.shepherdjerred.thestorm.spells.adapter.paper.Say;
import com.shepherdjerred.thestorm.spells.adapter.paper.SpellFlight;
import com.shepherdjerred.thestorm.spells.adapter.paper.SpellProjectiles;
import com.shepherdjerred.thestorm.spells.adapter.paper.SpellState;
import com.shepherdjerred.thestorm.spells.adapter.paper.Spellbinds;
import com.shepherdjerred.thestorm.spells.adapter.paper.Summons;
import com.shepherdjerred.thestorm.spells.adapter.paper.Targets;
import com.shepherdjerred.thestorm.spells.adapter.paper.Teleports;
import com.shepherdjerred.thestorm.spells.adapter.paper.TemporaryBlocks;
import com.shepherdjerred.thestorm.spells.adapter.paper.Waypoints;
import com.shepherdjerred.thestorm.spells.adapter.paper.WispLights;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import java.time.InstantSource;
import java.util.function.Predicate;
import java.util.random.RandomGenerator;
import org.bukkit.Server;
import org.bukkit.entity.Player;

/**
 * What spells share: targeting, the protection guard, safe teleports, temporary blocks, runtime
 * state, Marks, effects, the clock and randomness; spell projectiles, mob control, allies and
 * following lights; and {@link Lasting}: zones that pulse, telegraphed strikes, timed attribute
 * modifiers and per-tick movement buffs; temporary {@link Summons} and {@link SpellFlight}; and
 * {@link Spellbinds}: personal storms, tethers and projectiles held in the air.
 */
public record Toolbox(
    Targets targets,
    Guard guard,
    Harm harm,
    Teleports teleports,
    TemporaryBlocks blocks,
    SpellState state,
    Waypoints waypoints,
    Fx fx,
    Say say,
    Server server,
    InstantSource time,
    RandomGenerator random,
    SealedWorlds sealed,
    BlockChanges changes,
    // Spells batch 2
    SpellProjectiles projectiles,
    MobControl mobs,
    Allies allies,
    WispLights lights,
    // Spells batch 3
    Lasting lasting,
    // Spells batch 4
    Summons summons,
    SpellFlight flight,
    // Spells batch 5
    Spellbinds binds,
    // Spells batch 1
    Predicate<Player> openWorkbench) {

  /** The same, with {@link #harm()} counting what lands as {@code kind}'s. */
  Toolbox forSpell(SpellKind kind) {
    return new Toolbox(
        targets,
        guard,
        harm.of(kind),
        teleports,
        blocks,
        state,
        waypoints,
        fx,
        say,
        server,
        time,
        random,
        sealed,
        changes,
        projectiles,
        mobs,
        allies,
        lights,
        lasting,
        summons,
        flight,
        binds,
        openWorkbench);
  }
}
