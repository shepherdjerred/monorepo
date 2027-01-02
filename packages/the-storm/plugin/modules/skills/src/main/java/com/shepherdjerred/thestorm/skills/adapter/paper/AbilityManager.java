package com.shepherdjerred.thestorm.skills.adapter.paper;

import com.shepherdjerred.thestorm.core.counters.GameCounter;
import com.shepherdjerred.thestorm.core.counters.GameCounters;
import com.shepherdjerred.thestorm.core.item.CustomItems;
import com.shepherdjerred.thestorm.core.schedule.Cancellable;
import com.shepherdjerred.thestorm.core.world.ArenaSessions.Duel;
import com.shepherdjerred.thestorm.skills.domain.AbilityRules;
import com.shepherdjerred.thestorm.skills.domain.ActiveAbility;
import com.shepherdjerred.thestorm.skills.domain.OffHandUse;
import com.shepherdjerred.thestorm.skills.domain.Skill;
import com.shepherdjerred.thestorm.skills.domain.SkillCategory;
import com.shepherdjerred.thestorm.skills.domain.SkillsCopy;
import java.time.Duration;
import java.time.Instant;
import java.util.EnumMap;
import java.util.HashMap;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import net.kyori.adventure.bossbar.BossBar;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.Material;
import org.bukkit.Tag;
import org.bukkit.block.Block;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.block.Action;
import org.bukkit.event.player.PlayerChangedWorldEvent;
import org.bukkit.event.player.PlayerInteractEntityEvent;
import org.bukkit.event.player.PlayerInteractEvent;
import org.bukkit.inventory.EquipmentSlot;
import org.bukkit.inventory.ItemStack;
import org.jspecify.annotations.Nullable;

/**
 * Coordinates the Ready → Activate active ability flow, 3-second armed windows, level-scaled
 * durations, shared per-skill cooldowns, BossBar countdowns, and clean teardown.
 */
public final class AbilityManager implements Listener {

  static final int ARMED_WINDOW_SECONDS = 3;
  static final Duration COOLDOWN_NOTICE_INTERVAL = Duration.ofSeconds(5);

  private static final Set<Material> INTERACTIVE_BLOCKS =
      Set.of(
          Material.IRON_BLOCK,
          Material.GOLD_BLOCK,
          Material.CHEST,
          Material.TRAPPED_CHEST,
          Material.ENDER_CHEST,
          Material.BARREL,
          Material.FURNACE,
          Material.BLAST_FURNACE,
          Material.SMOKER,
          Material.BREWING_STAND,
          Material.ENCHANTING_TABLE,
          Material.ANVIL,
          Material.CHIPPED_ANVIL,
          Material.DAMAGED_ANVIL,
          Material.CRAFTING_TABLE,
          Material.GRINDSTONE,
          Material.SMITHING_TABLE,
          Material.CAMPFIRE,
          Material.SOUL_CAMPFIRE);

  private record ArmedState(
      Skill skill, Instant expiresAt, Cancellable timeout, Optional<Duel> life) {}

  private record ActiveWindow(Instant start, Instant end, Optional<Duel> life) {}

  private record RunningAbility(
      ActiveAbility ability, ActiveWindow span, @Nullable BossBar bossBar, Cancellable ticker) {}

  private final SkillRuntime runtime;
  private final GameCounters counters;
  private final Map<UUID, ArmedState> armed = new HashMap<>();
  private final Map<UUID, Map<Skill, RunningAbility>> active = new HashMap<>();
  private final AbilityCooldowns cooldowns;
  private final Map<UUID, Instant> lastCooldownNotice = new HashMap<>();

  public AbilityManager(SkillRuntime runtime) {
    this.runtime = runtime;
    this.counters = runtime.context().services().require(GameCounters.class);
    counters.declare(
        GameCounter.SKILL_ABILITIES, AbilityRules.all().stream().map(ActiveAbility::id).toList());
    runtime.addQuitHook(this::teardown);
    this.cooldowns = new AbilityCooldowns(runtime);
  }

  @EventHandler(priority = EventPriority.NORMAL)
  void onInteract(PlayerInteractEvent event) {
    if (event.getHand() != EquipmentSlot.HAND
        || !isRightClick(event.getAction())
        || !canReady(event.getPlayer())) {
      return;
    }
    var clicked = event.getClickedBlock();
    if (clicked != null && INTERACTIVE_BLOCKS.contains(clicked.getType())) {
      return;
    }
    var player = event.getPlayer();
    if (!triggerMatches(player)) {
      return;
    }
    var mainHand = player.getInventory().getItemInMainHand();
    if (OffHandUse.claimsRightClick(
        OffHandItems.classify(player, player.getInventory().getItemInOffHand().getType()),
        OffHandItems.mainHandHasUse(mainHand.getType()),
        clicked != null)) {
      return;
    }
    skillForTool(player, mainHand, clicked).ifPresent(skill -> arm(player, skill));
  }

