package com.shepherdjerred.thestorm.titles.adapter.paper;

import com.shepherdjerred.thestorm.arena.app.ArenaCatalog;
import com.shepherdjerred.thestorm.arena.app.ArenaRecords;
import com.shepherdjerred.thestorm.chat.app.PrefixRegistry;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.players.Humans;
import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.quests.app.QuestCompletions;
import com.shepherdjerred.thestorm.skills.app.SkillLevelUp;
import com.shepherdjerred.thestorm.skills.app.SkillLevels;
import com.shepherdjerred.thestorm.skills.app.SkillSignals;
import com.shepherdjerred.thestorm.titles.app.TitleStore;
import com.shepherdjerred.thestorm.titles.domain.TitleCatalog;
import com.shepherdjerred.thestorm.titles.domain.TitleDefinition;
import com.shepherdjerred.thestorm.titles.domain.TitleProgressSnapshot;
import com.shepherdjerred.thestorm.tracks.app.Track;
import com.shepherdjerred.thestorm.tracks.app.TrackLevels;
import com.shepherdjerred.thestorm.tracks.app.TrackSignals;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.ToIntFunction;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickEvent;
import net.kyori.adventure.text.event.HoverEvent;
import net.kyori.adventure.text.format.NamedTextColor;
import net.kyori.adventure.text.minimessage.MiniMessage;
import org.bukkit.Statistic;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerAdvancementDoneEvent;
import org.bukkit.event.player.PlayerJoinEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.jspecify.annotations.Nullable;

/**
 * Runtime state for player chat titles: thread-safe prefix cache for {@link PrefixRegistry}, join
 * loading, progression snapshots, equip/clear actions, and live unlock notifications.
 */
public final class TitleRuntime implements Listener {

  private static final MiniMessage MINI = MiniMessage.miniMessage();
  private static final int TICKS_PER_HOUR = 20 * 3600;

  private final ModuleContext context;
  private final TitleStore store;
  private final ToIntFunction<Player> advancementCounter;
  private final ConcurrentHashMap<UUID, String> activePrefixes = new ConcurrentHashMap<>();
  private final ConcurrentHashMap<UUID, String> equippedIds = new ConcurrentHashMap<>();
  private final ConcurrentHashMap<UUID, Long> revisions = new ConcurrentHashMap<>();

  public TitleRuntime(ModuleContext context, TitleStore store) {
    this(context, store, player -> countServerAdvancements(context, player));
  }

  TitleRuntime(ModuleContext context, TitleStore store, ToIntFunction<Player> advancementCounter) {
    this.context = context;
    this.store = store;
    this.advancementCounter = advancementCounter;
  }

  /** Wires chat prefix registration, listeners, signal subscriptions, and online players. */
  public void install() {
    context
        .services()
        .find(PrefixRegistry.class)
        .ifPresent(registry -> registry.registerPrefixProvider(this::prefix));
    context.plugin().getServer().getPluginManager().registerEvents(this, context.plugin());
    context
        .services()
        .find(SkillSignals.class)
        .ifPresent(signals -> signals.subscribe(this::onSkill));
    context
        .services()
        .find(TrackSignals.class)
        .ifPresent(signals -> signals.subscribePurchases(this::onTrack));
    for (var player : context.plugin().getServer().getOnlinePlayers()) {
      if (Humans.isHuman(player)) {
        loadPlayer(player.getUniqueId());
      }
    }
  }

  public ModuleContext context() {
    return context;
  }

  /** O(1), thread-safe, non-blocking MiniMessage prefix for {@link PrefixRegistry}. */
  public String prefix(UUID playerId) {
    return activePrefixes.getOrDefault(playerId, "");
  }

  /** Currently cached title id, or empty string if explicitly cleared. */
  public String equippedId(UUID playerId) {
    return equippedIds.getOrDefault(playerId, TitleCatalog.DEFAULT_ID);
  }

  @EventHandler
  void onJoin(PlayerJoinEvent event) {
    if (Humans.isHuman(event.getPlayer())) {
      loadPlayer(event.getPlayer().getUniqueId());
    }
  }

  @EventHandler
  void onQuit(PlayerQuitEvent event) {
    evict(event.getPlayer().getUniqueId());
  }

  @EventHandler
  void onAdvancement(PlayerAdvancementDoneEvent event) {
    var player = event.getPlayer();
    if (!Humans.isHuman(player)) {
      return;
    }
    if (event.getAdvancement().getKey().getKey().startsWith("recipes/")) {
      return;
    }
    int count = completedAdvancements(player);
    notifyUnlocked(player, TitleCatalog.newlyUnlockedForAdvancements(count));
  }

