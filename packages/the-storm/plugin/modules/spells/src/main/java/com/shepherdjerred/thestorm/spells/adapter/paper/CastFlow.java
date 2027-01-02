package com.shepherdjerred.thestorm.spells.adapter.paper;

import com.shepherdjerred.thestorm.core.analytics.ProductAnalytics;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.core.schedule.Scheduler;
import com.shepherdjerred.thestorm.core.world.ArenaSessions.Duel;
import com.shepherdjerred.thestorm.spells.adapter.paper.spell.CastProblem;
import com.shepherdjerred.thestorm.spells.adapter.paper.spell.Effect;
import com.shepherdjerred.thestorm.spells.adapter.paper.spell.Spell;
import com.shepherdjerred.thestorm.spells.adapter.paper.spell.Toolbox;
import com.shepherdjerred.thestorm.spells.app.SpellCasts;
import com.shepherdjerred.thestorm.spells.domain.Refusal;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.SpellsCopy;
import com.shepherdjerred.thestorm.spells.domain.cast.CastAttempt;
import com.shepherdjerred.thestorm.spells.domain.cast.CastMode;
import com.shepherdjerred.thestorm.spells.domain.cast.CastRules;
import com.shepherdjerred.thestorm.spells.domain.cast.CasterState;
import com.shepherdjerred.thestorm.spells.domain.cast.CooldownKey;
import com.shepherdjerred.thestorm.spells.domain.cast.ReagentPlan;
import com.shepherdjerred.thestorm.spells.domain.cast.SpellTerms;
import com.shepherdjerred.thestorm.spells.domain.config.Spellbook;
import java.time.Duration;
import java.util.EnumMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.OptionalLong;
import java.util.Set;
import java.util.UUID;
import org.bukkit.entity.Player;
import org.bukkit.inventory.ItemStack;
import org.bukkit.inventory.PlayerInventory;

/**
 * One cast, start to finish: the gates (availability, tier, learning, silence, cooldown, reagents),
 * then the spell's own preparation (targets and protection), and only then payment, the cooldown
 * and the effect. Anything refused costs nothing.
 */
final class CastFlow {

  /**
   * A cooldown refusal this soon after a cast is the same click reported twice (Paper fires the
   * block and the air interaction for one click); it is not worth a message.
   */
  private static final Duration SAME_CLICK = Duration.ofMillis(300);

  private static final long MILLIS_PER_TICK = 50;

  private final Map<SpellKind, Spell> spells;
  private final Spellbook book;
  private final Toolbox tools;
  private final Scheduler scheduler;
  private final ProductAnalytics analytics;
  private final SpellCasts casts;
  private Optional<com.shepherdjerred.thestorm.core.item.ItemReturns> returns = Optional.empty();

  void returns(com.shepherdjerred.thestorm.core.item.ItemReturns sink) {
    returns = Optional.of(sink);
  }

  private final Set<CooldownKey> pending = new HashSet<>();

  /** Schedules scroll returns and reports casts that went off. */
  record Dependencies(Scheduler scheduler, ProductAnalytics analytics, SpellCasts casts) {}

  CastFlow(Map<SpellKind, Spell> spells, Spellbook book, Toolbox tools, Dependencies dependencies) {
    this.spells = new EnumMap<>(spells);
    this.book = book;
    this.tools = tools;
    this.scheduler = dependencies.scheduler();
    this.analytics = dependencies.analytics();
    this.casts = dependencies.casts();
  }

  /**
   * A cast that passed every gate and whose spell is prepared: committing it pays, starts the
   * cooldown and applies the effect.
   *
   * @param caster who casts
   * @param mode focus or scroll
   * @param terms the spell's terms
   * @param effect the prepared effect
   * @param kind which spell
   */
  record Prepared(
      Player caster,
      CastMode mode,
      SpellTerms terms,
      Effect effect,
      SpellKind kind,
      Optional<Duel> life) {}

