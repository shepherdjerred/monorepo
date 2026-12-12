package com.shepherdjerred.thestorm.npcs.adapter.paper;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.core.season.ActiveSeasons;
import com.shepherdjerred.thestorm.npcs.app.MarkerService;
import com.shepherdjerred.thestorm.npcs.app.NpcCatalog;
import com.shepherdjerred.thestorm.npcs.domain.ambient.AmbientDirector;
import com.shepherdjerred.thestorm.npcs.domain.brain.Intent;
import com.shepherdjerred.thestorm.npcs.domain.brain.NpcBrain;
import com.shepherdjerred.thestorm.npcs.domain.config.NpcsConfig;
import com.shepherdjerred.thestorm.npcs.domain.content.Content;
import com.shepherdjerred.thestorm.npcs.domain.geo.Spot;
import com.shepherdjerred.thestorm.npcs.domain.geo.Vec3;
import com.shepherdjerred.thestorm.npcs.domain.movement.Move;
import com.shepherdjerred.thestorm.npcs.domain.movement.Observation;
import com.shepherdjerred.thestorm.npcs.domain.movement.Observation.Travel;
import com.shepherdjerred.thestorm.npcs.domain.movement.PathFollower;
import com.shepherdjerred.thestorm.npcs.domain.movement.Walker;
import com.shepherdjerred.thestorm.npcs.domain.npc.Mount;
import com.shepherdjerred.thestorm.npcs.domain.npc.MountWatch;
import com.shepherdjerred.thestorm.npcs.domain.npc.NpcDefinition;
import com.shepherdjerred.thestorm.npcs.domain.reconcile.Reconciler;
import com.shepherdjerred.thestorm.npcs.domain.reconcile.Reconciler.Assigned;
import com.shepherdjerred.thestorm.npcs.domain.reconcile.Reconciler.Spawned;
import com.shepherdjerred.thestorm.npcs.domain.schedule.TimeOfDay;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.function.Consumer;
import java.util.function.Function;
import net.kyori.adventure.text.logger.slf4j.ComponentLogger;
import org.bukkit.GameMode;
import org.bukkit.Location;
import org.bukkit.Server;
import org.bukkit.entity.Entity;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;
import org.jspecify.annotations.Nullable;

/**
 * The live NPCs: one Citizens body per definition, kept in step with content and walked through the
 * day. Ordinary routines animate near players; threats and the walk back to duty also continue
 * without an observer. A seasonal NPC ({@code activeWhen: season:<event>}) is in the world only
 * while its event runs: each think interval the world checks whether any seasonal NPC's event
 * started or ended and reconciles, spawning or removing its body and markers. Main thread.
 */
final class NpcWorld {

  /** One NPC's entity and movement. */
  private static final class Live {

    NpcDefinition npc;
    LivingEntity entity;
    @Nullable Walker walker;
    @Nullable Spot workStation;
    boolean returningToDuty;
    long lastAttackTick = Long.MIN_VALUE;

    Live(NpcDefinition npc, LivingEntity entity) {
      this.npc = npc;
      this.entity = entity;
    }
  }

  /** What a reconcile did, for logs and {@code /stormnpc reload}. */
  record Report(int spawned, int updated, int kept, int removed, int pending) {

    @Override
    public String toString() {
      return spawned
          + " spawned, "
          + updated
          + " updated, "
          + kept
          + " unchanged, "
          + removed
          + " removed"
          + (pending == 0 ? "" : ", " + pending + " awaiting safe placement");
    }
  }

  /**
   * The Paper pieces the world drives.
   *
   * @param tickets the chunk tickets keeping NPC areas loaded
   * @param seasons which seasonal events are running, for seasonal NPCs
   */
  record Parts(
      Server server,
      NpcBodies bodies,
      HeldChunks tickets,
      ComponentLogger logger,
      ActiveSeasons seasons) {}