  public void loadPlayer(UUID playerId) {
    activePrefixes.putIfAbsent(playerId, TitleCatalog.defaultTitle().miniMessage());
    equippedIds.putIfAbsent(playerId, TitleCatalog.DEFAULT_ID);
    long expectedRevision = revisions.computeIfAbsent(playerId, ignored -> 0L);
    var _ =
        store
            .equipped(playerId)
            .whenCompleteAsync(
                (equipped, failure) -> {
                  if (failure != null) {
                    context.logger().warn("Failed to load title for {}", playerId, failure);
                    return;
                  }
                  if (Long.valueOf(expectedRevision).equals(revisions.get(playerId))) {
                    applyCached(playerId, equipped.orElse(null));
                  }
                },
                context.scheduler().mainThread());
  }

  public void evict(UUID playerId) {
    activePrefixes.remove(playerId);
    equippedIds.remove(playerId);
    revisions.remove(playerId);
  }

  public CompletableFuture<Void> resetPlayer(UUID playerId) {
    evict(playerId);
    return store.reset(playerId);
  }

  /** Attempts to equip {@code titleId} for {@code player} after verifying unlock eligibility. */
  public void equip(Player player, String titleId) {
    var found = TitleCatalog.byId(titleId);
    if (found.isEmpty()) {
      player.sendMessage(HouseStyle.error("Titles", Component.text("Unknown title: " + titleId)));
      return;
    }
    var definition = found.orElseThrow();
    var _ =
        snapshot(player)
            .whenCompleteAsync(
                (snap, failure) -> finishEquip(player, definition, snap, failure),
                context.scheduler().mainThread());
  }

  /** Explicitly clears {@code player}'s active chat title. */
  public void clear(Player player) {
    var id = player.getUniqueId();
    revisions.merge(id, 1L, Long::sum);
    applyCached(id, null);
    var _ =
        store
            .setEquipped(id, null)
            .whenCompleteAsync(
                (ignored, failure) -> {
                  if (failure != null) {
                    context.logger().warn("Failed to clear title for {}", id, failure);
                  }
                },
                context.scheduler().mainThread());
    player.sendMessage(HouseStyle.info("Titles", Component.text("Your title has been cleared.")));
  }

  /** Builds a non-blocking {@link TitleProgressSnapshot} from every enabled progression source. */
  public CompletableFuture<TitleProgressSnapshot> snapshot(Player player) {
    var id = player.getUniqueId();
    var tracks = trackLevels(player);
    int playtime = playtimeHours(player);
    int quests = completedQuests(id);
    int advancements = completedAdvancements(player);
    var skillsFuture = skillSnapshot(id);
    var arenaFuture = bestArenaWave(id);
    return skillsFuture.thenCombine(
        arenaFuture,
        (skills, bestWave) ->
            new TitleProgressSnapshot(
                skills,
                tracks,
                new TitleProgressSnapshot.ActivitySnapshot(
                    playtime, quests, bestWave, advancements)));
  }

  private void finishEquip(
      Player player,
      TitleDefinition definition,
      @Nullable TitleProgressSnapshot snap,
      @Nullable Throwable failure) {
    if (!player.isOnline()) {
      return;
    }
    if (failure != null || snap == null) {
      context.logger().warn("Failed to check title unlock for {}", player.getUniqueId(), failure);
      player.sendMessage(
          HouseStyle.error("Titles", Component.text("Could not verify title right now.")));
      return;
    }
    if (!TitleCatalog.isUnlocked(definition, snap)) {
      player.sendMessage(
          HouseStyle.error(
              "Titles",
              Component.text(
                  definition.displayName()
                      + " is locked ("
                      + definition.meta().requirementHint()
                      + ").")));
      return;
    }
    var id = player.getUniqueId();
    revisions.merge(id, 1L, Long::sum);
    applyCached(id, definition.id());
    var _ =
        store
            .setEquipped(id, definition.id())
            .whenCompleteAsync(
                (ignored, saveFailure) -> {
                  if (saveFailure != null) {
                    context.logger().warn("Failed to save title for {}", id, saveFailure);
                  }
                },
                context.scheduler().mainThread());
    player.sendMessage(
        HouseStyle.success(
            "Titles",
            Component.text("Equipped title ")
                .append(MINI.deserialize(definition.miniMessage()))
                .append(Component.text("."))));
  }

