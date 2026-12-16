package com.shepherdjerred.thestorm.skills.adapter.paper;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.players.Humans;
import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import com.shepherdjerred.thestorm.skills.adapter.paper.ui.SkillFx;
import com.shepherdjerred.thestorm.skills.adapter.paper.ui.SkillHud;
import com.shepherdjerred.thestorm.skills.adapter.paper.ui.SkillSay;
import com.shepherdjerred.thestorm.skills.app.BlockPosition;
import com.shepherdjerred.thestorm.skills.app.SkillLevelUp;
import com.shepherdjerred.thestorm.skills.app.SkillLevels;
import com.shepherdjerred.thestorm.skills.app.SkillLoadoutStore;
import com.shepherdjerred.thestorm.skills.app.SkillPreferencesStore;
import com.shepherdjerred.thestorm.skills.app.SkillProgress;
import com.shepherdjerred.thestorm.skills.domain.LevelUpAnnouncements;
import com.shepherdjerred.thestorm.skills.domain.Skill;
import com.shepherdjerred.thestorm.skills.domain.SkillLoadout;
import com.shepherdjerred.thestorm.skills.domain.SkillPerkCatalog;
import com.shepherdjerred.thestorm.skills.domain.SkillPreferences;
import com.shepherdjerred.thestorm.skills.domain.SkillsConfig;
import com.shepherdjerred.thestorm.skills.domain.SkillsCopy;
import java.util.ArrayList;
import java.util.EnumMap;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.function.Consumer;
import java.util.function.Predicate;
import java.util.function.UnaryOperator;
import net.kyori.adventure.text.Component;
import org.bukkit.GameMode;
import org.bukkit.Location;
import org.bukkit.World;
import org.bukkit.block.Block;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerJoinEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.inventory.ItemStack;
import org.jspecify.annotations.Nullable;

/**
 * Shared online player state cache and progression coordinator for all twenty skills. Holds online
 * progress, loadouts, and preferences loaded asynchronously on join and cleaned up on quit, and
 * provides extensible XP multiplier, activity guard, block-break guard, and Storm-item hooks.
 */
public final class SkillRuntime implements Listener {

  /** Storage ports required by the Paper skill runtime. */
  public record Stores(
      SkillLevels levels, SkillLoadoutStore loadouts, SkillPreferencesStore preferences) {}

  /** Contextual metadata describing why skill XP is being awarded. */
  public record XpContext(
      Skill skill, @Nullable Location location, @Nullable LivingEntity target, String source) {

    public static XpContext of(Skill skill, String source) {
      return new XpContext(skill, null, null, source);
    }

    public static XpContext at(Skill skill, @Nullable Location location, String source) {
      return new XpContext(skill, location, null, source);
    }

    public static XpContext combat(Skill skill, LivingEntity target, String source) {
      return new XpContext(skill, target.getLocation(), target, source);
    }
  }

  /** Hook for cross-module XP scaling (mobs, towns, tracks, arena, quests). */
  @FunctionalInterface
  public interface XpMultiplier {
    double multiplier(Player player, XpContext context);
  }

  /** Hook that can suppress skill XP in special contexts. */
  @FunctionalInterface
  public interface ActivityGuard {
    boolean allows(Player player, XpContext context);
  }

  /** Guard checked before multi-block active abilities break additional blocks. */
  @FunctionalInterface
  public interface BlockBreakGuard {
    boolean canBreak(Player player, Block block);
  }

  /** Predicate identifying Storm-tier items subject to Lv 500 repair/salvage gates. */
  @FunctionalInterface
  public interface StormItemGuard {
    boolean isStormItem(ItemStack item);
  }

  /** World, notification, protection, and item hooks wired at startup. */
  public record Hooks(
      SealedWorlds sealed,
      Consumer<SkillLevelUp> levelUps,
      BlockBreakGuard blockBreakGuard,
      StormItemGuard stormItemGuard) {

    public Hooks(SealedWorlds sealed, Consumer<SkillLevelUp> levelUps) {
      this(sealed, levelUps, (_, _) -> true, _ -> false);
    }
  }

