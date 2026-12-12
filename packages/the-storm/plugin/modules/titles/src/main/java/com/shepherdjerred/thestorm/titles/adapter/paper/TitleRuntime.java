package com.shepherdjerred.thestorm.titles.adapter.paper;

import com.shepherdjerred.thestorm.arena.app.ArenaCatalog;
import com.shepherdjerred.thestorm.arena.app.ArenaEvents;
import com.shepherdjerred.thestorm.arena.app.ArenaNotification;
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
import com.shepherdjerred.thestorm.titles.domain.TitleSource;
import com.shepherdjerred.thestorm.titles.domain.TitleUnlock;
import com.shepherdjerred.thestorm.tracks.app.Track;
import com.shepherdjerred.thestorm.tracks.app.TrackLevels;
import com.shepherdjerred.thestorm.tracks.app.TrackSignals;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.EnumSet;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.ToIntFunction;
import net.kyori.adventure.text.Component;
import org.bukkit.Statistic;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerAdvancementDoneEvent;
import org.bukkit.event.player.PlayerJoinEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.jspecify.annotations.Nullable;

/**
 * Runtime state for player chat titles: the thread-safe prefix cache for {@link PrefixRegistry},
 * equip and clear actions, and unlock checks.
 *
 * <p>An unlock check compares a player's live progress with their recorded unlocks, records what is
 * new and announces it. Checks for one player run one at a time, so two triggers never announce the
 * same title twice. Progress restored on join is recorded quietly as backfilled; progress earned
 * while online is announced.
 */
public final class TitleRuntime implements Listener {

  private static final int TICKS_PER_HOUR = 20 * 3600;
  private static final Duration PLAYTIME_CHECK = Duration.ofMinutes(1);

  private final ModuleContext context;
  private final TitleStore store;
  private final TitleText text;
  private final UnlockNotices notices;
  private final ToIntFunction<Player> advancementCounter;
  private final ConcurrentHashMap<UUID, String> activePrefixes = new ConcurrentHashMap<>();
  private final ConcurrentHashMap<UUID, String> equippedIds = new ConcurrentHashMap<>();
  private final ConcurrentHashMap<UUID, String> shownIds = new ConcurrentHashMap<>();
  private final ConcurrentHashMap<UUID, Long> revisions = new ConcurrentHashMap<>();
  private final ConcurrentHashMap<UUID, Map<String, TitleUnlock>> unlocks =
      new ConcurrentHashMap<>();
  private final ConcurrentHashMap<UUID, TitleProgressSnapshot> checked = new ConcurrentHashMap<>();
  private final ConcurrentHashMap<UUID, CompletableFuture<Void>> checks = new ConcurrentHashMap<>();
  private final ConcurrentHashMap<UUID, Integer> playtimes = new ConcurrentHashMap<>();
  private final ConcurrentHashMap<UUID, Integer> arenaWaves = new ConcurrentHashMap<>();
  private final List<Runnable> closers = new ArrayList<>();
  private final TitlePermissions titlePermissions;

  public TitleRuntime(ModuleContext context, TitleStore store, ZoneId zone) {
    this(context, store, zone, player -> countServerAdvancements(context, player));
  }

  TitleRuntime(
      ModuleContext context,
      TitleStore store,
      ZoneId zone,
      ToIntFunction<Player> advancementCounter) {
    this.context = context;
    this.store = store;
    this.text = new TitleText(zone);
    this.notices = new UnlockNotices(text);
    this.advancementCounter = advancementCounter;
    this.titlePermissions = new TitlePermissions(context.plugin().getServer().getPluginManager());
  }

  /** Wires chat prefix registration, listeners, progress signals, and online players. */
  public void install() {
    titlePermissions.register();
    closers.add(titlePermissions::unregister);
    var services = context.services();
    services
        .find(PrefixRegistry.class)
        .ifPresent(registry -> registry.registerPrefixProvider(this::prefix));
    context.plugin().getServer().getPluginManager().registerEvents(this, context.plugin());
    services.find(SkillSignals.class).ifPresent(signals -> signals.subscribe(this::onSkill));
    services
        .find(TrackSignals.class)
        .ifPresent(signals -> {
          signals.subscribePurchases(grant -> check(grant.player(), false));
          signals.subscribeLoaded(player -> check(player, true));
        });
    services
        .find(QuestCompletions.class)
        .ifPresent(quests -> {
          var subscription = quests.subscribe(this::onQuests);
          closers.add(subscription::close);
        });
    services
        .find(ArenaEvents.class)
        .ifPresent(events -> {
          var subscription = events.subscribe(this::onArena);
          closers.add(subscription::close);
        });
    var playtime =
        context.scheduler().repeatOnMainThread(PLAYTIME_CHECK, PLAYTIME_CHECK, this::checkPlaytime);
    closers.add(playtime::cancel);
    for (var player : context.plugin().getServer().getOnlinePlayers()) {
      if (Humans.isHuman(player)) {
        start(player, Optional.empty());
      }
    }
  }