  private final Parts parts;
  private final NpcCatalog catalog;
  private final NpcsConfig config;
  private final PathFollower follower;
  private final NpcSeasonalPresence seasonal;
  private final PathFollower watchFollower;
  private final Map<String, Live> live = new HashMap<>();
  private final Map<String, String> pendingPlacement = new HashMap<>();
  private @Nullable MarkerEntities displays;
  private @Nullable MarkerService markers;
  private Function<String, List<UUID>> listeners = npc -> List.of();
  private Consumer<String> closeConversations = npc -> {};
  private @Nullable NpcCombat combat;
  private @Nullable NpcAmbience ambience;
  private @Nullable NpcProfessions professions;
  private final MountWatch mounts = new MountWatch();
  private long tick;
  private boolean reconciled;
  private boolean checkingReload;

  NpcWorld(Parts parts, NpcCatalog catalog, NpcsConfig config, PathFollower follower) {
    this.parts = parts;
    this.catalog = catalog;
    this.config = config;
    this.follower = follower;
    this.seasonal = new NpcSeasonalPresence(parts.seasons());
    this.watchFollower = follower.forWatch();
  }

  /** Connects the quest markers, whose displays need NPC locations from this world. */
  void attach(MarkerEntities markerDisplays, MarkerService markerService) {
    displays = markerDisplays;
    markers = markerService;
  }

  /** Connects conversations: an NPC someone is talking to stands still and faces them. */
  void attachListeners(Function<String, List<UUID>> talking) {
    listeners = talking;
  }

  void attachCombat(NpcCombat reactions, Consumer<String> close) {
    combat = reactions;
    closeConversations = close;
  }

  void attachAmbience(NpcAmbience npcAmbience) {
    ambience = npcAmbience;
  }

  void attachProfessions(NpcProfessions work) {
    professions = work;
  }

  void forgetPlayer(UUID playerId) {
    if (ambience != null) {
      ambience.forgetPlayer(playerId);
    }
  }

  NpcCombat combat() {
    return Objects.requireNonNull(combat, "combat must be attached before NPC startup");
  }

  boolean ready() {
    return combat().ready();
  }

  List<NpcDefinition> definitions() {
    return catalog.content().sortedNpcs();
  }

  /**
   * The seasonal events {@code content} names that the registered calendar does not define. When
   * there are none (or no calendar is registered yet), records the events for the calendar's
   * checks, so reloaded content is checked like content loaded at enable.
   */
  Set<String> unknownSeasons(Content content) {
    return seasonal.unknownSeasons(content);
  }

  /** Whether {@code npc} belongs in the world now: not dead until dawn, and in season. */
  private boolean present(NpcDefinition npc) {
    return !combat().awaitingDawn(npc.id()) && seasonal.inSeason(npc);
  }

  boolean isNavigator(Entity entity) {
    return false;
  }

  void interrupt(String npc) {
    var entry = live.get(npc);
    if (entry != null) {
      entry.walker = null;
      if (entry.entity.isValid()) parts.bodies().stop(entry.entity);
    }
    closeConversations.accept(npc);
  }

  boolean available(String npc) {
    var entry = live.get(npc);
    return ready()
        && entry != null
        && entry.entity.isValid()
        && !entry.entity.isDead()
        && !combat().reacting(npc);
  }

  void reconcileWhenReady() {
    if (ready() && parts.bodies().ready()) {
      parts.logger().info("NPCs: {}", reconcile());
    }
  }

  /** Where {@code npc}'s entity stands, if it is loaded. */
  Optional<Location> location(String npc) {
    var entry = live.get(npc);
    return entry != null && entry.entity.isValid()
        ? Optional.of(entry.entity.getLocation())
        : Optional.empty();
  }

  /** Where {@code npc}'s feet (or companion mount) stand, if loaded. */
  Optional<Location> feet(String npc) {
    var entry = live.get(npc);
    return entry != null && entry.entity.isValid()
        ? Optional.of(parts.bodies().feet(entry.entity))
        : Optional.empty();
  }

  /** Turns a live NPC to face {@code target}. */
  void face(String npc, Location target) {
    var entry = live.get(npc);
    if (entry != null && entry.entity.isValid()) {
      parts.bodies().face(entry.entity, target);
    }
  }