  @EventHandler(priority = EventPriority.NORMAL, ignoreCancelled = true)
  void onInteractEntity(PlayerInteractEntityEvent event) {
    if (event.getHand() != EquipmentSlot.HAND || !canReady(event.getPlayer())) {
      return;
    }
    var player = event.getPlayer();
    if (!triggerMatches(player)) {
      return;
    }
    var item = player.getInventory().getItemInMainHand();
    if (!CustomItems.isRestricted(item) && item.getType().name().endsWith("_AXE")) {
      arm(player, Skill.AXES);
    }
  }

  @EventHandler
  void onWorldChange(PlayerChangedWorldEvent event) {
    teardown(event.getPlayer());
  }

  /** Arms {@code skill}'s effective active ability for a 3-second window. */
  public boolean arm(Player player, Skill skill) {
    if (!canActivate(player, skill)) {
      return false;
    }
    if (runtime.inArena(player)
        && skill.category() != SkillCategory.COMBAT
        && skill != Skill.ACROBATICS) {
      return false;
    }
    var id = player.getUniqueId();
    var resolved = resolveAbility(id, skill);
    if (resolved.isEmpty() || activeAbility(id, skill).isPresent()) {
      return false;
    }
    long remainingCd = remainingCooldownSeconds(id, skill);
    if (remainingCd > 0) {
      showCooldown(player, skill, remainingCd);
      return false;
    }
    disarm(id);
    var ability = resolved.orElseThrow();
    var now = runtime.context().time().instant();
    var expiresAt = now.plusSeconds(ARMED_WINDOW_SECONDS);
    var timeout =
        runtime
            .context()
            .scheduler()
            .runOnMainThreadLater(
                Duration.ofSeconds(ARMED_WINDOW_SECONDS),
                () -> expireArmed(player, skill, expiresAt));
    armed.put(id, new ArmedState(skill, expiresAt, timeout, runtime.arenas.duel(id)));
    var readyText =
        Component.text(
            SkillsCopy.abilityReadied(ability.name(), ARMED_WINDOW_SECONDS), NamedTextColor.GOLD);
    runtime.hud().showAbilityCue(player, readyText, Duration.ofSeconds(ARMED_WINDOW_SECONDS));
    runtime.fx().onAbilityReady(player);
    return true;
  }

  /** Activates {@code skill} immediately if the player currently has it armed. */
  public Optional<ActiveAbility> triggerIfArmed(Player player, Skill skill) {
    var id = player.getUniqueId();
    var state = armed.get(id);
    if (state == null || state.skill() != skill) {
      return Optional.empty();
    }
    var now = runtime.context().time().instant();
    disarm(id);
    if (!state.life().equals(runtime.arenas.duel(id)) || now.isAfter(state.expiresAt())) {
      return Optional.empty();
    }
    return activate(player, skill);
  }

  /**
   * Directly activates {@code skill}'s effective active ability (used by triggers and commands).
   */
  public Optional<ActiveAbility> activate(Player player, Skill skill) {
    if (!canActivate(player, skill)) {
      return Optional.empty();
    }
    var id = player.getUniqueId();
    var resolved = resolveAbility(id, skill);
    if (resolved.isEmpty() || activeAbility(id, skill).isPresent()) {
      return Optional.empty();
    }
    long remainingCd = remainingCooldownSeconds(id, skill);
    if (remainingCd > 0) {
      showCooldown(player, skill, remainingCd);
      return Optional.empty();
    }
    disarm(id);
    var ability = resolved.orElseThrow();
    int level = runtime.level(id, skill);
    int durationSeconds = AbilityRules.durationSeconds(level);
    int cooldownSeconds = adjustedCooldownSeconds(id, level);
    var now = runtime.context().time().instant();
    var endsAt = now.plusSeconds(durationSeconds);
    var life = runtime.arenas.duel(id);
    cooldowns.start(id, skill, now.plusSeconds(cooldownSeconds));
    var previous = active.getOrDefault(id, Map.of()).get(skill);
    if (previous != null) stopRunning(player, skill, previous);
    var bossBar = createBossBar(player, ability, durationSeconds);
    var ticker =
        runtime
            .context()
            .scheduler()
            .repeatOnMainThread(
                Duration.ofSeconds(1), Duration.ofSeconds(1), () -> tickRunning(player, skill));
    active
        .computeIfAbsent(id, _ -> new EnumMap<>(Skill.class))
        .put(
            skill,
            new RunningAbility(ability, new ActiveWindow(now, endsAt, life), bossBar, ticker));
    AbilityEffects.apply(
        player,
        ability,
        durationSeconds,
        ally -> runtime.arenas.duel(ally.getUniqueId()).isEmpty());
    var activeText =
        Component.text(
            SkillsCopy.abilityActivated(ability.name(), durationSeconds), NamedTextColor.GREEN);
    runtime.hud().showAbilityCue(player, activeText, Duration.ofSeconds(3));
    runtime.fx().onAbilityActivate(player);
    if (life.isPresent()) runtime.arenas.recordActivation(id, ability.id());
    if (life.isEmpty() && GameCounters.countable(player)) {
      counters.add(GameCounter.SKILL_ABILITIES, ability.id(), player.getWorld());
    }
    return Optional.of(ability);
  }

