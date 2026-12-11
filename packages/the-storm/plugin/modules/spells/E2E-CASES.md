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