  /** Whether a player is still close enough to use an open dialogue. */
  boolean near(Player player, String npc) {
    if (!available(npc)) return false;
    var place = location(npc);
    if (place.isEmpty() || !player.getWorld().equals(place.get().getWorld())) {
      return false;
    }
    return feetOf(player).distanceSquared(place.get())
        <= config.dialog().holdRadius() * config.dialog().holdRadius();
  }

  /** Where {@code npc} lives. */
  Location homeLocation(NpcDefinition npc) {
    return location(npc.home());
  }

  private Location location(Spot spot) {
    var world = parts.server().getWorld(Mannequins.requireKey(spot.world()));
    if (world == null) throw new IllegalStateException("NPC world is not loaded: " + spot.world());
    return Mannequins.location(world, spot.position(), spot.rotation());
  }

  Optional<String> pendingPlacement(String id) {
    return Optional.ofNullable(pendingPlacement.get(id));
  }

  /** Check the proposed terrain before replacing the catalog or moving any body. */
  Result<Report, List<String>> reload(Content proposed) {
    var current = catalog.content().chunks();
    var staged = new HashSet<>(current);
    staged.addAll(proposed.chunks());
    List<String> problems = new ArrayList<>();
    var approved = false;
    checkingReload = true;
    try {
      parts.tickets().hold(staged);
      for (var npc : proposed.sortedNpcs()) {
        checkPlace(problems, npc, "home", npc.home());
        var places = new LinkedHashSet<String>();
        proposed
            .schedule(npc)
            .ifPresent(schedule -> {
              schedule.shelter().ifPresent(places::add);
              schedule.slots().forEach(slot -> places.addAll(slot.activity().places()));
            });
        places.remove(NpcBrain.HOME);
        for (var place : places) {
          checkPlace(problems, npc, place, Objects.requireNonNull(proposed.places().get(place)));
        }
      }
      approved = problems.isEmpty();
    } finally {
      checkingReload = false;
      if (!approved) {
        parts.tickets().hold(current);
      }
    }
    if (!problems.isEmpty()) {
      return Result.err(List.copyOf(problems));
    }
    catalog.replace(proposed);
    return Result.ok(reconcile());
  }

  private void checkPlace(List<String> problems, NpcDefinition npc, String place, Spot spot) {
    var at = location(spot);
    parts
        .bodies()
        .placementProblem(at, npc.mount())
        .ifPresent(problem -> problems.add(npc.id() + " " + place + " " + spot + ": " + problem));
  }

  /** The loaded NPC id of {@code entity}, if it is one of ours. */
  Optional<NpcDefinition> npcOf(Entity entity) {
    return parts.bodies().read(entity).flatMap(spawned -> catalog.content().npc(spawned.npc()));
  }

  /** The rider NPC definition of {@code entity}, if {@code entity} is a companion mount. */
  Optional<NpcDefinition> riderOf(Entity entity) {
    return parts.bodies().riderOf(entity).flatMap(id -> catalog.content().npc(id));
  }

  /** Whether {@code entity} is a companion mount owned by one of our NPCs. */
  boolean isMount(Entity entity) {
    return parts.bodies().riderOf(entity).isPresent();
  }

  void mountDismounted(Entity rider, Entity mount) {
    parts
        .bodies()
        .riderOf(mount)
        .ifPresent(id -> {
          var entry = live.get(id);
          if (entry != null && entry.entity.equals(rider)) {
            recordDismount(entry, mount);
          }
        });
  }

  void mountDied(Entity mount) {
    parts.bodies().riderOf(mount).map(live::get).ifPresent(entry -> recordDismount(entry, mount));
  }

  private void recordDismount(Live entry, Entity mount) {
    if (entry.entity.isValid() && parts.bodies().pauseRemount(entry.entity)) {
      pause(entry);
      mounts.dismounted(entry.npc.id(), AmbientDirector.worldDay(mount.getWorld().getFullTime()));
    }
  }

