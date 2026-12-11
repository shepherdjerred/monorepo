# Spells: real-server cases

Behaviour MockBukkit cannot exercise. The e2e suite (`packages/the-storm/tests/e2e`) should cover these.

1. Resident vs resident in a PvP-off claim: Fire Nova, Cripple, Freeze, Entomb, Silence, Disarm, Force Push, Geyser, Chain Lightning and Shadowstep have no effect.
2. When the towns PvP listener cancels magic damage, no fire, knockback or potion lands on the victim.
3. `kill -9` after a Wall reverts but before `save-all`: after restart the wall is gone. `kill -9` while the wall stands: it is reverted at startup.
4. Blink aimed at the far side of a glass wall is refused.
5. Area spells do not hit mobs behind walls; Purge and Roar leave a mob farm in someone else's claim alone.
6. Ward and Stealth have no effect on the Warden.
7. Reading a scroll plays the animation, uses the scroll up on success and keeps it when the spell is refused.
8. `WorldSaveEvent` fires on autosave, so reverted temporary-block rows are cleaned up.

<!-- Spells batch 2 -->

9. Pebble, Ember and Frostbolt hit as their caster: a PvP-off claim stops them, an Ember hit never lights a block, and a projectile in flight is gone after a chunk unload or restart.
10. Fear makes monsters path away (Paper's pathfinder) and a fleeing creeper stops swelling; a charmed monster attacks the nearest other monster and never its caster.
11. `kill -9` while Lullaby holds a monster: after restart the monster loads awake.
12. Glimmer's light follows a running caster without leaving lights behind; no hostile mob spawns in its glow.
13. A Snare cobweb or Glimmer light cannot be replaced by a placed block, a bucket or flowing water, and reverts on time.

<!-- Spells batch 3 -->

14. Two Thornskin players trade melee hits: each hit reflects once as magic damage and nothing bounces further; a PvP-off claim reflects nothing.
15. Pixie: `kill -9` while shrunk, then restart and rejoin at full size (the modifier is transient, and any `thestorm:spell_*` leftover is stripped on join).
16. Emberwalk over a lava lake: basalt forms only where the caster may build, melts back to still lava sources, and a `kill -9` while basalt stands leaves lava after restart.
17. Wallcrawl climbs a wall the caster walks into and holds while sneaking; Whirlpool drags only swimmers.

<!-- Spells batch 4 -->

18. Mirror Image: a zombie chasing the caster turns on a copy within 16 blocks and one hit pops it; killing a copy, a Swarm bee or an Earthguard golem with `/kill` drops no item or experience.
19. Summons: `kill -9` while Mirror Image copies, Sentinel's turret, Swarm's bees and an Earthguard golem stand, then restart: none of them load (not saved, and a marked leftover is removed on chunk load); the caster quitting, dying or changing worlds removes them at once.
20. Summons cannot be leashed, ridden, named, traded with or led into a hive or portal; a Swarm bee or the golem never hits its caster, a town member or a pet, and in a PvP-off claim a bee stings no player.
21. Astral Projection: the spirit is invisible to another player (armour included), cannot cross into a claim the caster may not build in or drift past 32 blocks, and cannot break, place, pick up, drop or cast; a zombie hitting the body returns the caster to it at once.
22. Astral Projection and Skyfall: `kill -9` mid-flight, restart and rejoin: the caster is back at the body (Astral) with flight off, survival as before, and takes no fall damage; a kick or quit mid-flight restores the same way.
23. Skyfall is refused inside an arena session; its glide ends without fall damage when the caster lands.
24. Repel turns a skeleton's arrow, a drowned's trident and a ghast's fireball aside; the projectile keeps flying and its shooter is unchanged.
25. Overcharge: one melee hit on a zombie arcs to up to three more zombies, once; Soul Link: two players linked to each other trade one hit without the damage bouncing back.
26. Sanctuary: two players inside cannot hit each other by hand, arrow or spell, and a creeper inside does not ignite.
27. Rift: the caster and a town member cross both ways, a stranger does not, and a crossing into a claim the traveller may not enter is refused.
28. Glacier, Vortex and Plague over a claim border: ice forms only where the caster may build and melts back on time, and the tornado and rot leave a PvP-off claim's players and animals alone.

<!-- Spells batch 5 -->

29. Stasis on a skeleton and a creeper: neither moves, shoots nor swells for its duration, a sword hit does nothing, and both resume afterwards. `kill -9` while one is frozen: after restart it loads with AI and gravity.
30. Time Stop beside a skeleton firing: its arrows hang in the air, then fly on along their old path; a ghast's fireball does the same, and arrows stuck in a wall are untouched. `kill -9` while an arrow hangs: after restart it falls and flies.
31. Tempest and Stormlord: only the caster sees rain, which stops when the spell ends, on quit, death and world change; lightning is visual only and sets no block alight. Stormlord's melee hits call one bolt each, and Storm Call's overlay clears at once.
32. Phoenix: a fatal fall, lava or mob hit leaves the caster at four hearts, burning with fire resistance and no totem used; the next fatal hit kills. The void and `/kill` still kill.
33. Aegis in a PvP fight: shielded allies take no damage from swords, arrows or lava for its duration; Death Mark bursts once for its share and never echoes again.
34. Yggdrasil: the canopy never decays, a water bucket cannot waterlog it, it reverts on time after the server changed its leaves' distance, and `kill -9` while it stands leaves bare ground after restart. Inferno's magma and Avalanche's powder snow revert the same way.
35. Exodus with a town member and a tamed wolf near the caster: all three arrive at the Mark; a member who may not enter the Mark's claim stays behind, and a Mark in a sealed world is refused.
36. Colossus under a low roof is refused; in the open the caster grows, reaches and hits further, and is back to size after it ends or a `kill -9` and rejoin.
