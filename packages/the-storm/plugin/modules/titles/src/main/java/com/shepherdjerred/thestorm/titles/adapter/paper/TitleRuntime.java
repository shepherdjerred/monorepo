package com.shepherdjerred.thestorm.titles.adapter.paper;

import com.shepherdjerred.thestorm.arena.app.ArenaCatalog;
import com.shepherdjerred.thestorm.arena.app.ArenaEvents;
import com.shepherdjerred.thestorm.arena.app.ArenaNotification;
import com.shepherdjerred.thestorm.arena.app.ArenaRecords;
import com.shepherdjerred.thestorm.chat.app.PrefixRegistry;
import com.shepherdjerred.thestorm.core.expansion.ManagedGameplay;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.players.Humans;
import com.shepherdjerred.thestorm.core.players.KnownPlayer;
import com.shepherdjerred.thestorm.core.players.PlayerDirectory;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.quests.app.QuestAchievements;
import com.shepherdjerred.thestorm.quests.app.QuestCompletions;
import com.shepherdjerred.thestorm.returning.app.LegacyPlayers;
import com.shepherdjerred.thestorm.shops.app.ShopSignals;
import com.shepherdjerred.thestorm.shops.app.ShopStatsRead;
import com.shepherdjerred.thestorm.skills.app.SkillLevelUp;
import com.shepherdjerred.thestorm.skills.app.SkillLevels;
import com.shepherdjerred.thestorm.skills.app.SkillSignals;
import com.shepherdjerred.thestorm.snd.app.SndCareers;
import com.shepherdjerred.thestorm.snd.app.store.StatsStore;
import com.shepherdjerred.thestorm.titles.app.TitleStore;
import com.shepherdjerred.thestorm.titles.domain.CustomTitleText;
import com.shepherdjerred.thestorm.titles.domain.TitleCatalog;
import com.shepherdjerred.thestorm.titles.domain.TitleDefinition;
import com.shepherdjerred.thestorm.titles.domain.TitleProgressSnapshot;
import com.shepherdjerred.thestorm.titles.domain.TitleSource;
import com.shepherdjerred.thestorm.titles.domain.TitleUnlock;
import com.shepherdjerred.thestorm.titles.domain.TitlesCopy;
import com.shepherdjerred.thestorm.tracks.app.Track;
import com.shepherdjerred.thestorm.tracks.app.TrackLevels;
import com.shepherdjerred.thestorm.tracks.app.TrackSignals;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.EnumSet;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.BiPredicate;
import java.util.function.ToIntFunction;
import net.kyori.adventure.text.Component;
import org.bukkit.Statistic;
import org.bukkit.command.CommandSender;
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
 *
 * <p>The OG title belongs to legacy players while the {@link ManagedGameplay#LEGACY_TITLES} flag is
 * on for them. If the flag cannot be read, the legacy source counts as still loading: an OG title
 * already recorded stays shown and equippable, and nothing new is unlocked until the flag answers.
 * Holders may reword it with {@code /title og <text>}; the wording is always rendered as plain
 * text.
 */
public final class TitleRuntime implements Listener {

  private static final int TICKS_PER_HOUR = 20 * 3600;
  private static final Duration PLAYTIME_CHECK = Duration.ofMinutes(1);

  private final ModuleContext context;
  private final TitleStore store;
  private final TitleText text;
  private final UnlockNotices notices;
  private final ToIntFunction<Player> advancementCounter;
  private final BiPredicate<Player, String> advancementDone;
  private final ConcurrentHashMap<UUID, String> activePrefixes = new ConcurrentHashMap<>();
  private final ConcurrentHashMap<UUID, String> equippedIds = new ConcurrentHashMap<>();
  private final ConcurrentHashMap<UUID, String> shownIds = new ConcurrentHashMap<>();
  private final ConcurrentHashMap<UUID, Long> revisions = new ConcurrentHashMap<>();
  private final ConcurrentHashMap<UUID, CustomTitleText> customTexts = new ConcurrentHashMap<>();
  private final ConcurrentHashMap<UUID, Long> customRevisions = new ConcurrentHashMap<>();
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
    this(
        context,
        store,
        zone,
        new AdvancementReads(
            advancementCounter,
            (player, path) -> {
              var advancement =
                  context
                      .plugin()
                      .getServer()
                      .getAdvancement(new org.bukkit.NamespacedKey("thestorm", path));
              return advancement != null && player.getAdvancementProgress(advancement).isDone();
            }));
  }

  record AdvancementReads(ToIntFunction<Player> count, BiPredicate<Player, String> done) {}

  TitleRuntime(
      ModuleContext context, TitleStore store, ZoneId zone, AdvancementReads advancementReads) {
    this.context = context;
    this.store = store;
    this.text = new TitleText(zone);
    this.notices = new UnlockNotices(text);
    this.advancementCounter = advancementReads.count();
    this.advancementDone = advancementReads.done();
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
        .find(QuestAchievements.class)
        .ifPresent(quests -> {
          var subscription = quests.subscribeAchievements(this::onQuestAchievements);
          closers.add(subscription::close);
        });
    services
        .find(SndCareers.class)
        .ifPresent(careers ->
            careers.subscribe(settled -> {
              for (var line : settled.players()) {
                checkGameTitles(line.player(), false);
              }
            }));
    services
        .find(ShopSignals.class)
        .ifPresent(signals -> signals.subscribe(player -> checkShopTitles(player, false)));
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

  /** {@code definition}'s name as {@code playerId} shows it, with their OG wording if any. */
  Component styled(UUID playerId, TitleDefinition definition) {
    return text.styled(definition, custom(playerId, definition));
  }

  private Optional<CustomTitleText> custom(UUID playerId, TitleDefinition definition) {
    return TitleCatalog.OG_ID.equals(definition.id())
        ? Optional.ofNullable(customTexts.get(playerId))
        : Optional.empty();
  }

  /** When {@code playerId} first held {@code titleId}, once recorded. */
  public Optional<TitleUnlock> unlockOf(UUID playerId, String titleId) {
    return Optional.ofNullable(unlocks.getOrDefault(playerId, Map.of()).get(titleId));
  }

  Set<String> recordedIds(UUID playerId) {
    return unlocks.getOrDefault(playerId, Map.of()).keySet();
  }

  Optional<TitleDefinition> definition(UUID playerId, String id) {
    var unlock = unlocks.getOrDefault(playerId, Map.of()).get(id);
    return TitleCatalog.byId(id, unlock == null ? null : unlock.displayName());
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
      if (event.getAdvancement().getKey().getNamespace().equals("thestorm")) {
        awardAdvancementTitle(
            event.getPlayer(), event.getAdvancement().getKey().getKey(), event.message() == null);
      }
    }
  }

  private void start(Player player, Optional<Instant> firstJoin) {
    var id = player.getUniqueId();
    playtimes.put(id, playtimeHours(player));
    importLegacyGrants(player);
    loadPlayer(id);
    reconcile(player, true, firstJoin);
    context
        .services()
        .find(QuestAchievements.class)
        .flatMap(quests -> quests.achievementProgress(id))
        .ifPresent(this::onQuestAchievements);
    checkGameTitles(id, true);
    checkShopTitles(id, true);
    for (var path : advancementTitles().keySet()) {
      if (advancementDone.test(player, path)) {
        awardAdvancementTitle(player, path, true);
      }
    }
  }

  /** Quietly preserves titles previously granted through LuckPerms. */
  private void importLegacyGrants(Player player) {
    for (var definition : TitleCatalog.all()) {
      var permission = "thestorm.titles." + definition.id();
      if (definition.meta().source() == TitleSource.GRANTED
          && player.isPermissionSet(permission)
          && player.hasPermission(permission)) {
        var _ =
            grant(player.getUniqueId(), definition.id(), context.time().instant(), true)
                .exceptionally(failure -> {
                  context
                      .logger()
                      .error("Could not import legacy title {}", definition.id(), failure);
                  return null;
                });
      }
    }
  }

  public void loadPlayer(UUID playerId) {
    if (!activePrefixes.containsKey(playerId)) {
      refreshPrefix(playerId);
    }
    long expectedRevision = revisions.computeIfAbsent(playerId, ignored -> 0L);
    long expectedCustom = customRevisions.computeIfAbsent(playerId, ignored -> 0L);
    var _ =
        store
            .equipped(playerId)
            .thenCombine(store.customText(playerId), Loaded::new)
            .whenCompleteAsync(
                (loaded, failure) -> {
                  if (failure != null) {
                    context.logger().warn("Failed to load title for {}", playerId, failure);
                    return;
                  }
                  if (Long.valueOf(expectedCustom).equals(customRevisions.get(playerId))) {
                    loaded.custom().ifPresent(custom -> customTexts.put(playerId, custom));
                  }
                  if (Long.valueOf(expectedRevision).equals(revisions.get(playerId))) {
                    applyEquipped(playerId, loaded.equipped().orElse(null));
                  } else {
                    refreshPrefix(playerId);
                  }
                },
                context.scheduler().mainThread());
  }

  private record Loaded(Optional<String> equipped, Optional<CustomTitleText> custom) {}

  public void evict(UUID playerId) {
    activePrefixes.remove(playerId);
    equippedIds.remove(playerId);
    shownIds.remove(playerId);
    revisions.remove(playerId);
    customTexts.remove(playerId);
    customRevisions.remove(playerId);
    unlocks.remove(playerId);
    checked.remove(playerId);
    var running = checks.get(playerId);
    if (running != null) {
      var _ = running.whenComplete((ignored, failure) -> checks.remove(playerId, running));
    }
    playtimes.remove(playerId);
    arenaWaves.remove(playerId);
  }

  public CompletableFuture<Void> resetPlayer(UUID playerId) {
    evict(playerId);
    return store.reset(playerId);
  }

  /** Persists a permanent title before refreshing any online player's title state. */
  public CompletableFuture<Void> grant(UUID playerId, String titleId, Instant earnedAt) {
    return grant(new GrantRequest(playerId, titleId, earnedAt, false, null, false));
  }

  private CompletableFuture<Void> grant(
      UUID playerId, String titleId, Instant earnedAt, boolean restoring) {
    return grant(new GrantRequest(playerId, titleId, earnedAt, restoring, null, false));
  }

  public CompletableFuture<Void> grantSeasonal(
      UUID playerId, String titleId, String displayName, Instant earnedAt) {
    return grant(new GrantRequest(playerId, titleId, earnedAt, false, displayName, true));
  }

  private record GrantRequest(
      UUID player,
      String title,
      Instant at,
      boolean restoring,
      @Nullable String displayName,
      boolean seasonal) {}

  private CompletableFuture<Void> grant(GrantRequest request) {
    return grantResult(request).thenAccept(ignored -> {});
  }

  /** Serializes configured grants with the player's other unlock checks. */
  public CompletableFuture<Boolean> grantConfigured(UUID player, String titleId, String note) {
    if (note.isBlank()) {
      throw new IllegalArgumentException("a title grant needs a note");
    }
    return grantResult(
        new GrantRequest(player, titleId, context.time().instant(), false, null, false));
  }

  private CompletableFuture<Boolean> grantResult(GrantRequest request) {
    var definition = TitleCatalog.byId(request.title(), request.displayName()).orElseThrow();
    if (definition.meta().source() != TitleSource.GRANTED) {
      throw new IllegalArgumentException("Title is not grantable: " + request.title());
    }
    var main = context.scheduler().mainThread();
    var result = new CompletableFuture<Boolean>();
    checks.compute(
        request.player(),
        (key, running) ->
            (running == null
                    ? CompletableFuture.<Void>completedFuture(null)
                    : running.handle((value, failure) -> null))
                .thenComposeAsync(ignored -> recordGrant(request, definition), main)
                .handle((added, failure) -> {
                  if (failure == null) {
                    result.complete(added);
                  } else {
                    result.completeExceptionally(failure);
                  }
                  return (Void) null;
                }));
    return result;
  }

  private CompletableFuture<Boolean> recordGrant(GrantRequest request, TitleDefinition definition) {
    return store
        .unlocks(request.player())
        .thenCompose(recorded -> {
          if (recorded.containsKey(definition.id()) && !request.seasonal()) {
            return CompletableFuture.completedFuture(false);
          }
          var unlock =
              recorded.getOrDefault(
                  definition.id(),
                  new TitleUnlock(request.at(), request.restoring(), request.displayName()));
          var save =
              request.seasonal()
                  ? store.recordSeasonalUnlock(
                      request.player(),
                      definition.id(),
                      java.util.Objects.requireNonNull(request.displayName()),
                      request.at())
                  : store.recordUnlocks(request.player(), Map.of(definition.id(), unlock));
          return save.thenApplyAsync(
              ignored -> {
                showGrant(request, definition, unlock);
                return !recorded.containsKey(definition.id());
              },
              context.scheduler().mainThread());
        });
  }

  private void showGrant(GrantRequest request, TitleDefinition definition, TitleUnlock unlock) {
    var player = context.plugin().getServer().getPlayer(request.player());
    if (player == null) {
      if (request.seasonal())
        throw new IllegalStateException("Seasonal title recipient is offline");
      return;
    }
    var merged = new HashMap<>(unlocks.getOrDefault(request.player(), Map.of()));
    merged.putIfAbsent(definition.id(), unlock);
    unlocks.put(request.player(), Map.copyOf(merged));
    refreshPrefix(request.player());
    if (!request.restoring()) notices.announce(player, List.of(definition));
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
            (running == null
                    ? CompletableFuture.<Void>completedFuture(null)
                    : running.handle((ignored, failure) -> null))
                .thenComposeAsync(
                    ignored -> runCheck(player, captured, restoring, firstJoin), main));
  }

  /** Attempts to equip {@code titleId} for {@code player} after verifying unlock eligibility. */
  public void equip(Player player, String titleId) {
    var found = definition(player.getUniqueId(), titleId);
    if (found.isEmpty()) {
      player.sendMessage(
          HouseStyle.error(
              TitlesCopy.label(), Component.text(TitlesCopy.runtimeUnknownTitle(titleId))));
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
    player.sendMessage(
        HouseStyle.info(TitlesCopy.label(), Component.text(TitlesCopy.runtimeCleared())));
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
    var permissions = new LinkedHashSet<String>();
    for (var node : TitleCatalog.permissionNodes()) {
      if (player.hasPermission(node)) {
        permissions.add(node);
      }
    }
    return skillSnapshot(id)
        .thenCombine(bestArenaWave(id), Progress::new)
        .thenCombine(
            legacyStanding(id),
            (progress, legacy) -> {
              var loading = new HashSet<>(pending);
              if (legacy.isEmpty()) {
                loading.add(TitleSource.LEGACY);
              }
              return new TitleProgressSnapshot(
                  progress.skills(),
                  tracks,
                  new TitleProgressSnapshot.ActivitySnapshot(
                      playtime, quests, Math.max(progress.bestWave(), seenWave), advancements),
                  permissions,
                  legacy.orElse(false),
                  loading);
            });
  }

  private record Progress(TitleProgressSnapshot.SkillSnapshot skills, int bestWave) {}

  /**
   * Whether {@code playerId} holds the legacy titles: a legacy player with the flag on for them.
   * Empty while the flag cannot be read, so the legacy source counts as still loading.
   */
  private CompletableFuture<Optional<Boolean>> legacyStanding(UUID playerId) {
    var legacy = context.services().find(LegacyPlayers.class);
    if (legacy.isEmpty() || !legacy.orElseThrow().isLegacy(playerId)) {
      return CompletableFuture.completedFuture(Optional.of(false));
    }
    return legacyTitlesEnabled(playerId)
        .handle((enabled, failure) -> {
          if (failure != null) {
            context
                .logger()
                .warn("Could not read the legacy titles flag for {}", playerId, failure);
            return Optional.empty();
          }
          return Optional.of(enabled);
        });
  }

  private CompletableFuture<Boolean> legacyTitlesEnabled(UUID playerId) {
    var gameplay = context.services().require(ManagedGameplay.class);
    var cached = gameplay.cachedEnabled(ManagedGameplay.LEGACY_TITLES, playerId);
    if (cached.isPresent()) {
      return CompletableFuture.completedFuture(cached.orElseThrow());
    }
    return gameplay.enabled(ManagedGameplay.LEGACY_TITLES, playerId);
  }

  /** Who may reword the OG title. */
  private enum OgAccess {
    ALLOWED,
    NOT_LEGACY,
    UNAVAILABLE
  }

  private CompletableFuture<OgAccess> ogAccess(UUID playerId) {
    var legacy = context.services().find(LegacyPlayers.class);
    if (legacy.isEmpty()) {
      return CompletableFuture.completedFuture(OgAccess.UNAVAILABLE);
    }
    if (!legacy.orElseThrow().isLegacy(playerId)) {
      return CompletableFuture.completedFuture(OgAccess.NOT_LEGACY);
    }
    return legacyTitlesEnabled(playerId)
        .thenApply(enabled -> enabled ? OgAccess.ALLOWED : OgAccess.UNAVAILABLE);
  }

  /**
   * {@code /title og <text>}: saves {@code input} as the player's OG wording and equips the OG
   * title, once they are shown to hold it and the text is valid.
   */
  public void customize(Player player, String input) {
    var id = player.getUniqueId();
    var _ =
        ogAccess(id)
            .whenCompleteAsync(
                (access, failure) -> {
                  if (!player.isOnline()) {
                    return;
                  }
                  if (failure != null) {
                    context.logger().warn("Could not check the OG title for {}", id, failure);
                    error(player, TitlesCopy.runtimeOgCheckFailed());
                    return;
                  }
                  switch (access) {
                    case NOT_LEGACY -> error(player, TitlesCopy.runtimeOgLegacyOnly());
                    case UNAVAILABLE -> error(player, TitlesCopy.runtimeOgUnavailable());
                    case ALLOWED -> {
                      switch (CustomTitleText.parse(input)) {
                        case Result.Err<CustomTitleText, String>(var problem) ->
                            error(player, problem);
                        case Result.Ok<CustomTitleText, String>(var custom) ->
                            saveCustom(player, custom);
                      }
                    }
                  }
                },
                context.scheduler().mainThread());
  }

  private void saveCustom(Player player, CustomTitleText custom) {
    var id = player.getUniqueId();
    var _ =
        store
            .setCustomText(id, custom, context.time().instant())
            .thenCompose(ignored -> store.setEquipped(id, TitleCatalog.OG_ID))
            .whenCompleteAsync(
                (ignored, failure) -> {
                  if (failure != null) {
                    context.logger().warn("Failed to save the OG title for {}", id, failure);
                    if (player.isOnline()) {
                      error(player, TitlesCopy.runtimeOgSaveFailed());
                    }
                    return;
                  }
                  if (!player.isOnline()) {
                    return;
                  }
                  customRevisions.merge(id, 1L, Long::sum);
                  revisions.merge(id, 1L, Long::sum);
                  customTexts.put(id, custom);
                  applyEquipped(id, TitleCatalog.OG_ID);
                  var og = TitleCatalog.byId(TitleCatalog.OG_ID).orElseThrow();
                  player.sendMessage(
                      HouseStyle.success(
                          TitlesCopy.label(),
                          Component.text(TitlesCopy.runtimeOgUpdatedPrefix())
                              .append(styled(id, og))
                              .append(Component.text(TitlesCopy.runtimePeriod()))));
                  reconcile(player, false);
                },
                context.scheduler().mainThread());
  }

  /** {@code /title og reset}: the player's OG title reads "OG" again. */
  public void resetCustom(Player player) {
    var id = player.getUniqueId();
    var _ =
        store
            .clearCustomText(id)
            .whenCompleteAsync(
                (removed, failure) -> {
                  if (failure != null) {
                    context.logger().warn("Failed to reset the OG title for {}", id, failure);
                    if (player.isOnline()) {
                      error(player, TitlesCopy.runtimeOgResetFailed());
                    }
                    return;
                  }
                  forgetCustom(id);
                  if (player.isOnline()) {
                    player.sendMessage(
                        HouseStyle.info(
                            TitlesCopy.label(),
                            Component.text(
                                Boolean.TRUE.equals(removed)
                                    ? TitlesCopy.runtimeOgReset()
                                    : TitlesCopy.runtimeOgAlreadyReset())));
                  }
                },
                context.scheduler().mainThread());
  }

  /** Staff {@code /title og reset <player>}: clears another player's OG wording. */
  public void resetCustomFor(CommandSender staff, String name) {
    var _ =
        context
            .services()
            .require(PlayerDirectory.class)
            .byName(name)
            .thenCompose(found ->
                found.isEmpty()
                    ? CompletableFuture.completedFuture(Optional.<StaffReset>empty())
                    : store
                        .clearCustomText(found.orElseThrow().uuid())
                        .thenApply(
                            removed -> Optional.of(new StaffReset(found.orElseThrow(), removed))))
            .whenCompleteAsync(
                (outcome, failure) -> {
                  if (failure != null) {
                    context.logger().warn("Failed to reset the OG title of {}", name, failure);
                    error(staff, TitlesCopy.runtimeStaffResetFailed());
                    return;
                  }
                  if (outcome.isEmpty()) {
                    error(staff, TitlesCopy.runtimePlayerNotJoined(name));
                    return;
                  }
                  var reset = outcome.orElseThrow();
                  var target = reset.player();
                  if (!reset.removed()) {
                    staff.sendMessage(
                        HouseStyle.info(
                            TitlesCopy.label(),
                            Component.text(TitlesCopy.runtimePlayerNoCustomOg(target.lastName()))));
                    return;
                  }
                  forgetCustom(target.uuid());
                  staff.sendMessage(
                      HouseStyle.success(
                          TitlesCopy.label(),
                          Component.text(TitlesCopy.runtimeStaffResetSuccess(target.lastName()))));
                  var online = context.plugin().getServer().getPlayer(target.uuid());
                  if (online != null) {
                    online.sendMessage(
                        HouseStyle.info(
                            TitlesCopy.label(),
                            Component.text(TitlesCopy.runtimeStaffResetNotification())));
                  }
                },
                context.scheduler().mainThread());
  }

  private record StaffReset(KnownPlayer player, boolean removed) {}

  private void forgetCustom(UUID playerId) {
    customRevisions.merge(playerId, 1L, Long::sum);
    if (customTexts.remove(playerId) != null) {
      refreshPrefix(playerId);
    }
  }

  private static void error(CommandSender sender, String message) {
    sender.sendMessage(HouseStyle.error(TitlesCopy.label(), Component.text(message)));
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
          HouseStyle.error(TitlesCopy.label(), Component.text(TitlesCopy.runtimeVerifyFailed())));
      return;
    }
    var id = player.getUniqueId();
    if (!TitleCatalog.holds(definition, snap, unlocks.getOrDefault(id, Map.of()).keySet())) {
      player.sendMessage(
          HouseStyle.error(
              TitlesCopy.label(),
              Component.text(
                  TitlesCopy.runtimeLocked(
                      definition.displayName(), definition.meta().requirementHint()))));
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
            TitlesCopy.label(),
            Component.text(TitlesCopy.runtimeEquippedPrefix())
                .append(styled(id, definition))
                .append(Component.text(TitlesCopy.runtimePeriod()))));
  }

  private void onSkill(SkillLevelUp levelUp) {
    check(levelUp.player(), false);
  }

  private void onQuests(QuestCompletions.Standing standing) {
    check(standing.player(), standing.origin() == QuestCompletions.Standing.Origin.LOADED);
  }

  private void onQuestAchievements(QuestAchievements.Progress progress) {
    var titles =
        Map.of(
            "the-shared-harvest",
            "harvest_keeper",
            "the-open-inspection",
            "sewer_inspector",
            "the-open-archive",
            "archive_keeper",
            "the-line-handover",
            "mine_foreman",
            "the-memorial-promise",
            "hearthkeeper",
            "the-fair-exchange",
            "road_warden",
            "a-river-welcome",
            "harbourmaster",
            "the-watch-handover",
            "wilds_warden");
    titles.forEach((quest, title) -> {
      if (progress.completions().getOrDefault(quest, 0) > 0) {
        grantAndLog(progress.player(), title, progress.loaded());
      }
    });
    if (titles.keySet().stream().allMatch(id -> progress.completions().getOrDefault(id, 0) > 0)) {
      grantAndLog(progress.player(), "storykeeper", progress.loaded());
    }
    if (progress.discoveries().size() >= 20) {
      grantAndLog(progress.player(), "archivist", progress.loaded());
    }
  }

  private void grantAndLog(UUID player, String title, boolean restoring) {
    var _ =
        grant(player, title, context.time().instant(), restoring)
            .exceptionally(failure -> {
              context.logger().error("Could not grant title {} to {}", title, player, failure);
              return null;
            });
  }

  private static Map<String, String> advancementTitles() {
    return Map.ofEntries(
        Map.entry("c_skills/breadth/50_10", "polymath"),
        Map.entry("d_spells/variety/20", "arcanist"),
        Map.entry("d_spells/foci/20", "spellbinder"),
        Map.entry("a_survival/stormforged", "shardforged"),
        Map.entry("e_arena/clear", "colosseum_champion"),
        Map.entry("e_arena/classes", "versatile"),
        Map.entry("a_survival/monsters/kills_10", "monster_hunter"),
        Map.entry("a_survival/monsters/kills_100", "stormbane"),
        Map.entry("a_survival/worlds/all", "explorer"),
        Map.entry("a_survival/gate_trips/50", "wayfarer"),
        Map.entry("a_survival/shop/barter", "barterer"),
        Map.entry("a_survival/shop/merchant/50", "merchant"),
        Map.entry("a_survival/shop/materials/20", "provisioner"),
        Map.entry("a_survival/mechanics/decorator", "decorator"),
        Map.entry("a_survival/mechanics/moving", "engineer"),
        Map.entry("a_survival/mechanics/organizer", "organizer"),
        Map.entry("a_survival/community/camp", "campfounder"),
        Map.entry("a_survival/community/charter", "founder"),
        Map.entry("a_survival/community/steward", "steward"));
  }

  private void checkShopTitles(UUID player, boolean restoring) {
    context
        .services()
        .find(ShopStatsRead.class)
        .ifPresent(stats -> {
          var _ =
              stats
                  .progress(player)
                  .thenAccept(progress -> {
                    if (progress.merchants() >= 10)
                      grantAndLog(player, "market_regular", restoring);
                  })
                  .exceptionally(failure -> {
                    context.logger().error("Could not load shop titles for {}", player, failure);
                    return null;
                  });
        });
  }

  private void awardAdvancementTitle(Player player, String path, boolean restoring) {
    var title = advancementTitles().get(path);
    if (title != null) {
      grantAndLog(player.getUniqueId(), title, restoring);
    }
  }

  private void checkGameTitles(UUID player, boolean restoring) {
    context
        .services()
        .find(StatsStore.class)
        .ifPresent(stats -> {
          var _ =
              stats
                  .totals(player)
                  .thenCombine(
                      stats.objectives(player),
                      (totals, objectives) -> {
                        int matches = totals.map(StatsStore.Totals::matches).orElse(0);
                        grantGameTitles(player, restoring, matches, objectives);
                        return null;
                      })
                  .exceptionally(failure -> {
                    context.logger().error("Could not load game titles for {}", player, failure);
                    return null;
                  });
        });
  }

  private void grantGameTitles(
      UUID player, boolean restoring, int matches, StatsStore.Objectives objectives) {
    if (matches >= 10) grantAndLog(player, "search_regular", restoring);
    if (matches >= 50) grantAndLog(player, "search_veteran", restoring);
    if (matches >= 100) grantAndLog(player, "search_legend", restoring);
    if (objectives.defuses() >= 10) grantAndLog(player, "defuser", restoring);
    if (objectives.explosions() >= 10) grantAndLog(player, "demolitionist", restoring);
    if (objectives.maps() >= 5) grantAndLog(player, "cartographer", restoring);
    if (objectives.winningKits() >= 3) grantAndLog(player, "tactician", restoring);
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
      var resolved = definition(playerId, titleId).orElseGet(TitleCatalog::defaultTitle);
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
    var definition = definition(playerId, equipped).orElseGet(TitleCatalog::defaultTitle);
    var snapshot = checked.get(playerId);
    if (snapshot != null
        && (definition.meta().source() == TitleSource.GRANTED
            ? !TitleCatalog.holds(
                definition, snapshot, unlocks.getOrDefault(playerId, Map.of()).keySet())
            : !TitleCatalog.stillHeld(definition, snapshot))) {
      definition = TitleCatalog.defaultTitle();
    }
    shownIds.put(playerId, definition.id());
    activePrefixes.put(
        playerId,
        text.prefix(definition, custom(playerId, definition), unlockOf(playerId, definition.id())));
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