  /** Cancels the playtime check and progress subscriptions. */
  public void stop() {
    closers.forEach(Runnable::run);
    closers.clear();
  }

  public ModuleContext context() {
    return context;
  }

  TitleText text() {
    return text;
  }

  /** O(1), thread-safe, non-blocking MiniMessage prefix for {@link PrefixRegistry}. */
  public String prefix(UUID playerId) {
    return activePrefixes.getOrDefault(playerId, "");
  }

  /** The title id shown in chat, or an empty string if explicitly cleared. */
  public String equippedId(UUID playerId) {
    return shownIds.getOrDefault(playerId, TitleCatalog.DEFAULT_ID);
  }

  /** When {@code playerId} first held {@code titleId}, once recorded. */
  public Optional<TitleUnlock> unlockOf(UUID playerId, String titleId) {
    return Optional.ofNullable(unlocks.getOrDefault(playerId, Map.of()).get(titleId));
  }

  /** Title ids {@code playerId} can equip with {@code snapshot}. */
  public Set<String> heldIds(UUID playerId, TitleProgressSnapshot snapshot) {
    return TitleCatalog.heldIds(snapshot, unlocks.getOrDefault(playerId, Map.of()).keySet());
  }

  @EventHandler
  void onJoin(PlayerJoinEvent event) {
    var player = event.getPlayer();
    if (Humans.isHuman(player)) {
      var firstJoin =
          player.hasPlayedBefore()
              ? Optional.<Instant>empty()
              : Optional.of(context.time().instant());
      start(player, firstJoin);
    }
  }

  @EventHandler
  void onQuit(PlayerQuitEvent event) {
    evict(event.getPlayer().getUniqueId());
  }

  @EventHandler
  void onAdvancement(PlayerAdvancementDoneEvent event) {
    if (!event.getAdvancement().getKey().getKey().startsWith("recipes/")) {
      reconcile(event.getPlayer(), false);
    }
  }

  private void start(Player player, Optional<Instant> firstJoin) {
    var id = player.getUniqueId();
    playtimes.put(id, playtimeHours(player));
    loadPlayer(id);
    reconcile(player, true, firstJoin);
  }

