package com.shepherdjerred.thestorm.spells.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.world.ArenaSessions;
import com.shepherdjerred.thestorm.core.world.ArenaSessions.Duel;
import com.shepherdjerred.thestorm.spells.app.SpellCasts;
import com.shepherdjerred.thestorm.spells.domain.FocusKey;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.cast.CastMode;
import com.shepherdjerred.thestorm.spells.domain.cast.CooldownKey;
import com.shepherdjerred.thestorm.spells.domain.cast.ReagentPlan;
import java.util.ArrayList;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.UUID;
import org.bukkit.Material;
import org.bukkit.block.BlockFace;
import org.bukkit.event.block.Action;
import org.bukkit.event.player.PlayerInteractEvent;
import org.bukkit.event.player.PlayerItemConsumeEvent;
import org.bukkit.inventory.EquipmentSlot;
import org.bukkit.inventory.ItemStack;
import org.bukkit.potion.PotionEffectType;
import org.junit.jupiter.api.Test;

/** Combat, team support and payment isolation for duel spell casts. */
final class DuelSpellTest extends SpellScene {
  private static final class Contest implements ArenaSessions {
    private final UUID caster;
    private final UUID other;
    private Duel current = new Duel(1, true, false, true);
    private boolean teammates;

    Contest(Scene scene) {
      caster = scene.caster().getUniqueId();
      other = scene.other().getUniqueId();
    }

    @Override
    public boolean contains(UUID player) {
      return caster.equals(player) || other.equals(player);
    }

    @Override
    public Optional<Duel> duel(UUID player) {
      return contains(player) ? Optional.of(current) : Optional.empty();
    }

    @Override
    public boolean canHit(UUID attacker, UUID victim) {
      return !teammates && attacker.equals(caster) && victim.equals(other);
    }

    @Override
    public boolean allies(UUID player, UUID ally) {
      return teammates && player.equals(caster) && ally.equals(other);
    }
  }

  @Test
  void duelSpellPaysOnlyCopiedReagentsAndLeavesNoProgressOrSurvivalCooldown() {
    var scene = scene(CLAIM);
    var contest = new Contest(scene);
    services.provide(ArenaSessions.class, contest);
    var caster = scene.caster();
    var id = caster.getUniqueId();
    var terms = harness.config.spells().entry(SpellKind.SPARK).terms();
    var events = new ArrayList<SpellCasts.Cast>();
    casts.subscribe(events::add);
    assertThat(cast(scene, SpellKind.SPARK)).isTrue();
    assertThat(scene.other().getHealth()).isLessThan(20);
    var held = ReagentPlan.held(Reagents.stacks(caster.getInventory(), terms.cost(), true));
    assertThat(held).isEqualTo(harness.config.spells().entry(SpellKind.SPARK).reagents());
    assertThat(flow.prepare(caster, SpellKind.SPARK, CastMode.SCROLL)).isEmpty();
    assertThat(
            state
                .cooldowns()
                .running(new CooldownKey(id, terms.cooldownGroup()), harness.clock.instant()))
        .isFalse();
    contest.current = new Duel(2, true, false, true);
    assertThat(flow.prepare(caster, SpellKind.SPARK, CastMode.SCROLL)).isPresent();
    assertThat(events).isEmpty();
    assertThat(flow.pending(id)).isFalse();
  }

  @Test
  void duelBoundFocusRequiresCopiedReagentsAndCannotSpendRealStacks() {
    var scene = scene(CLAIM);
    services.provide(ArenaSessions.class, new Contest(scene));
    var caster = scene.caster();
    var spell = SpellKind.SPARK;
    var focus = copy(items.focus(spell, caster.getUniqueId(), 1));
    var inventory = caster.getInventory();
    inventory.setItemInMainHand(focus);
    state.foci().restore(Map.of(new FocusKey(caster.getUniqueId(), spell), 1L));
    var slot = REAGENT_SLOTS;
    for (var cost : harness.config.spells().entry(spell).reagents().entrySet()) {
      inventory.setItem(
          slot++, ItemStack.of(PaperNames.item(cost.getKey()).orElseThrow(), cost.getValue()));
    }
    var listener = new CastListener(items, state, flow, harness.say);
    listener.onInteract(
        new PlayerInteractEvent(
            caster, Action.RIGHT_CLICK_AIR, focus, null, BlockFace.SELF, EquipmentSlot.HAND));
    assertThat(scene.other().getHealth()).isEqualTo(20);
    for (int i = REAGENT_SLOTS; i < slot; i++) {
      inventory.setItem(i + REAGENT_SLOTS, copy(Objects.requireNonNull(inventory.getItem(i))));
    }
    listener.onInteract(
        new PlayerInteractEvent(
            caster, Action.RIGHT_CLICK_AIR, focus, null, BlockFace.SELF, EquipmentSlot.HAND));
    assertThat(scene.other().getHealth()).isLessThan(20);
    var cost = harness.config.spells().entry(spell).terms().cost();
    assertThat(Reagents.stacks(inventory, cost, true)).isEmpty();
    assertThat(ReagentPlan.held(Reagents.stacks(inventory, cost))).isEqualTo(cost.amounts());
  }