  /** Makes the world match the catalog: holds chunks, then spawns, updates and removes NPCs. */
  Report reconcile() {
    if (!ready() || !parts.bodies().ready()) {
      throw new IllegalStateException("cannot reconcile NPCs before state and Citizens are ready");
    }
    var content = catalog.content();
    parts.tickets().hold(content.chunks());
    var found = new HashMap<UUID, LivingEntity>();
    var spawned = new ArrayList<Spawned>();
    for (var mannequin : parts.bodies().all()) {
      parts
          .bodies()
          .read(mannequin)
          .ifPresent(npc -> {
            spawned.add(npc);
            found.put(mannequin.getUniqueId(), mannequin);
          });
    }
    seasonal.reconciled(content);
    var eligible = content.npcs().values().stream().filter(this::present).toList();
    var plan = Reconciler.plan(eligible, spawned);
    for (var removal : plan.remove()) {
      var entity = found.get(removal.entity());
      if (entity != null) {
        parts.bodies().remove(entity);
      }
      parts
          .logger()
          .info("Removed {} NPC entity {} ({})", removal.reason(), removal.npc(), removal.entity());
    }
    for (var npc : new HashSet<>(live.keySet())) {
      var definition = content.npc(npc);
      if (definition.isEmpty() || !present(definition.get())) {
        forget(npc);
      }
    }
    pendingPlacement
        .keySet()
        .removeIf(id -> !content.npcs().containsKey(id) || combat().awaitingDawn(id));
    var kept = applyAssignments(found, plan.keep(), false);
    var updated = applyAssignments(found, plan.update(), true);
    var placed = 0;
    for (var definition : plan.spawn()) {
      if (spawnAtHome(definition)) {
        placed++;
      }
    }
    removeLegacyIfPlaced();
    reconciled = true;
    return new Report(placed, updated, kept, plan.remove().size(), pendingPlacement.size());
  }

  private int applyAssignments(
      Map<UUID, LivingEntity> found, List<Assigned> assignments, boolean needsDress) {
    var applied = 0;
    for (var assigned : assignments) {
      if (activate(assigned.definition(), requireFound(found, assigned.entity()), needsDress)) {
        applied++;
      }
    }
    return applied;
  }

  /** Entities loaded with a chunk: adopt our NPCs, drop strays and leftovers. */
  void entitiesLoaded(List<Entity> entities) {
    if (!ready() || !reconciled || checkingReload) return;
    if (pendingPlacement.isEmpty()) {
      parts.bodies().removeLegacy(entities);
    }
    for (var entity : entities) {
      if (displays != null && displays.isMarker(entity)) {
        entity.remove();
        continue;
      }
      if (entity instanceof LivingEntity body) {
        bodyLoaded(body);
      }
    }
  }

  void bodyLoaded(LivingEntity body) {
    if (!ready() || !reconciled || checkingReload || !body.isValid() || body.isDead()) {
      return;
    }
    parts.bodies().read(body).ifPresent(spawned -> adopt(body, spawned));
  }

  /** Advances every nearby NPC by one tick. */
  void tick() {
    if (!ready()) return;
    tick++;
    combat().tick();
    if (reconciled && tick % config.animation().thinkIntervalTicks() == 0) {
      retryPlacements();
      seasonal.reconcileIfChanged(
          catalog.content(),
          () ->
              parts
                  .logger()
                  .info("NPCs, after a seasonal event started or ended: {}", reconcile()));
    }
    for (var entry : live.values()) {
      if (!entry.entity.isValid()) {
        continue;
      }
      animate(entry);
    }
    if (tick % 20 == 0) {
      remountAtDawn();
      if (ambience != null) {
        ambience.tick(tick);
      }
    }
    if (reconciled) {
      parts.tickets().holdOccupied(parts.bodies().occupiedChunks(live.keySet()));
    }
  }