  /**
   * Casts {@code kind} from {@code item} at once; true when the spell went off (and was paid for).
   */
  boolean cast(Player caster, SpellKind kind, CastMode mode, ItemStack item) {
    var prepared = prepare(caster, kind, mode);
    prepared.ifPresent(cast -> commit(cast, item));
    return prepared.isPresent();
  }

  /**
   * Runs the gates and the spell's preparation without changing anything; tells the caster why when
   * refused.
   */
  Optional<Prepared> prepare(Player caster, SpellKind kind, CastMode mode) {
    if (!tools.state().ready()) {
      tools.say().refusal(caster, new Refusal.Loading());
      return Optional.empty();
    }
    var life = tools.guard().duels().life(caster.getUniqueId());
    if (tools.sealed().isSealed(caster.getWorld())
        || (life.isEmpty() && tools.sealed().sessions().occupied(caster.getUniqueId()))) {
      tools.say().refusal(caster, new Refusal.SealedWorld());
      return Optional.empty();
    }
    if (life.isPresent() && !DuelMagic.allowed(life.orElseThrow(), kind)) {
      tools.say().error(caster, SpellsCopy.refusalDuel());
      return Optional.empty();
    }
    var terms = book.entry(kind).terms();
    if (pending.contains(key(caster, terms, life))) {
      tools.say().refusal(caster, new Refusal.Loading());
      return Optional.empty();
    }
    var refusal =
        CastRules.casting().first(new CastAttempt(mode, terms, state(caster, kind, terms, life)));
    if (refusal.isPresent()) {
      if (!sameClick(refusal.get(), terms)) {
        tools.say().refusal(caster, refusal.get());
      }
      return Optional.empty();
    }
    var spell = spells.get(kind);
    if (spell == null) {
      throw new IllegalStateException("no spell for " + kind);
    }
    var result =
        tools.guard().duels().during(caster.getUniqueId(), life, () -> spell.prepare(caster));
    return switch (result) {
      case Result.Err<Effect, CastProblem>(var problem) -> {
        tools.say().problem(caster, problem);
        yield Optional.empty();
      }
      case Result.Ok<Effect, CastProblem>(var effect) ->
          Optional.of(new Prepared(caster, mode, terms, effect, kind, life));
    };
  }

  /**
   * Reserves focus reagents before any asynchronous work can begin. On success the reservation
   * becomes payment; on failure it is returned. The game consumes a scroll after the read event.
   */
  void commit(Prepared cast, ItemStack item) {
    if (!current(cast)) return;
    var key = key(cast.caster(), cast.terms(), cast.life());
    if (!pending.add(key)) {
      return;
    }
    var inventory = cast.caster().getInventory();
    var copied = cast.life().isPresent();
    var held = ReagentPlan.held(Reagents.stacks(inventory, cast.terms().cost(), copied));
    if (cast.mode() == CastMode.FOCUS && !cast.terms().cost().affordableWith(held)) {
      pending.remove(key);
      tools
          .say()
          .refusal(cast.caster(), new Refusal.MissingReagents(cast.terms().cost().shortfall(held)));
      return;
    }
    var reserved =
        cast.mode() == CastMode.FOCUS
            ? Reagents.reserve(inventory, cast.terms().cost(), copied)
            : List.<ItemStack>of();
    if (cast.life().isPresent()) {
      // The allowlist contains instant effects only. There is never a pending refund, normal
      // item cooldown, hit count, or progression event for an item taken from the copy.
      pending.remove(key);
      tools.state().cooldowns().start(key, cast.terms().cooldown(), tools.time().instant());
      tools
          .guard()
          .duels()
          .during(
              cast.caster().getUniqueId(),
              cast.life(),
              () -> {
                cast.effect().apply();
                tools.guard().duels().cast(cast.caster().getUniqueId(), cast.kind());
                return true;
              });
      return;
    }
    cast.effect()
        .beforeCommit(
            () -> {
              pending.remove(key);
              if (current(cast)) applyCommitted(cast, item);
            },
            () -> {
              var caster = cast.caster();
              if (cast.mode() == CastMode.SCROLL) {
                var scroll = item.asQuantity(1);
                // A synchronous failure is still inside Paper's consume event.
                scheduler.runOnMainThreadLater(
                    Duration.ofMillis(MILLIS_PER_TICK),
                    () -> {
                      refund(caster, caster.getInventory(), List.of(scroll));
                      pending.remove(key);
                    });
              } else {
                refund(caster, inventory, reserved);
                pending.remove(key);
              }
              tools.say().error(caster, SpellsCopy.castRefunded());
            });
  }

