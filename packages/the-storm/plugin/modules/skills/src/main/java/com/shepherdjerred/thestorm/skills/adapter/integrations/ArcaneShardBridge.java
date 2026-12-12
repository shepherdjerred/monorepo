package com.shepherdjerred.thestorm.skills.adapter.integrations;

import com.shepherdjerred.thestorm.shards.app.ShardUpgrades;
import com.shepherdjerred.thestorm.shards.app.StormShards;
import com.shepherdjerred.thestorm.skills.adapter.paper.SkillRuntime;
import com.shepherdjerred.thestorm.skills.adapter.paper.TreasureMaterializer;
import com.shepherdjerred.thestorm.skills.domain.ScrollDraw;
import com.shepherdjerred.thestorm.skills.domain.Skill;
import com.shepherdjerred.thestorm.spells.app.SpellCasts;
import com.shepherdjerred.thestorm.spells.app.SpellScrolls;
import java.time.Instant;
import java.util.HashMap;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.random.RandomGenerator;
import org.bukkit.inventory.ItemStack;

/**
 * Connects skills with {@code spells} and {@code shards}:
 *
 * <ul>
 *   <li>Awards {@link Skill#ARCANA} XP on spell casts (5-second per-player cooldown).
 *   <li>Awards {@link Skill#ARCANA} and {@link Skill#REPAIR} XP on successful shard altar upgrades.
 *   <li>Wires {@link StormShards#stormTier} into {@link SkillRuntime.StormItemGuard}.
 *   <li>Wires {@link SpellScrolls} and {@link StormShards} into {@link TreasureMaterializer}.
 * </ul>
 */
public final class ArcaneShardBridge {

  static final long SPELL_CAST_COOLDOWN_SECONDS = 5;
  static final int SPELL_CAST_ARCANA_XP = 12;
  static final int SHARD_UPGRADE_ARCANA_PER_TIER = 30;
  static final int SHARD_UPGRADE_REPAIR_PER_TIER = 20;

  /** Optional arcane and shard ports discovered from {@code context.services()}. */
  public record Ports(
      Optional<SpellCasts> spellCasts,
      Optional<SpellScrolls> spellScrolls,
      Optional<ShardUpgrades> shardUpgrades,
      Optional<StormShards> stormShards) {}

  private final SkillRuntime runtime;
  private final Map<UUID, Instant> lastSpellCastXp = new HashMap<>();

  public ArcaneShardBridge(SkillRuntime runtime, Ports ports) {
    this.runtime = runtime;
    runtime.addQuitHook(player -> lastSpellCastXp.remove(player.getUniqueId()));
    ports.spellCasts().ifPresent(casts -> casts.subscribe(this::onSpellCast));
    ports.shardUpgrades().ifPresent(upgrades -> upgrades.subscribe(this::onShardUpgrade));
    ports
        .stormShards()
        .ifPresent(shards -> runtime.setStormItemGuard(item -> shards.stormTier(item).isPresent()));
    if (ports.spellScrolls().isPresent() || ports.stormShards().isPresent()) {
      runtime.setTreasureMaterializer(
          new TreasureMaterializer(
              (amount, rng) -> materializeScroll(ports.spellScrolls(), amount, rng),
              amount -> ports.stormShards().map(shards -> shards.create(amount)),
              (amount, rng) -> materializeBook(ports.spellScrolls(), amount, rng)));
    }
  }

  private void onSpellCast(SpellCasts.Cast cast) {
    var player = runtime.context().plugin().getServer().getPlayer(cast.player());
    if (player == null) {
      return;
    }
    var now = runtime.context().time().instant();
    var prior = lastSpellCastXp.get(cast.player());
    if (prior != null && now.isBefore(prior.plusSeconds(SPELL_CAST_COOLDOWN_SECONDS))) {
      return;
    }
    lastSpellCastXp.put(cast.player(), now);
    runtime.award(
        player,
        Skill.ARCANA,
        SPELL_CAST_ARCANA_XP,
        SkillRuntime.XpContext.at(Skill.ARCANA, player.getLocation(), "spell_cast"));
  }

  private void onShardUpgrade(ShardUpgrades.Upgrade upgrade) {
    var player = runtime.context().plugin().getServer().getPlayer(upgrade.player());
    if (player == null) {
      return;
    }
    int tier = upgrade.tier();
    var loc = player.getLocation();
    runtime.award(
        player,
        Skill.ARCANA,
        tier * SHARD_UPGRADE_ARCANA_PER_TIER,
        SkillRuntime.XpContext.at(Skill.ARCANA, loc, "shard_upgrade"));
    runtime.award(
        player,
        Skill.REPAIR,
        tier * SHARD_UPGRADE_REPAIR_PER_TIER,
        SkillRuntime.XpContext.at(Skill.REPAIR, loc, "shard_upgrade"));
  }

  private static Optional<ItemStack> materializeScroll(
      Optional<SpellScrolls> scrollsOpt, int amount, RandomGenerator rng) {
    if (scrollsOpt.isEmpty()) {
      return Optional.empty();
    }
    var scrolls = scrollsOpt.orElseThrow();
    var tiers = new HashMap<String, Integer>();
    for (var id : scrolls.spellIds()) {
      tiers.put(
          id,
          scrolls
              .tier(id)
              .orElseThrow(() -> new IllegalStateException("spell " + id + " has no tier")));
    }
    return ScrollDraw.pick(tiers, rng).flatMap(chosen -> scrolls.scroll(chosen, amount));
  }

  private static Optional<ItemStack> materializeBook(
      Optional<SpellScrolls> scrollsOpt, int amount, RandomGenerator rng) {
    if (scrollsOpt.isEmpty()) {
      return Optional.empty();
    }
    var scrolls = scrollsOpt.orElseThrow();
    var tiers = new HashMap<String, Integer>();
    for (var id : scrolls.discoverableSpellIds()) {
      tiers.put(id, scrolls.tier(id).orElseThrow());
    }
    var chosen =
        ScrollDraw.pick(tiers, rng)
            .orElseThrow(
                () -> new IllegalStateException("No discoverable spells for skill rewards"));
    return Optional.of(
        scrolls
            .book(chosen, amount)
            .orElseThrow(
                () -> new IllegalStateException("Missing skill reward spellbook: " + chosen)));
  }
}