  /** A rider whose mount fell goes on foot for the rest of the day and remounts at dawn. */
  private void remountAtDawn() {
    for (var entry : live.values()) {
      var id = entry.npc.id();
      if (entry.npc.mount() instanceof Mount.None || !entry.entity.isValid()) {
        mounts.forget(id);
        continue;
      }
      var day = AmbientDirector.worldDay(entry.entity.getWorld().getFullTime());
      if (mounts.shouldRemount(id, parts.bodies().mounted(entry.entity), day)) {
        var at = parts.bodies().feet(entry.entity);
        if (parts.bodies().placementProblem(at, entry.npc.mount()).isEmpty()) {
          pause(entry);
          parts.bodies().remount(entry.entity, entry.npc);
        } else {
          mounts.dismounted(id, day - 1);
        }
      }
    }
  }

  /** Stops Citizens navigation and releases chunks; Citizens owns the saved NPC entities. */
  void shutdown() {
    combat().shutdown();
    if (ambience != null) {
      ambience.shutdown();
    }
    live.values().stream()
        .filter(entry -> entry.entity.isValid())
        .forEach(entry -> parts.bodies().stop(entry.entity));
    if (displays != null) {
      displays.removeAll();
    }
    parts.tickets().releaseAll();
    live.clear();
    pendingPlacement.clear();
  }

  /** Every live NPC's entity, for {@code /npc tp} and {@code /npc list}. */
  Optional<LivingEntity> entity(String npc) {
    var entry = live.get(npc);
    return entry == null ? Optional.empty() : Optional.of(entry.entity);
  }

  private void adopt(LivingEntity entity, Spawned spawned) {
    var definition = catalog.content().npc(spawned.npc());
    if (combat().awaitingDawn(spawned.npc())
        || definition.filter(npc -> !seasonal.inSeason(npc)).isPresent()) {
      parts.bodies().remove(entity);
      return;
    }
    if (definition.isEmpty()) {
      parts.bodies().remove(entity);
      parts.logger().info("Removed ORPHAN NPC entity {} ({})", spawned.npc(), spawned.entity());
      return;
    }
    var entry = live.get(spawned.npc());
    if (entry != null
        && entry.entity.isValid()
        && !entry.entity.getUniqueId().equals(entity.getUniqueId())) {
      parts.bodies().remove(entity);
      parts.logger().info("Removed DUPLICATE NPC entity {} ({})", spawned.npc(), spawned.entity());
      return;
    }
    var npc = definition.get();
    activate(npc, entity, !spawned.fingerprint().equals(npc.fingerprint()));
  }

  private boolean activate(NpcDefinition npc, LivingEntity entity, boolean needsDress) {
    var at = parts.bodies().feet(entity);
    var mount = needsDress || parts.bodies().mounted(entity) ? npc.mount() : new Mount.None();
    var safeHere =
        at.getWorld().getKey().asString().equals(npc.home().world())
            && parts.bodies().placementProblem(at, mount).isEmpty();
    var sameHome =
        parts.bodies().savedHome(entity).filter(npc.home().toString()::equals).isPresent();
    if (!reconciled || !sameHome || !safeHere || pendingPlacement.containsKey(npc.id())) {
      if (!returnHome(npc, entity, at, safeHere)) {
        return false;
      }
    }
    if (needsDress) {
      entity = parts.bodies().dress(entity, npc);
    }
    track(npc, entity);
    return true;
  }

  private boolean returnHome(
      NpcDefinition npc, LivingEntity entity, Location at, boolean safeHere) {
    var home = homeLocation(npc);
    var problem = parts.bodies().placementProblem(home, npc.mount());
    if (problem.isPresent()) {
      if (safeHere) {
        bind(npc, entity);
      } else {
        forget(npc.id());
        parts.bodies().suspend(entity);
      }
      deferPlacement(npc, problem.get());
      return false;
    }
    parts.bodies().stop(entity);
    if (at.equals(home)) {
      return true;
    }
    if (!parts.bodies().teleport(entity, home)) {
      throw new IllegalStateException("could not move NPC " + npc.id() + " to its new home");
    }
    var entry = live.get(npc.id());
    if (entry != null) {
      entry.walker = null;
    }
    return true;
  }