  /** Returns the currently active ability for {@code (playerId, skill)}, if any. */
  public Optional<ActiveAbility> activeAbility(UUID playerId, Skill skill) {
    var map = active.get(playerId);
    if (map == null) {
      return Optional.empty();
    }
    var running = map.get(skill);
    if (running == null) {
      return Optional.empty();
    }
    if (!running.span().life().equals(runtime.arenas.duel(playerId))
        || !runtime.context().time().instant().isBefore(running.span().end())) {
      return Optional.empty();
    }
    return Optional.of(running.ability());
  }

  public boolean isArmed(UUID playerId, Skill skill) {
    var state = armed.get(playerId);
    return state != null
        && state.skill() == skill
        && state.life().equals(runtime.arenas.duel(playerId))
        && !runtime.context().time().instant().isAfter(state.expiresAt());
  }

  public long remainingCooldownSeconds(UUID playerId, Skill skill) {
    return cooldowns.remainingSeconds(playerId, skill);
  }

  /**
   * Cancels any armed window, running abilities, their self-applied potion effects, and BossBars
   * for {@code player}.
   */
  public void teardown(Player player) {
    var id = player.getUniqueId();
    disarm(id);
    lastCooldownNotice.remove(id);
    var runningMap = active.remove(id);
    if (runningMap == null) {
      return;
    }
    var now = runtime.context().time().instant();
    for (var running : runningMap.values()) {
      running.ticker().cancel();
      if (running.bossBar() != null) {
        runtime.context().hud().bossBars().hide(player, running.bossBar());
      }
      if (running.span().life().equals(runtime.arenas.duel(id))
          && now.isBefore(running.span().end())) {
        AbilityEffects.clear(
            player,
            running.ability(),
            Duration.between(running.span().start(), running.span().end()));
      }
    }
  }

  Optional<Skill> skillForTool(Player player, ItemStack item, @Nullable Block clickedBlock) {
    if (CustomItems.isRestricted(item)) {
      return Optional.empty();
    }
    var material = item.getType();
    if (material.isAir()) {
      return Optional.of(Skill.UNARMED);
    }
    String name = material.name();
    if (name.endsWith("_PICKAXE")) {
      return Optional.of(Skill.MINING);
    }
    if (name.endsWith("_AXE")) {
      return resolveAxeSkill(player, clickedBlock);
    }
    if (name.endsWith("_SHOVEL")) {
      return Optional.of(Skill.EXCAVATION);
    }
    if (name.endsWith("_HOE")) {
      return Optional.of(Skill.HERBALISM);
    }
    if (name.endsWith("_SWORD")) {
      return Optional.of(Skill.SWORDS);
    }
    return SkillActivities.specialToolSkill(material);
  }

  private Optional<Skill> resolveAxeSkill(Player player, @Nullable Block clickedBlock) {
    if (runtime.arenas.duelSkills(player.getUniqueId())) return Optional.of(Skill.AXES);
    if (clickedBlock != null
        && (Tag.LOGS.isTagged(clickedBlock.getType())
            || Tag.LEAVES.isTagged(clickedBlock.getType()))) {
      return Optional.of(Skill.WOODCUTTING);
    }
    var id = player.getUniqueId();
    if (resolveAbility(id, Skill.WOODCUTTING).isEmpty()
        && resolveAbility(id, Skill.AXES).isPresent()) {
      return Optional.of(Skill.AXES);
    }
    return Optional.of(Skill.WOODCUTTING);
  }

  private Optional<ActiveAbility> resolveAbility(UUID playerId, Skill skill) {
    return AbilityRules.effectiveActive(
        skill, runtime.level(playerId, skill), runtime.loadout(playerId, skill));
  }

  private int adjustedCooldownSeconds(UUID playerId, int skillLevel) {
    int base = AbilityRules.cooldownSeconds(skillLevel);
    if (runtime.isPerkActive(playerId, Skill.ARCANA, "arcana_spec2_leyline")) {
      int arcanaLevel = runtime.level(playerId, Skill.ARCANA);
      double reduction = 0.08 + arcanaLevel / 10_000.0;
      return Math.max(30, (int) Math.round(base * (1.0 - reduction)));
    }
    return base;
  }

