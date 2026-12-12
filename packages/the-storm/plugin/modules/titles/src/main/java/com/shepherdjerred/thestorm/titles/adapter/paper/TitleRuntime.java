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
import com.shepherdjerred.thestorm.quests.app.QuestCompletions;
import com.shepherdjerred.thestorm.returning.app.LegacyPlayers;
import com.shepherdjerred.thestorm.skills.app.SkillLevelUp;
import com.shepherdjerred.thestorm.skills.app.SkillLevels;
import com.shepherdjerred.thestorm.skills.app.SkillSignals;
import com.shepherdjerred.thestorm.titles.app.TitleStore;
import com.shepherdjerred.thestorm.titles.domain.CustomTitleText;
import com.shepherdjerred.thestorm.titles.domain.TitleCatalog;
import com.shepherdjerred.thestorm.titles.domain.TitleDefinition;
import com.shepherdjerred.thestorm.titles.domain.TitleProgressSnapshot;
import com.shepherdjerred.thestorm.titles.domain.TitleSource;
import com.shepherdjerred.thestorm.titles.domain.TitleUnlock;
import com.shepherdjerred.thestorm.tracks.app.Track;
import com.shepherdjerred.thestorm.tracks.app.TrackLevels;
import com.shepherdjerred.thestorm.tracks.app.TrackSignals;
import java.time.Duration;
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
        start(player);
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

  /** Title ids {@code playerId} can equip with {@code snapshot}. */
  public Set<String> heldIds(UUID playerId, TitleProgressSnapshot snapshot) {
    return TitleCatalog.heldIds(snapshot, unlocks.getOrDefault(playerId, Map.of()).keySet());
  }

  @EventHandler
  void onJoin(PlayerJoinEvent event) {
    if (Humans.isHuman(event.getPlayer())) {
      start(event.getPlayer());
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

  private void start(Player player) {
    var id = player.getUniqueId();
    playtimes.put(id, playtimeHours(player));
    loadPlayer(id);
    reconcile(player, true);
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
                .thenComposeAsync(ignored -> runCheck(player, captured, restoring), main));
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
                    error(player, "Could not check the OG title right now; try again soon.");
                    return;
                  }
                  switch (access) {
                    case NOT_LEGACY ->
                        error(
                            player,
                            "The OG title is for players who played on The Storm before 2026.");
                    case UNAVAILABLE -> error(player, "The OG title is not available right now.");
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
                      error(player, "Could not save your title; try again.");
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
                          "Titles",
                          Component.text("Your OG title now reads ")
                              .append(styled(id, og))
                              .append(Component.text("."))));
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
                      error(player, "Could not reset your title; try again.");
                    }
                    return;
                  }
                  forgetCustom(id);
                  if (player.isOnline()) {
                    player.sendMessage(
                        HouseStyle.info(
                            "Titles",
                            Component.text(
                                Boolean.TRUE.equals(removed)
                                    ? "Your OG title reads OG again."
                                    : "Your OG title already reads OG.")));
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
                    error(staff, "Could not reset that title; nothing was changed.");
                    return;
                  }
                  if (outcome.isEmpty()) {
                    error(staff, name + " has not joined The Storm.");
                    return;
                  }
                  var reset = outcome.orElseThrow();
                  var target = reset.player();
                  if (!reset.removed()) {
                    staff.sendMessage(
                        HouseStyle.info(
                            "Titles",
                            Component.text(target.lastName() + " has no custom OG title.")));
                    return;
                  }
                  forgetCustom(target.uuid());
                  staff.sendMessage(
                      HouseStyle.success(
                          "Titles",
                          Component.text("Reset " + target.lastName() + "'s OG title to OG.")));
                  var online = context.plugin().getServer().getPlayer(target.uuid());
                  if (online != null) {
                    online.sendMessage(
                        HouseStyle.info(
                            "Titles", Component.text("Staff reset your OG title to OG.")));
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
    sender.sendMessage(HouseStyle.error("Titles", Component.text(message)));
  }

  private CompletableFuture<Void> runCheck(
      Player player, CompletableFuture<TitleProgressSnapshot> captured, boolean restoring) {
    if (!player.isOnline()) {
      return CompletableFuture.completedFuture(null);
    }
    var id = player.getUniqueId();
    return captured
        .thenCombine(store.unlocks(id), Check::new)
        .thenComposeAsync(
            found -> record(player, found, restoring), context.scheduler().mainThread())
        .exceptionally(failure -> {
          context.logger().warn("Could not check titles for {}", id, failure);
          return null;
        });
  }

  private CompletableFuture<Void> record(Player player, Check found, boolean restoring) {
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
    var unlock = new TitleUnlock(at, !plan.announce());
    var ids = new LinkedHashSet<String>();
    plan.titles().forEach(definition -> ids.add(definition.id()));
    return store
        .recordUnlocks(id, ids, at, unlock.backfilled())
        .thenRunAsync(
            () -> {
              if (!player.isOnline()) {
                return;
              }
              var merged = new HashMap<>(unlocks.getOrDefault(id, Map.of()));
              ids.forEach(titleId -> merged.putIfAbsent(titleId, unlock));
              unlocks.put(id, Map.copyOf(merged));
              refreshPrefix(id);
              if (plan.announce()) {
                notices.announce(player, plan.titles());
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
                .append(styled(id, definition))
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