  private void track(NpcDefinition npc, LivingEntity entity) {
    pendingPlacement.remove(npc.id());
    parts.bodies().track(entity, npc);
    bind(npc, entity);
  }

  private void bind(NpcDefinition npc, LivingEntity entity) {
    entity.setInvulnerable(false);
    if (entity instanceof Player player) player.setGameMode(GameMode.SURVIVAL);
    var entry = live.get(npc.id());
    if (entry == null) {
      live.put(npc.id(), new Live(npc, entity));
    } else {
      if (entry.entity.getEntityId() == entity.getEntityId()
          && entry.npc.fingerprint().equals(npc.fingerprint())) {
        return;
      }
      entry.npc = npc;
      entry.entity = entity;
      entry.walker = null;
      parts.bodies().stop(entity);
    }
    if (displays != null && markers != null) {
      // New entity or new definition: rebuild the markers above it for whoever has one.
      displays.remove(npc.id());
      markers.showNpc(npc.id(), parts.server()::getPlayer);
    }
  }

  private void forget(String npc) {
    interrupt(npc);
    combat().forget(npc);
    mounts.forget(npc);
    pendingPlacement.remove(npc);
    var removed = live.remove(npc);
    if (removed != null && removed.entity.isValid()) parts.bodies().stop(removed.entity);
    if (displays != null) {
      displays.remove(npc);
    }
  }

  void died(String npc) {
    parts.bodies().cleanupMount(npc);
    forget(npc);
  }

  private boolean spawnAtHome(NpcDefinition npc) {
    var home = homeLocation(npc);
    var problem = parts.bodies().placementProblem(home, npc.mount());
    if (problem.isPresent()) {
      deferPlacement(npc, problem.get());
      return false;
    }
    track(npc, parts.bodies().spawn(npc, home));
    return true;
  }

  private void deferPlacement(NpcDefinition npc, String problem) {
    if (!problem.equals(pendingPlacement.put(npc.id(), problem))) {
      parts.logger().warn("NPC {} home {} is unavailable: {}", npc.id(), npc.home(), problem);
    }
  }

  private void retryPlacements() {
    if (pendingPlacement.isEmpty()) return;
    for (var id : List.copyOf(pendingPlacement.keySet())) {
      var npc = catalog.content().npc(id).orElseThrow();
      var entry = live.get(id);
      if (entry == null || !entry.entity.isValid()) {
        spawnAtHome(npc);
      } else {
        var current = parts.bodies().read(entry.entity).orElseThrow();
        activate(npc, entry.entity, !current.fingerprint().equals(npc.fingerprint()));
      }
    }
    removeLegacyIfPlaced();
  }

  private void removeLegacyIfPlaced() {
    if (pendingPlacement.isEmpty()) {
      for (var world : parts.server().getWorlds()) parts.bodies().removeLegacy(world.getEntities());
    }
  }