  private void onSkill(SkillLevelUp levelUp) {
    var player = context.plugin().getServer().getPlayer(levelUp.player());
    if (player == null || !Humans.isHuman(player)) {
      return;
    }
    notifyUnlocked(
        player,
        TitleCatalog.newlyUnlockedForSkill(levelUp.skillId(), levelUp.from(), levelUp.to()));
  }

  private void onTrack(TrackSignals.Grant grant) {
    var player = context.plugin().getServer().getPlayer(grant.player());
    if (player == null || !Humans.isHuman(player)) {
      return;
    }
    notifyUnlocked(player, TitleCatalog.newlyUnlockedForTrack(grant.track().id(), grant.level()));
  }

  private void notifyUnlocked(Player player, List<TitleDefinition> unlocked) {
    for (var definition : unlocked) {
      var equipButton =
          Component.text("[Equip]", NamedTextColor.GOLD)
              .clickEvent(ClickEvent.runCommand("/title set " + definition.id()))
              .hoverEvent(
                  HoverEvent.showText(
                      Component.text("Click to equip " + definition.displayName())));
      player.sendMessage(
          HouseStyle.success(
              "Titles",
              Component.text("Unlocked title ")
                  .append(MINI.deserialize(definition.miniMessage()))
                  .append(Component.text(" "))
                  .append(equipButton)));
    }
  }

  private void applyCached(UUID playerId, @Nullable String titleId) {
    if (titleId == null || titleId.isBlank()) {
      equippedIds.put(playerId, "");
      activePrefixes.put(playerId, "");
      return;
    }
    var resolved = TitleCatalog.byId(titleId).orElseGet(TitleCatalog::defaultTitle);
    equippedIds.put(playerId, resolved.id());
    activePrefixes.put(playerId, resolved.miniMessage());
  }

  private CompletableFuture<TitleProgressSnapshot.SkillSnapshot> skillSnapshot(UUID playerId) {
    return context
        .services()
        .find(SkillLevels.class)
        .map(levels ->
            levels
                .progress(playerId)
                .handle((progress, err) -> {
                  if (err != null || progress == null) {
                    return new TitleProgressSnapshot.SkillSnapshot(Map.of(), 0);
                  }
                  return new TitleProgressSnapshot.SkillSnapshot(
                      progress.levels(), progress.powerLevel());
                }))
        .orElseGet(() ->
            CompletableFuture.completedFuture(
                new TitleProgressSnapshot.SkillSnapshot(Map.of(), 0)));
  }

  private CompletableFuture<Integer> bestArenaWave(UUID playerId) {
    var catalogOpt = context.services().find(ArenaCatalog.class);
    var recordsOpt = context.services().find(ArenaRecords.class);
    if (catalogOpt.isEmpty() || recordsOpt.isEmpty()) {
      return CompletableFuture.completedFuture(0);
    }
    var records = recordsOpt.orElseThrow();
    CompletableFuture<Integer> combined = CompletableFuture.completedFuture(0);
    for (var arenaId : catalogOpt.orElseThrow().ids()) {
      var waveFuture =
          records
              .bestWave(playerId, arenaId)
              .handle((opt, err) -> err == null && opt != null ? opt.orElse(0) : 0);
      combined = combined.thenCombine(waveFuture, Math::max);
    }
    return combined;
  }

  private Map<String, Integer> trackLevels(Player player) {
    var levelsOpt = context.services().find(TrackLevels.class);
    if (levelsOpt.isEmpty()) {
      return Map.of();
    }
    var levels = levelsOpt.orElseThrow();
    var map = new LinkedHashMap<String, Integer>();
    for (var track : Track.values()) {
      map.put(track.id(), levels.level(player, track));
    }
    return Map.copyOf(map);
  }

  private int completedQuests(UUID playerId) {
    return context
        .services()
        .find(QuestCompletions.class)
        .map(completions -> completions.counted(playerId).orElse(0))
        .orElse(0);
  }

  private int playtimeHours(Player player) {
    int ticks = player.getStatistic(Statistic.PLAY_ONE_MINUTE);
    return Math.max(0, ticks / TICKS_PER_HOUR);
  }

  private int completedAdvancements(Player player) {
    return advancementCounter.applyAsInt(player);
  }

  private static int countServerAdvancements(ModuleContext context, Player player) {
    int count = 0;
    var iterator = context.plugin().getServer().advancementIterator();
    while (iterator.hasNext()) {
      var adv = iterator.next();
      if (!adv.getKey().getKey().startsWith("recipes/")
          && player.getAdvancementProgress(adv).isDone()) {
        count++;
      }
    }
    return count;
  }
}