  private final ModuleContext context;
  private final Stores stores;
  private final SkillsConfig config;
  private final Hooks hooks;
  private final Map<UUID, SkillProgress> onlineProgress = new HashMap<>();
  private final Map<UUID, Map<Skill, SkillLoadout>> onlineLoadouts = new HashMap<>();
  private final Map<UUID, SkillPreferences> onlinePreferences = new HashMap<>();
  private final Map<UUID, CompletableFuture<SkillPreferences>> preferenceWrites = new HashMap<>();
  private final Set<UUID> hintsPending = new HashSet<>();
  private final List<XpMultiplier> xpMultipliers = new ArrayList<>();
  private final List<ActivityGuard> activityGuards = new ArrayList<>();
  private final List<Consumer<Player>> quitHooks = new ArrayList<>();
  private final SkillHud hud;
  private final SkillFx fx;
  private BlockBreakGuard blockBreakGuard;
  private StormItemGuard stormItemGuard;
  private Predicate<UUID> arenaParticipant = _ -> false;
  private TreasureMaterializer treasureMaterializer = TreasureMaterializer.defaults();

  public SkillRuntime(ModuleContext context, Stores stores, SkillsConfig config, Hooks hooks) {
    this.context = context;
    this.stores = stores;
    this.config = config;
    this.hooks = hooks;
    this.hud = new SkillHud(context.hud().actionBars(), this::preferences);
    this.fx = new SkillFx(context.hud(), this::preferences);
    this.blockBreakGuard = hooks.blockBreakGuard();
    this.stormItemGuard = hooks.stormItemGuard();
  }

  public SkillHud hud() {
    return hud;
  }

  public SkillFx fx() {
    return fx;
  }

  public ModuleContext context() {
    return context;
  }

  public SkillLevels levels() {
    return stores.levels();
  }

  public SkillsConfig config() {
    return config;
  }

  public void addXpMultiplier(XpMultiplier multiplier) {
    xpMultipliers.add(multiplier);
  }

  public void addActivityGuard(ActivityGuard guard) {
    activityGuards.add(guard);
  }

  public void addQuitHook(Consumer<Player> hook) {
    quitHooks.add(hook);
  }

  public void setBlockBreakGuard(BlockBreakGuard blockBreakGuard) {
    this.blockBreakGuard = blockBreakGuard;
  }

  public void setStormItemGuard(StormItemGuard stormItemGuard) {
    this.stormItemGuard = stormItemGuard;
  }

  public void setArenaParticipant(Predicate<UUID> arenaParticipant) {
    this.arenaParticipant = arenaParticipant;
  }

  public TreasureMaterializer treasureMaterializer() {
    return treasureMaterializer;
  }

  public void setTreasureMaterializer(TreasureMaterializer treasureMaterializer) {
    this.treasureMaterializer = treasureMaterializer;
  }

  /** Whether {@code player} earns skill progress: survival mode, outside any sealed world. */
  public boolean survival(Player player) {
    return player.getGameMode() == GameMode.SURVIVAL && !hooks.sealed().isSealed(player.getWorld());
  }

  /** Whether {@code player} is currently participating in an active Mob Arena (never sealed). */
  public boolean inArena(Player player) {
    return !hooks.sealed().isSealed(player.getWorld())
        && arenaParticipant.test(player.getUniqueId());
  }

  public boolean isSealed(World world) {
    return hooks.sealed().isSealed(world);
  }

  public boolean canBreak(Player player, Block block) {
    return blockBreakGuard.canBreak(player, block);
  }

  public boolean isStormItem(ItemStack item) {
    return stormItemGuard.isStormItem(item);
  }

  public int level(UUID playerId, Skill skill) {
    var progress = onlineProgress.get(playerId);
    return progress == null ? 0 : progress.level(skill);
  }

  public SkillProgress progress(UUID playerId) {
    return onlineProgress.getOrDefault(playerId, new SkillProgress(Map.of()));
  }

  public SkillLoadout loadout(UUID playerId, Skill skill) {
    var map = onlineLoadouts.get(playerId);
    return map == null ? SkillLoadout.empty() : map.getOrDefault(skill, SkillLoadout.empty());
  }

  /**
   * The level passives scale with: the player's real level, or 0 while they have switched skills
   * off. Every passive perk reads its level through here or {@link #isPerkActive}.
   */
  public int perkLevel(UUID playerId, Skill skill) {
    return preferences(playerId).skillsEnabled() ? level(playerId, skill) : 0;
  }

  public boolean isPerkActive(UUID playerId, Skill skill, String perkId) {
    return SkillPerkCatalog.isPerkActive(
        skill, perkId, perkLevel(playerId, skill), loadout(playerId, skill));
  }

  public SkillPreferences preferences(UUID playerId) {
    return onlinePreferences.getOrDefault(playerId, SkillPreferences.defaults());
  }