  private void animate(Live entry) {
    var feet = parts.bodies().feet(entry.entity);
    var nearest = nearestPlayer(feet, config.animation().playerRadius());
    var threat = combat().threat(entry.npc, entry.entity);
    if (threat.isPresent()) entry.returningToDuty = true;
    if (nearest.isEmpty() && threat.isEmpty() && !entry.returningToDuty) {
      pause(entry);
      return;
    }
    var position = Mannequins.position(feet);
    var facing = Mannequins.facing(feet);
    threat
        .filter(enemy -> entry.npc.roles().contains("guard"))
        .ifPresent(enemy -> repel(entry, feet, enemy));
    if (!entry.entity.isValid()) return;
    threat.ifPresent(_ -> closeConversations.accept(entry.npc.id()));
    var listener = listener(entry.npc, feet);
    if (shouldAttend(listener, threat)) {
      attend(entry, new PathFollower.At(position, facing), listener.orElseThrow());
      return;
    }
    var workChanged = refreshWorkStation(entry, feet, threat.isPresent());
    var movement = entry.npc.roles().contains("guard") ? watchFollower : follower;
    var walker = entry.walker;
    if (shouldReconsider(walker, workChanged || thinkingNow(entry.npc), threat.isPresent())) {
      var decided = decide(entry, walker, feet, threat, movement);
      walker = decided.walker();
      entry.walker = walker;
      apply(entry, decided.moves());
    }
    var activeWalker = Objects.requireNonNull(walker, "NPC decision supplies a walker");
    var watcher =
        nearest
            .filter(player -> entry.workStation == null)
            .filter(player -> feetOf(player).distance(feet) <= config.animation().lookRadius())
            .map(player -> Mannequins.position(player.getEyeLocation()));
    var travel = observeTravel(entry, activeWalker);
    var ticked =
        movement.tick(activeWalker, new Observation(tick, position, facing, travel, watcher));
    entry.walker = ticked.walker();
    apply(entry, ticked.moves());
    if (entry.returningToDuty
        && threat.isEmpty()
        && ticked.walker().phase() instanceof Walker.Phase.Resting) {
      entry.returningToDuty = false;
    }
    if (displays != null) displays.follow(entry.npc.id(), entry.entity.getLocation());
  }

  private boolean refreshWorkStation(Live entry, Location feet, boolean threatened) {
    var previous = entry.workStation;
    entry.workStation =
        professions == null || threatened
            ? null
            : professions.work(entry.npc.id(), entry.entity, feet, tick).orElse(null);
    return !Objects.equals(previous, entry.workStation);
  }

  private Travel observeTravel(Live entry, Walker walker) {
    var target = walker.pathTarget();
    if (target.isEmpty()) return Travel.STOPPED;
    if (parts.bodies().hasArrived(entry.entity, destination(entry, target.get()))) {
      return Travel.ARRIVED;
    }
    return parts.bodies().travel(entry.entity, walker.phase() instanceof Walker.Phase.Planning);
  }

  static boolean shouldAttend(Optional<Player> listener, Optional<? extends LivingEntity> threat) {
    return listener.isPresent() && threat.isEmpty();
  }
  static boolean shouldReconsider(@Nullable Walker walker, boolean scheduled, boolean threatened) {
    if (walker == null || scheduled) return true;
    var reacting =
        walker.intent() instanceof Intent.Pursue || walker.intent() instanceof Intent.Flee;
    return threatened != reacting;
  }

  /** The nearest player talking to {@code npc} who is still close enough to be waited for. */
  private Optional<Player> listener(NpcDefinition npc, Location feet) {
    return listeners.apply(npc.id()).stream()
        .map(parts.server()::getPlayer)
        .filter(Objects::nonNull)
        .filter(player -> feetOf(player).getWorld().equals(feet.getWorld()))
        .filter(player -> feetOf(player).distance(feet) <= config.dialog().holdRadius())
        .min(Comparator.comparingDouble(player -> feetOf(player).distanceSquared(feet)));
  }

  /**
   * Stops and faces {@code player} while they talk. The trip resumes from here after the
   * conversation ends, so waiting never counts as being stuck.
   */
  private void attend(Live entry, PathFollower.At at, Player player) {
    pause(entry);
    apply(entry, PathFollower.face(at, Mannequins.position(player.getEyeLocation())));
  }

  private void pause(Live entry) {
    var walker = entry.walker;
    if (walker != null && walker.moving()) {
      var paused = PathFollower.pause(walker, tick);
      entry.walker = paused.walker();
      apply(entry, paused.moves());
    }
  }

  private boolean thinkingNow(NpcDefinition npc) {
    // Spread NPCs over the interval so they don't all think on the same tick.
    return Math.floorMod(tick + npc.id().hashCode(), config.animation().thinkIntervalTicks()) == 0;
  }