  @Test
  void duelOnlyAllowsSynchronousContainedEffectsDuringCombat() {
    var scene = scene(WILDERNESS);
    var contest = new Contest(scene);
    services.provide(ArenaSessions.class, contest);
    var caster = scene.caster();
    assertThat(tools.guard().harmDenial(caster, scene.other())).isPresent();
    assertThat(tools.guard().harmDenial(caster, scene.cow())).isPresent();
    var outsider = harness.server.addPlayer();
    assertThat(tools.guard().harmDenial(outsider, caster)).isPresent();
    assertThat(cast(scene, SpellKind.BLINK)).isFalse();
    assertThat(cast(scene, SpellKind.BRIDGE)).isFalse();
    var pending = flow.prepare(caster, SpellKind.SPARK, CastMode.SCROLL).orElseThrow();
    contest.current = new Duel(2, true, false, true);
    flow.commit(pending, ItemStack.of(Material.PAPER));
    assertThat(scene.other().getHealth()).isEqualTo(20);
    contest.current = new Duel(2, true, false, false);
    assertThat(cast(scene, SpellKind.SPARK)).isFalse();
    contest.current = new Duel(3, false, false, true);
    assertThat(cast(scene, SpellKind.SPARK)).isFalse();
    assertThat(harness.recordedChanges).isEmpty();
  }

  @Test
  void duelSupportIsTeamOnlyAndDamageCannotHitTeammates() {
    var scene = scene(CLAIM);
    var contest = new Contest(scene);
    services.provide(ArenaSessions.class, contest);
    assertThat(cast(scene, SpellKind.RALLY)).isTrue();
    assertThat(scene.caster().hasPotionEffect(PotionEffectType.STRENGTH)).isTrue();
    assertThat(scene.other().hasPotionEffect(PotionEffectType.STRENGTH)).isFalse();
    contest.teammates = true;
    assertThat(cast(scene, SpellKind.SPARK)).isFalse();
    assertThat(cast(scene, SpellKind.LIFEBLOOM)).isTrue();
    assertThat(scene.other().hasPotionEffect(PotionEffectType.REGENERATION)).isTrue();
    assertThat(scene.cow().hasPotionEffect(PotionEffectType.REGENERATION)).isFalse();
  }

  @Test
  void duelScrollConsumesOneCopyButRefusedReadsAndBooksConsumeNothing() {
    var scene = scene(CLAIM);
    var contest = new Contest(scene);
    services.provide(ArenaSessions.class, contest);
    registerScrollListener();
    var caster = scene.caster();
    var inventory = caster.getInventory();
    var scroll = copy(items.scroll(SpellKind.SPARK.id(), 2).orElseThrow());
    inventory.setItemInMainHand(scroll);
    var manager = harness.server.getPluginManager();
    manager.callEvent(new PlayerItemConsumeEvent(caster, scroll, EquipmentSlot.HAND));
    assertThat(inventory.getItemInMainHand()).isEqualTo(scroll.asQuantity(1));
    assertThat(scene.other().getHealth()).isLessThan(20);
    contest.current = new Duel(2, true, false, false);
    manager.callEvent(new PlayerItemConsumeEvent(caster, scroll.asQuantity(1), EquipmentSlot.HAND));
    assertThat(inventory.getItemInMainHand()).isEqualTo(scroll.asQuantity(1));
    var book = copy(items.book("blink", 1).orElseThrow());
    var other = scene.other();
    other.getInventory().setItemInOffHand(book);
    var event = new PlayerItemConsumeEvent(other, book, EquipmentSlot.OFF_HAND);
    new DiscoveryListener(items, harness.say, tools.random(), duels).onRead(event);
    assertThat(event.isCancelled()).isTrue();
    assertThat(other.getInventory().getItemInOffHand()).isEqualTo(book);
    assertThat(Access.learned(other, SpellKind.BLINK)).isFalse();
  }
}