  /** A known master-switch value with no queued preference writes that might change it. */
  boolean skillsAlreadySet(UUID playerId, boolean enabled) {
    var saved = onlinePreferences.get(playerId);
    return saved != null
        && saved.skillsEnabled() == enabled
        && !preferenceWrites.containsKey(playerId);
  }

  public CompletableFuture<SkillLoadout> updateLoadout(
      UUID playerId, Skill skill, SkillLoadout loadout) {
    return stores
        .loadouts()
        .save(playerId, skill, loadout)
        .whenCompleteAsync(
            (saved, failure) -> {
              if (failure == null && saved != null) {
                onlineLoadouts
                    .computeIfAbsent(playerId, _ -> new EnumMap<>(Skill.class))
                    .put(skill, saved);
              }
            },
            context.scheduler().mainThread());
  }

  /**
   * {@code playerId}'s preferences: the loaded copy while they are online, otherwise the stored
   * row.
   */
  public CompletableFuture<SkillPreferences> storedPreferences(UUID playerId) {
    var loaded = onlinePreferences.get(playerId);
    if (loaded != null) {
      return CompletableFuture.completedFuture(loaded);
    }
    return stores.preferences().get(playerId);
  }

  public CompletableFuture<SkillPreferences> updatePreferences(
      UUID playerId, UnaryOperator<SkillPreferences> change) {
    var previous = preferenceWrites.get(playerId);
    var current =
        previous == null
            ? storedPreferences(playerId)
            : previous.exceptionallyCompose(failure -> storedPreferences(playerId));
    var write =
        current
            .thenCompose(prefs -> stores.preferences().save(playerId, change.apply(prefs)))
            .whenCompleteAsync(
                (saved, failure) -> {
                  if (failure == null && context.plugin().getServer().getPlayer(playerId) != null) {
                    applyPreferences(playerId, saved);
                  }
                },
                context.scheduler().mainThread());
    preferenceWrites.put(playerId, write);
    var _ = write.whenComplete((saved, failure) -> preferenceWrites.remove(playerId, write));
    return write;
  }

  private void applyPreferences(UUID playerId, SkillPreferences preferences) {
    onlinePreferences.put(playerId, preferences);
    if (!preferences.skillsEnabled() || !preferences.actionBarXp()) {
      hud.clearXp(playerId);
    }
  }

  /** Awards skill XP after survival, sealed-world, activity-guard, and multiplier checks. */
  public void award(Player player, Skill skill, int baseXp, XpContext xpContext) {
    if (baseXp <= 0 || !survival(player)) {
      return;
    }
    for (var guard : activityGuards) {
      if (!guard.allows(player, xpContext)) {
        return;
      }
    }
    int finalXp = scaledXp(player, baseXp, xpContext);
    if (finalXp <= 0) {
      return;
    }
    var id = player.getUniqueId();
    awardUnfiltered(id, player.getName(), skill, finalXp);
  }

  /**
   * Awards skill XP directly without world-sealing or multiplier filters (used for post-match
   * settled rewards such as Search &amp; Destroy).
   */
  public void awardUnfiltered(UUID playerId, String playerName, Skill skill, int xp) {
    if (xp <= 0) {
      return;
    }
    var _ =
        stores
            .levels()
            .award(playerId, playerName, skill, xp)
            .whenCompleteAsync(
                (progress, failure) -> {
                  if (failure != null || progress == null) {
                    context
                        .logger()
                        .error("Could not award {} experience to {}", skill, playerId, failure);
                    return;
                  }
                  var online = context.plugin().getServer().getPlayer(playerId);
                  if (online != null) {
                    applyAwardProgress(online, skill, xp, progress);
                  }
                },
                context.scheduler().mainThread());
  }

  private int scaledXp(Player player, int baseXp, XpContext xpContext) {
    double factor = 1.0;
    for (var multiplier : xpMultipliers) {
      factor *= Math.max(0.0, multiplier.multiplier(player, xpContext));
    }
    return (int) Math.round(baseXp * factor);
  }

  private void applyAwardProgress(
      Player player, Skill skill, int awardedXp, SkillProgress progress) {
    if (!player.isOnline()) {
      return;
    }
    var id = player.getUniqueId();
    var prior = onlineProgress.get(id);
    onlineProgress.put(id, prior == null ? progress : newerProgress(prior, progress));
    hud.showXpTick(player, skill, awardedXp, progress);
    if (prior != null && progress.level(skill) > prior.level(skill)) {
      int priorLevel = prior.level(skill);
      int newLevel = progress.level(skill);
      if (preferences(id).skillsEnabled()
          && LevelUpAnnouncements.worthAnnouncing(skill, priorLevel, newLevel)) {
        notifyChat(
            player, SkillSay.success(SkillsCopy.gameplayLevelUp(skill.displayName(), newLevel)));
        fx.onLevelUp(player, newLevel);
      }
      hooks.levelUps().accept(new SkillLevelUp(id, skill, priorLevel, newLevel));
    }
  }