  private @Nullable BossBar createBossBar(
      Player player, ActiveAbility ability, int durationSeconds) {
    if (!runtime.preferences(player.getUniqueId()).bossBarEnabled()) {
      return null;
    }
    var bar =
        BossBar.bossBar(
            Component.text(SkillsCopy.abilityBossbar(ability.name(), durationSeconds)),
            1.0f,
            BossBar.Color.BLUE,
            BossBar.Overlay.PROGRESS);
    runtime.context().hud().bossBars().show(player, bar);
    return bar;
  }

  private void tickRunning(Player player, Skill skill) {
    var id = player.getUniqueId();
    var map = active.get(id);
    var running = map == null ? null : map.get(skill);
    if (running == null) {
      return;
    }
    if (!player.isOnline()
        || !running.span().life().equals(runtime.arenas.duel(id))
        || !canActivate(player, skill)) {
      stopRunning(player, skill, running);
      return;
    }
    var now = runtime.context().time().instant();
    if (!now.isBefore(running.span().end())) {
      stopRunning(player, skill, running);
      runtime
          .hud()
          .showAbilityCue(
              player,
              Component.text(
                  SkillsCopy.abilityWoreOff(running.ability().name()), NamedTextColor.GRAY),
              Duration.ofSeconds(2));
      runtime.fx().onAbilityEnd(player);
      return;
    }
    updateBossBar(running, now);
  }

  private static void updateBossBar(RunningAbility running, Instant now) {
    var bar = running.bossBar();
    if (bar == null) {
      return;
    }
    long totalMs =
        Math.max(1L, Duration.between(running.span().start(), running.span().end()).toMillis());
    long leftMs = Math.max(0L, Duration.between(now, running.span().end()).toMillis());
    float progress = Math.clamp((float) leftMs / (float) totalMs, 0.0f, 1.0f);
    long leftSeconds = Math.max(1L, (leftMs + 999L) / 1000L);
    bar.progress(progress);
    bar.name(Component.text(SkillsCopy.abilityBossbar(running.ability().name(), leftSeconds)));
  }

  private void stopRunning(Player player, Skill skill, RunningAbility running) {
    running.ticker().cancel();
    if (running.bossBar() != null) {
      runtime.context().hud().bossBars().hide(player, running.bossBar());
    }
    var map = active.get(player.getUniqueId());
    if (map != null) {
      map.remove(skill);
    }
  }

  private void expireArmed(Player player, Skill skill, Instant expectedExpiry) {
    var id = player.getUniqueId();
    var state = armed.get(id);
    if (state != null && state.skill() == skill && state.expiresAt().equals(expectedExpiry)) {
      armed.remove(id);
    }
  }

  /** Shows the cooldown on the action bar, at most once per {@link #COOLDOWN_NOTICE_INTERVAL}. */
  private void showCooldown(Player player, Skill skill, long remainingSeconds) {
    var id = player.getUniqueId();
    var now = runtime.context().time().instant();
    var last = lastCooldownNotice.get(id);
    if (last != null && now.isBefore(last.plus(COOLDOWN_NOTICE_INTERVAL))) {
      return;
    }
    lastCooldownNotice.put(id, now);
    runtime
        .hud()
        .showAbilityCue(
            player,
            Component.text(
                SkillsCopy.abilityOnCooldown(skill.displayName(), remainingSeconds),
                NamedTextColor.GRAY),
            Duration.ofSeconds(2));
  }

  private void disarm(UUID playerId) {
    var prior = armed.remove(playerId);
    if (prior != null) {
      prior.timeout().cancel();
    }
  }

  private boolean canReady(Player player) {
    return runtime.combatEligible(player) || runtime.arenas.duelSkills(player.getUniqueId());
  }

  private boolean canActivate(Player player, Skill skill) {
    if (runtime.combatEligible(player)
        && (!runtime.inArena(player)
            || skill.category() == SkillCategory.COMBAT
            || skill == Skill.ACROBATICS))
      return runtime.preferences(player.getUniqueId()).skillsEnabled();
    return switch (skill) {
      case SWORDS, AXES, ARCHERY, UNARMED -> runtime.arenas.duelSkills(player.getUniqueId());
      default -> false;
    };
  }

  private boolean triggerMatches(Player player) {
    var trigger = runtime.preferences(player.getUniqueId()).abilityTrigger();
    return switch (trigger) {
      case DISABLED -> false;
      case RIGHT_CLICK -> true;
      case SNEAK_RIGHT_CLICK -> player.isSneaking();
    };
  }

  private static boolean isRightClick(Action action) {
    return action == Action.RIGHT_CLICK_AIR || action == Action.RIGHT_CLICK_BLOCK;
  }
}