  boolean current(Prepared cast) {
    return cast.life().equals(tools.guard().duels().life(cast.caster().getUniqueId()));
  }

  boolean usable(Player caster, ItemStack item) {
    var id = caster.getUniqueId();
    if (tools.guard().duels().participating(id)) return DuelMagic.copied(item);
    return !tools.sealed().sessions().occupied(id) && !DuelMagic.copied(item);
  }

  boolean pending(UUID player) {
    return pending.stream().anyMatch(key -> key.player().equals(player));
  }

  private void refund(Player caster, PlayerInventory inventory, List<ItemStack> items) {
    var id = caster.getUniqueId();
    var remaining =
        caster.isOnline() && !caster.isDead() && !tools.sealed().sessions().occupied(id)
            ? List.copyOf(Reagents.refund(inventory, items).values())
            : items;
    if (remaining.isEmpty()) return;
    var _ =
        returns
            .orElseThrow()
            .send(
                UUID.randomUUID(),
                id,
                SpellsCopy.castRefunded(),
                remaining.stream().map(ItemStack::serializeAsBytes).toList())
            .whenComplete((ok, error) -> {
              if (error != null)
                caster
                    .getServer()
                    .getLogger()
                    .log(
                        java.util.logging.Level.SEVERE,
                        "Could not mail spell refund for " + id,
                        error);
            });
  }

  private void applyCommitted(Prepared cast, ItemStack item) {
    var caster = cast.caster();
    var terms = cast.terms();
    var cooldownKey = new CooldownKey(caster.getUniqueId(), terms.cooldownGroup());
    tools.state().cooldowns().start(cooldownKey, terms.cooldown(), tools.time().instant());
    caster.setCooldown(item, (int) (terms.cooldown().toMillis() / MILLIS_PER_TICK));
    tools.harm().hits().cast(caster.getUniqueId(), cast.kind().id());
    cast.effect().apply();
    analytics.interaction(caster.getUniqueId(), ProductAnalytics.Action.SPELL_CAST);
    casts.cast(caster.getUniqueId(), cast.kind().id());
  }

  private static CooldownKey key(Player caster, SpellTerms terms, Optional<Duel> life) {
    return new CooldownKey(
        caster.getUniqueId(),
        terms.cooldownGroup(),
        life.isPresent() ? OptionalLong.of(life.orElseThrow().life()) : OptionalLong.empty());
  }

  private CasterState state(Player caster, SpellKind kind, SpellTerms terms, Optional<Duel> life) {
    var now = tools.time().instant();
    var state = tools.state();
    var id = caster.getUniqueId();
    var held =
        ReagentPlan.held(Reagents.stacks(caster.getInventory(), terms.cost(), life.isPresent()));
    return new CasterState(
        Access.tier(caster),
        Access.learned(caster, kind),
        life.isEmpty() ? state.silences().remaining(id, now) : Duration.ZERO,
        state.cooldowns().remaining(key(caster, terms, life), now),
        held);
  }

  private static boolean sameClick(Refusal refusal, SpellTerms terms) {
    return refusal instanceof Refusal.OnCooldown(var remaining)
        && terms.cooldown().minus(remaining).compareTo(SAME_CLICK) < 0;
  }
}