  private PathFollower.Tick decide(
      Live entry,
      @Nullable Walker walker,
      Location feet,
      Optional<LivingEntity> threat,
      PathFollower movement) {
    var npc = entry.npc;
    var at = new PathFollower.At(Mannequins.position(feet), Mannequins.facing(feet));
    var station = entry.workStation;
    var intent =
        station == null ? routine(npc, feet, threat) : new Intent.Stand(station, npc.pose());
    if (entry.returningToDuty && intent instanceof Intent.Wander(var center, var _)) {
      intent = new Intent.Stand(center, npc.pose());
    }
    return walker == null
        ? movement.start(intent, at, tick)
        : movement.retarget(walker, intent, at, tick);
  }

  private Intent routine(NpcDefinition npc, Location feet, Optional<LivingEntity> threat) {
    var world = feet.getWorld();
    var content = catalog.content();
    return NpcBrain.decide(
        npc,
        content.schedule(npc),
        content.places(),
        new NpcBrain.Situation(
            TimeOfDay.fromWorldTicks(world.getTime()),
            world.hasStorm(),
            threat.map(enemy ->
                new Spot(
                    npc.home().world(),
                    Mannequins.position(enemy.getLocation()),
                    Mannequins.facing(enemy.getLocation()))),
            threat
                .filter(enemy -> !npc.roles().contains("guard"))
                .map(enemy -> EscapeRoutes.away(feet, enemy, config.guard().detectionRadius()))));
  }

  private void repel(Live entry, Location feet, LivingEntity enemy) {
    var guard = config.guard();
    if (enemy.getLocation().distanceSquared(feet) > guard.attackReach() * guard.attackReach()
        || (entry.lastAttackTick != Long.MIN_VALUE
            && tick - entry.lastAttackTick < guard.cooldownTicks())) {
      return;
    }
    entry.lastAttackTick = tick;
    apply(
        entry,
        PathFollower.face(
            new PathFollower.At(Mannequins.position(feet), Mannequins.facing(feet)),
            Mannequins.position(enemy.getEyeLocation())));
    enemy.damage(guard.damage(), entry.entity);
  }

  private Optional<Player> nearestPlayer(Location feet, double radius) {
    return feet.getWorld().getNearbyPlayers(feet, radius).stream()
        .filter(com.shepherdjerred.thestorm.core.players.Humans::isHuman)
        .min(Comparator.comparingDouble(player -> feetOf(player).distanceSquared(feet)));
  }

  /** An entity's location; for a player this is Entity's, not OfflinePlayer's nullable one. */
  static Location feetOf(Entity entity) {
    return entity.getLocation();
  }

  private void apply(Live entry, List<Move> moves) {
    var entity = entry.entity;
    for (var move : moves) {
      switch (move) {
        case Move.Navigate(var target, var authored) -> navigate(entry, target, authored);
        case Move.Settle(var facing, var pose) -> {
          entity.setRotation(facing.yaw(), facing.pitch());
          parts.bodies().pose(entity, pose);
        }
        case Move.Face(var facing) -> entity.setRotation(facing.yaw(), facing.pitch());
        case Move.ReleaseNavigator() -> parts.bodies().stop(entity);
      }
    }
  }

  private static Location destination(Live entry, Vec3 target) {
    return new Location(entry.entity.getWorld(), target.x(), target.y(), target.z());
  }

  private void navigate(Live entry, Vec3 target, boolean authored) {
    var destination = destination(entry, target);
    var mount = parts.bodies().mounted(entry.entity) ? entry.npc.mount() : new Mount.None();
    if (authored) {
      var problem = parts.bodies().placementProblem(destination, mount);
      if (problem.isPresent()) {
        parts
            .logger()
            .debug("Story NPC {} cannot walk to {}: {}", entry.npc.id(), target, problem.get());
        return;
      }
    }
    parts.bodies().navigate(entry.entity, destination, authored, mount);
  }

  private static LivingEntity requireFound(Map<UUID, LivingEntity> found, UUID entity) {
    var mannequin = found.get(entity);
    if (mannequin == null) {
      throw new IllegalStateException("reconcile planned for an entity it did not find: " + entity);
    }
    return mannequin;
  }
}