  /**
   * Sends a skill notification to chat unless the player muted skill chat or switched skills off.
   * The first one a player sees also carries a one-time hint naming the settings menu.
   */
  public void notifyChat(Player player, Component message) {
    var id = player.getUniqueId();
    var prefs = preferences(id);
    if (!prefs.skillsEnabled() || !prefs.chatNotifications()) {
      return;
    }
    player.sendMessage(message);
    // Only a loaded row may be rewritten, or the defaults would replace the player's choices.
    if (!prefs.hintShown() && onlinePreferences.containsKey(id) && hintsPending.add(id)) {
      player.sendMessage(SkillSay.quietHint());
      onlinePreferences.put(id, prefs.withHintShown(true));
      var _ =
          updatePreferences(id, current -> current.withHintShown(true))
              .whenComplete((saved, failure) -> {
                hintsPending.remove(id);
                if (failure != null) {
                  onlinePreferences.computeIfPresent(
                      id, (_, current) -> current.withHintShown(false));
                  context.logger().error("Could not record the skills hint for {}", id, failure);
                }
              });
    }
  }

  @EventHandler
  void onJoin(PlayerJoinEvent event) {
    if (!Humans.isHuman(event.getPlayer())) {
      return;
    }
    var player = event.getPlayer();
    var id = player.getUniqueId();
    var _ =
        stores
            .levels()
            .progress(id)
            .whenCompleteAsync(
                (progress, failure) -> {
                  if (failure != null) {
                    context
                        .logger()
                        .error("Could not load skills for {}", player.getName(), failure);
                  } else if (player.isOnline() && progress != null) {
                    onlineProgress.merge(id, progress, SkillRuntime::newerProgress);
                  }
                },
                context.scheduler().mainThread());
    var _ =
        stores
            .loadouts()
            .getAll(id)
            .whenCompleteAsync(
                (loadouts, failure) -> {
                  if (failure != null) {
                    context
                        .logger()
                        .error("Could not load skill loadouts for {}", player.getName(), failure);
                  } else if (player.isOnline() && loadouts != null) {
                    var copy = new EnumMap<Skill, SkillLoadout>(Skill.class);
                    copy.putAll(loadouts);
                    onlineLoadouts.put(id, copy);
                  }
                },
                context.scheduler().mainThread());
    var _ =
        stores
            .preferences()
            .get(id)
            .whenCompleteAsync(
                (prefs, failure) -> {
                  if (failure != null) {
                    context
                        .logger()
                        .error(
                            "Could not load skill preferences for {}", player.getName(), failure);
                  } else if (player.isOnline() && prefs != null) {
                    applyPreferences(id, prefs);
                  }
                },
                context.scheduler().mainThread());
  }

  @EventHandler
  void onQuit(PlayerQuitEvent event) {
    if (!Humans.isHuman(event.getPlayer())) {
      return;
    }
    var player = event.getPlayer();
    var id = player.getUniqueId();
    onlineProgress.remove(id);
    onlineLoadouts.remove(id);
    onlinePreferences.remove(id);
    hud.clear(id);
    for (var hook : quitHooks) {
      hook.accept(player);
    }
  }

  void seedProgress(UUID playerId, SkillProgress progress) {
    onlineProgress.put(playerId, progress);
  }

  void seedLoadout(UUID playerId, Skill skill, SkillLoadout loadout) {
    onlineLoadouts.computeIfAbsent(playerId, _ -> new EnumMap<>(Skill.class)).put(skill, loadout);
  }

  void seedPreferences(UUID playerId, SkillPreferences preferences) {
    onlinePreferences.put(playerId, preferences);
  }

  static BlockPosition position(Block block) {
    return new BlockPosition(block.getWorld().getUID(), block.getX(), block.getY(), block.getZ());
  }

  private static SkillProgress newerProgress(SkillProgress prior, SkillProgress next) {
    var merged = new EnumMap<Skill, Long>(Skill.class);
    for (var skill : Skill.values()) {
      merged.put(
          skill,
          Math.max(
              prior.experience().getOrDefault(skill, 0L),
              next.experience().getOrDefault(skill, 0L)));
    }
    return new SkillProgress(merged);
  }
}