  public void loadPlayer(UUID playerId) {
    if (!activePrefixes.containsKey(playerId)) {
      refreshPrefix(playerId);
    }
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
                    applyEquipped(playerId, equipped.orElse(null));
                  }
                },
                context.scheduler().mainThread());
  }

  public void evict(UUID playerId) {
    activePrefixes.remove(playerId);
    equippedIds.remove(playerId);
    shownIds.remove(playerId);
    revisions.remove(playerId);
    unlocks.remove(playerId);
    checked.remove(playerId);
    checks.remove(playerId);
    playtimes.remove(playerId);
    arenaWaves.remove(playerId);
  }

  public CompletableFuture<Void> resetPlayer(UUID playerId) {
    evict(playerId);
    return store.reset(playerId);
  }

  /**
   * Captures {@code player}'s progress now, then checks it against their recorded unlocks after any
   * check already running for them. {@code restoring} marks progress restored rather than just
   * earned, which is recorded quietly.
   */
  public void reconcile(Player player, boolean restoring) {
    reconcile(player, restoring, Optional.empty());
  }

  private void reconcile(Player player, boolean restoring, Optional<Instant> firstJoin) {
    if (!Humans.isHuman(player)) {
      return;
    }
    var id = player.getUniqueId();
    var main = context.scheduler().mainThread();
    var captured = snapshot(player);
    checks.compute(
        id,
        (key, running) ->
            (running == null ? CompletableFuture.<Void>completedFuture(null) : running)
                .thenComposeAsync(
                    ignored -> runCheck(player, captured, restoring, firstJoin), main));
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
    applyEquipped(id, null);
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

  /**
   * Builds a non-blocking {@link TitleProgressSnapshot} from every enabled progression source. Call
   * on the main thread. Fails if a progression source cannot be read.
   */
  public CompletableFuture<TitleProgressSnapshot> snapshot(Player player) {
    var id = player.getUniqueId();
    var pending = EnumSet.noneOf(TitleSource.class);
    var tracks = trackLevels(player, pending);
    int quests = completedQuests(id, pending);
    int playtime = playtimeHours(player);
    int advancements = advancementCounter.applyAsInt(player);
    int seenWave = arenaWaves.getOrDefault(id, 0);
    var loading = Set.copyOf(pending);
    var permissions = new LinkedHashSet<String>();
    for (var node : TitleCatalog.permissionNodes()) {
      if (player.hasPermission(node)) {
        permissions.add(node);
      }
    }
    return skillSnapshot(id)
        .thenCombine(
            bestArenaWave(id),
            (skills, bestWave) ->
                new TitleProgressSnapshot(
                    skills,
                    tracks,
                    new TitleProgressSnapshot.ActivitySnapshot(
                        playtime, quests, Math.max(bestWave, seenWave), advancements),
                    permissions,
                    loading));
  }

  private CompletableFuture<Void> runCheck(
      Player player,
      CompletableFuture<TitleProgressSnapshot> captured,
      boolean restoring,
      Optional<Instant> firstJoin) {
    if (!player.isOnline()) {
      return CompletableFuture.completedFuture(null);
    }
    var id = player.getUniqueId();
    return captured
        .thenCombine(store.unlocks(id), Check::new)
        .thenComposeAsync(
            found -> record(player, found, restoring, firstJoin), context.scheduler().mainThread())
        .exceptionally(failure -> {
          context.logger().warn("Could not check titles for {}", id, failure);
          return null;
        });
  }

  private CompletableFuture<Void> record(
      Player player, Check found, boolean restoring, Optional<Instant> firstJoin) {
    if (!player.isOnline()) {
      return CompletableFuture.completedFuture(null);
    }
    var id = player.getUniqueId();
    checked.put(id, found.snapshot());
    unlocks.put(id, found.recorded());
    var plan = TitleCatalog.plan(found.snapshot(), found.recorded().keySet(), restoring);
    if (plan.isEmpty()) {
      refreshPrefix(id);
      return CompletableFuture.completedFuture(null);
    }
    var at = context.time().instant();
    var earned = new TitleUnlock(at, !plan.announce());
    var records = new LinkedHashMap<String, TitleUnlock>();
    plan.titles().forEach(definition -> records.put(definition.id(), earned));
    var announced =
        plan.announce()
            ? plan.titles().stream()
                .filter(title -> !title.id().equals(TitleCatalog.DEFAULT_ID))
                .toList()
            : List.<TitleDefinition>of();
    if (!records.containsKey(TitleCatalog.DEFAULT_ID)) {
      return saveUnlocks(player, records, announced);
    }
    var newcomer =
        firstJoin.isPresent()
            ? CompletableFuture.completedFuture(new TitleUnlock(firstJoin.orElseThrow(), false))
            : savedNewcomer(id, at);
    return newcomer.thenComposeAsync(
        unlock -> {
          records.put(TitleCatalog.DEFAULT_ID, unlock);
          return saveUnlocks(player, records, announced);
        },
        context.scheduler().mainThread());
  }

  private CompletableFuture<TitleUnlock> savedNewcomer(UUID id, Instant observedAt) {
    var server = context.plugin().getServer();
    return context
        .compute()
        .submit(() -> {
          // Reading the first-played timestamp may load saved player data from disk.
          long millis = server.getOfflinePlayer(id).getFirstPlayed();
          var firstPlayed = Instant.ofEpochMilli(millis);
          return millis > 0 && !firstPlayed.isAfter(observedAt)
              ? new TitleUnlock(firstPlayed, false)
              : new TitleUnlock(observedAt, true);
        });
  }

  private CompletableFuture<Void> saveUnlocks(
      Player player, Map<String, TitleUnlock> records, List<TitleDefinition> announced) {
    if (!player.isOnline()) {
      return CompletableFuture.completedFuture(null);
    }
    var id = player.getUniqueId();
    return store
        .recordUnlocks(id, records)
        .thenRunAsync(
            () -> {
              if (!player.isOnline()) {
                return;
              }
              var merged = new HashMap<>(unlocks.getOrDefault(id, Map.of()));
              records.forEach(merged::putIfAbsent);
              unlocks.put(id, Map.copyOf(merged));
              refreshPrefix(id);
              if (!announced.isEmpty()) {
                notices.announce(player, announced);
              }
            },
            context.scheduler().mainThread());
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
    var id = player.getUniqueId();
    if (!TitleCatalog.holds(definition, snap, unlocks.getOrDefault(id, Map.of()).keySet())) {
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
    revisions.merge(id, 1L, Long::sum);
    checked.put(id, snap);
    applyEquipped(id, definition.id());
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
                .append(text.styled(definition))
                .append(Component.text("."))));
  }

  private void onSkill(SkillLevelUp levelUp) {
    check(levelUp.player(), false);
  }

  private void onQuests(QuestCompletions.Standing standing) {
    check(standing.player(), standing.origin() == QuestCompletions.Standing.Origin.LOADED);
  }

  /** A cleared wave proves its fighters reached it, before their best wave is saved. */
  private void onArena(ArenaNotification notification) {
    for (var milestone : notification.milestones()) {
      for (var fighter : milestone.fighters()) {
        arenaWaves.merge(fighter, milestone.wave(), Math::max);
        check(fighter, false);
      }
    }
  }

  private void checkPlaytime() {
    for (var player : context.plugin().getServer().getOnlinePlayers()) {
      if (!Humans.isHuman(player)) {
        continue;
      }
      int hours = playtimeHours(player);
      var previous = playtimes.put(player.getUniqueId(), hours);
      if (previous != null && previous != hours) {
        reconcile(player, false);
      }
    }
  }

  /** Rechecks {@code playerId}'s titles after their permissions changed. Main thread only. */
  public void recheck(UUID playerId) {
    check(playerId, false);
  }

  private void check(UUID playerId, boolean restoring) {
    var player = context.plugin().getServer().getPlayer(playerId);
    if (player != null) {
      reconcile(player, restoring);
    }
  }

  private void applyEquipped(UUID playerId, @Nullable String titleId) {
    if (titleId == null || titleId.isBlank()) {
      equippedIds.put(playerId, "");
    } else {
      var resolved = TitleCatalog.byId(titleId).orElseGet(TitleCatalog::defaultTitle);
      equippedIds.put(playerId, resolved.id());
    }
    refreshPrefix(playerId);
  }

  /**
   * Renders the cached prefix. A title the latest check no longer finds held shows as the default
   * title; the stored choice is kept, so it returns when the player holds it again.
   */
  private void refreshPrefix(UUID playerId) {
    var equipped = equippedIds.getOrDefault(playerId, TitleCatalog.DEFAULT_ID);
    if (equipped.isEmpty()) {
      shownIds.put(playerId, "");
      activePrefixes.put(playerId, "");
      return;
    }
    var definition = TitleCatalog.byId(equipped).orElseGet(TitleCatalog::defaultTitle);
    var snapshot = checked.get(playerId);
    if (snapshot != null && !TitleCatalog.stillHeld(definition, snapshot)) {
      definition = TitleCatalog.defaultTitle();
    }
    shownIds.put(playerId, definition.id());
    activePrefixes.put(playerId, text.prefix(definition, unlockOf(playerId, definition.id())));
  }

  private CompletableFuture<TitleProgressSnapshot.SkillSnapshot> skillSnapshot(UUID playerId) {
    return context
        .services()
        .find(SkillLevels.class)
        .map(levels ->
            levels
                .progress(playerId)
                .thenApply(progress ->
                    new TitleProgressSnapshot.SkillSnapshot(
                        progress.levels(), progress.powerLevel())))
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
      var waveFuture = records.bestWave(playerId, arenaId).thenApply(best -> best.orElse(0));
      combined = combined.thenCombine(waveFuture, Math::max);
    }
    return combined;
  }

  private Map<String, Integer> trackLevels(Player player, Set<TitleSource> pending) {
    var levelsOpt = context.services().find(TrackLevels.class);
    if (levelsOpt.isEmpty()) {
      return Map.of();
    }
    var levels = levelsOpt.orElseThrow();
    if (!levels.isLoaded(player.getUniqueId())) {
      pending.add(TitleSource.TRACK);
    }
    var map = new LinkedHashMap<String, Integer>();
    for (var track : Track.values()) {
      map.put(track.id(), levels.level(player, track));
    }
    return Map.copyOf(map);
  }

  private int completedQuests(UUID playerId, Set<TitleSource> pending) {
    var completions = context.services().find(QuestCompletions.class);
    if (completions.isEmpty()) {
      return 0;
    }
    var counted = completions.orElseThrow().counted(playerId);
    if (counted.isEmpty()) {
      pending.add(TitleSource.QUEST);
      return 0;
    }
    return counted.getAsInt();
  }

  private int playtimeHours(Player player) {
    int ticks = player.getStatistic(Statistic.PLAY_ONE_MINUTE);
    return Math.max(0, ticks / TICKS_PER_HOUR);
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

  private record Check(TitleProgressSnapshot snapshot, Map<String, TitleUnlock> recorded) {}
}
