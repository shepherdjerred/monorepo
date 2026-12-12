package com.shepherdjerred.thestorm.npcs.adapter.paper;

import com.shepherdjerred.thestorm.core.season.ActiveSeasons;
import com.shepherdjerred.thestorm.npcs.app.MarkerService;
import com.shepherdjerred.thestorm.npcs.app.NpcCatalog;
import com.shepherdjerred.thestorm.npcs.domain.ambient.AmbientDirector;
import com.shepherdjerred.thestorm.npcs.domain.brain.Intent;
import com.shepherdjerred.thestorm.npcs.domain.brain.NpcBrain;
import com.shepherdjerred.thestorm.npcs.domain.config.NpcsConfig;
import com.shepherdjerred.thestorm.npcs.domain.content.Content;
import com.shepherdjerred.thestorm.npcs.domain.geo.Rotation;
import com.shepherdjerred.thestorm.npcs.domain.geo.Spot;
import com.shepherdjerred.thestorm.npcs.domain.geo.Vec3;
import com.shepherdjerred.thestorm.npcs.domain.movement.Move;
import com.shepherdjerred.thestorm.npcs.domain.movement.Observation;
import com.shepherdjerred.thestorm.npcs.domain.movement.PathFollower;
import com.shepherdjerred.thestorm.npcs.domain.movement.Walker;
import com.shepherdjerred.thestorm.npcs.domain.npc.Mount;
import com.shepherdjerred.thestorm.npcs.domain.npc.MountWatch;
import com.shepherdjerred.thestorm.npcs.domain.npc.NpcDefinition;
import com.shepherdjerred.thestorm.npcs.domain.reconcile.Reconciler;
import com.shepherdjerred.thestorm.npcs.domain.reconcile.Reconciler.Spawned;
import com.shepherdjerred.thestorm.npcs.domain.schedule.TimeOfDay;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import java.util.TreeSet;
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
 * day. Only NPCs in loaded chunks with a player nearby move; the rest stand still, so the per-tick
 * cost is bounded by what players can see. A seasonal NPC ({@code activeWhen: season:<event>}) is
 * in the world only while its event runs: each think interval the world checks whether any seasonal
 * NPC's event started or ended and reconciles, spawning or removing its body and markers. Main
 * thread.
 */
final class NpcWorld {

  /** One NPC's entity and movement. */
  private static final class Live {

    NpcDefinition npc;
    LivingEntity entity;
    @Nullable Walker walker;
    boolean returningToDuty;
    long lastAttackTick = Long.MIN_VALUE;

    Live(NpcDefinition npc, LivingEntity entity) {
      this.npc = npc;
      this.entity = entity;
    }
  }

  /** What a reconcile did, for logs and {@code /stormnpc reload}. */
  record Report(int spawned, int updated, int kept, int removed) {

    @Override
    public String toString() {
      return spawned
          + " spawned, "
          + updated
          + " updated, "
          + kept
          + " unchanged, "
          + removed
          + " removed";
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
  private final Map<String, Live> live = new HashMap<>();
  private @Nullable MarkerEntities displays;
  private @Nullable MarkerService markers;
  private Function<String, List<UUID>> listeners = npc -> List.of();
  private Consumer<String> closeConversations = npc -> {};
  private @Nullable NpcCombat combat;
  private @Nullable NpcAmbience ambience;
  private final MountWatch mounts = new MountWatch();
  private long tick;
  private boolean reconciled;
  private Set<String> outOfSeason = Set.of();

  NpcWorld(Parts parts, NpcCatalog catalog, NpcsConfig config, PathFollower follower) {
    this.parts = parts;
    this.catalog = catalog;
    this.config = config;
    this.follower = follower;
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
    var unknown = parts.seasons().unknown(content.seasons());
    if (unknown.isEmpty()) {
      parts.seasons().reference("npcs", content.seasons());
    }
    return unknown;
  }

  /** Whether {@code npc} belongs in the world now: not dead until dawn, and in season. */
  private boolean present(NpcDefinition npc) {
    return !combat().awaitingDawn(npc.id()) && inSeason(npc);
  }

  private boolean inSeason(NpcDefinition npc) {
    return npc.season().map(parts.seasons()::isActive).orElse(true);
  }

  /** The seasonal NPCs whose event is not running. */
  private Set<String> outOfSeason(Content content) {
    var absent = new TreeSet<String>();
    for (var npc : content.npcs().values()) {
      if (!inSeason(npc)) {
        absent.add(npc.id());
      }
    }
    return absent;
  }

  boolean isNavigator(Entity entity) {
    return false;
  }

  void interrupt(String npc) {
    var entry = live.get(npc);
    if (entry != null) {
      entry.walker = null;
    }
    if (entry != null && entry.entity.isValid()) parts.bodies().stop(entry.entity);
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
    var home = npc.home();
    var world = parts.server().getWorld(Mannequins.requireKey(home.world()));
    if (world == null) throw new IllegalStateException("NPC world is not loaded: " + home.world());
    return Mannequins.location(world, home.position(), home.rotation());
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
    outOfSeason = outOfSeason(content);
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
    for (var assigned : plan.keep()) {
      track(assigned.definition(), requireFound(found, assigned.entity()));
    }
    for (var assigned : plan.update()) {
      var entity = requireFound(found, assigned.entity());
      parts.bodies().dress(entity, assigned.definition());
      track(assigned.definition(), entity);
    }
    for (var definition : plan.spawn()) {
      track(definition, parts.bodies().spawn(definition));
    }
    // Do not remove saved legacy entities until every replacement has spawned successfully.
    for (var world : parts.server().getWorlds()) parts.bodies().removeLegacy(world.getEntities());
    reconciled = true;
    return new Report(
        plan.spawn().size(), plan.update().size(), plan.keep().size(), plan.remove().size());
  }

  /** Entities loaded with a chunk: adopt our NPCs, drop strays and leftovers. */
  void entitiesLoaded(List<Entity> entities) {
    if (!ready() || !reconciled) return;
    parts.bodies().removeLegacy(entities);
    for (var entity : entities) {
      if (displays != null && displays.isMarker(entity)) {
        entity.remove();
        continue;
      }
      parts.bodies().read(entity).ifPresent(spawned -> adopt((LivingEntity) entity, spawned));
    }
  }

  /** Advances every nearby NPC by one tick. */
  void tick() {
    if (!ready()) return;
    tick++;
    combat().tick();
    if (reconciled
        && tick % config.animation().thinkIntervalTicks() == 0
        && !outOfSeason(catalog.content()).equals(outOfSeason)) {
      parts.logger().info("NPCs, after a seasonal event started or ended: {}", reconcile());
    }
    for (var entry : live.values()) {
      if (!entry.entity.isValid()) {
        respawnIfKilled(entry);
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
        parts.bodies().remount(entry.entity, entry.npc);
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
  }

  /** Every live NPC's entity, for {@code /npc tp} and {@code /npc list}. */
  Optional<LivingEntity> entity(String npc) {
    var entry = live.get(npc);
    return entry == null ? Optional.empty() : Optional.of(entry.entity);
  }

  private void adopt(LivingEntity entity, Spawned spawned) {
    var definition = catalog.content().npc(spawned.npc());
    if (combat().awaitingDawn(spawned.npc())
        || definition.filter(npc -> !inSeason(npc)).isPresent()) {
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
    if (!spawned.fingerprint().equals(definition.get().fingerprint())) {
      parts.bodies().dress(entity, definition.get());
    }
    track(definition.get(), entity);
  }

  private void track(NpcDefinition npc, LivingEntity entity) {
    entity.setInvulnerable(false);
    if (entity instanceof Player player) player.setGameMode(GameMode.SURVIVAL);
    var entry = live.get(npc.id());
    var previousHome =
        entry == null ? parts.bodies().savedHome(entity) : Optional.of(entry.npc.home().toString());
    if (entry == null
        || (previousHome.isPresent() && !previousHome.get().equals(npc.home().toString()))) {
      parts.bodies().stop(entity);
      if (!parts.bodies().teleport(entity, homeLocation(npc))) {
        throw new IllegalStateException("could not move NPC " + npc.id() + " to its new home");
      }
    }
    parts.bodies().track(entity, npc.home().toString());
    if (entry == null) {
      live.put(npc.id(), new Live(npc, entity));
    } else {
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

  private void respawnIfKilled(Live entry) {
    if (!entry.entity.isDead() || combat().awaitingDawn(entry.npc.id())) return;
    var home = entry.npc.home();
    var chunk = home.chunk();
    if (homeLocation(entry.npc).getWorld().isChunkLoaded(chunk.x(), chunk.z())) {
      track(entry.npc, parts.bodies().spawn(entry.npc));
    }
  }

  private void animate(Live entry) {
    var feet = parts.bodies().feet(entry.entity);
    var nearest = nearestPlayer(feet, config.animation().playerRadius());
    var threat = combat().threat(entry.npc, entry.entity);
    if (threat.isPresent()) entry.returningToDuty = true;
    if (nearest.isEmpty() && threat.isEmpty()) {
      parts.bodies().stop(entry.entity);
      if (entry.returningToDuty) resumeOffscreen(entry, feet);
      return;
    }
    var position = Mannequins.position(feet);
    var facing = Mannequins.facing(feet);
    if (entry.npc.roles().contains("guard")) {
      threat.ifPresent(enemy -> repel(entry, feet, enemy));
    }
    if (!entry.entity.isValid()) return;
    if (threat.isPresent()) closeConversations.accept(entry.npc.id());
    var listener = listener(entry.npc, feet);
    if (shouldAttend(listener, threat)) {
      attend(entry, new PathFollower.At(position, facing), listener.orElseThrow());
      return;
    }
    var walker = entry.walker;
    if (shouldReconsider(walker, thinkingNow(entry.npc), threat.isPresent())) {
      var decided = decide(entry, walker, feet, threat);
      walker = decided.walker();
      apply(entry, decided.moves());
    }
    var activeWalker = Objects.requireNonNull(walker, "guard decision supplies a walker");
    // The intent walker owns dwell/arrival/recovery; Citizens owns the actual route and movement.
    var targetOpt = activeWalker.pathTarget();
    var observedPosition = observedPosition(entry, position, facing, targetOpt);
    var path = targetOpt.map(target -> new Observation.Path(List.of(target), true));
    var watcher =
        nearest
            .filter(player -> feetOf(player).distance(feet) <= config.animation().lookRadius())
            .map(player -> Mannequins.position(player.getEyeLocation()));
    var ticked =
        follower.tick(activeWalker, new Observation(tick, observedPosition, facing, path, watcher));
    entry.walker = ticked.walker();
    apply(entry, ticked.moves());
    if (entry.returningToDuty && threat.isEmpty() && !ticked.walker().moving()) {
      entry.returningToDuty = false;
    }
    if (displays != null) displays.follow(entry.npc.id(), entry.entity.getLocation());
  }

  private Vec3 observedPosition(
      Live entry, Vec3 position, Rotation facing, Optional<Vec3> targetOpt) {
    if (targetOpt.isPresent()) {
      var target = targetOpt.get();
      var targetLoc = Mannequins.location(entry.entity.getWorld(), target, facing);
      if (parts.bodies().hasArrived(entry.entity, targetLoc)) {
        return target;
      }
    }
    return position;
  }

  static boolean shouldAttend(Optional<Player> listener, Optional<? extends LivingEntity> threat) {
    return listener.isPresent() && threat.isEmpty();
  }

  /** Do not strand a responder in a chunk that is about to unload with the last player. */
  private void resumeOffscreen(Live entry, Location feet) {
    var duty = routine(entry.npc, feet, Optional.empty());
    var station =
        switch (duty) {
          case Intent.Stand(var spot, var _) -> spot;
          case Intent.Sleep(var bed) -> bed;
          case Intent.Wander(var center, var _) -> center;
          case Intent.Patrol(var route) -> route.getFirst();
          case Intent.Flee _, Intent.Pursue _ ->
              throw new IllegalStateException("no threat at rest");
        };
    if (moveTo(entry, station.position(), station.rotation())) {
      entry.walker = null;
      entry.returningToDuty = false;
      parts.bodies().pose(entry.entity, NpcBrain.restingPose(duty));
    }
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
   * Stops and faces {@code player} while they talk. A walk in progress is dropped, and planned
   * afresh from here once the conversation ends, so waiting never counts as being stuck.
   */
  private void attend(Live entry, PathFollower.At at, Player player) {
    var walker = entry.walker;
    if (walker != null && walker.moving()) {
      parts.bodies().stop(entry.entity);
      entry.walker = null;
    }
    apply(entry, PathFollower.face(at, Mannequins.position(player.getEyeLocation())));
  }

  private boolean thinkingNow(NpcDefinition npc) {
    // Spread NPCs over the interval so they don't all think on the same tick.
    return Math.floorMod(tick + npc.id().hashCode(), config.animation().thinkIntervalTicks()) == 0;
  }

  private PathFollower.Tick decide(
      Live entry, @Nullable Walker walker, Location feet, Optional<LivingEntity> threat) {
    var npc = entry.npc;
    var at = new PathFollower.At(Mannequins.position(feet), Mannequins.facing(feet));
    var intent = routine(npc, feet, threat);
    if (entry.returningToDuty && intent instanceof Intent.Wander(var center, var _)) {
      intent = new Intent.Stand(center, npc.pose());
    }
    return walker == null
        ? follower.start(intent, at, tick)
        : follower.retarget(walker, intent, at, tick);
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
        case Move.Step(var to, var facing) -> {
          var walker = Objects.requireNonNull(entry.walker, "movement has a walker");
          var target = walker.pathTarget().orElse(to);
          parts.bodies().navigate(entity, Mannequins.location(entity.getWorld(), target, facing));
        }
        case Move.Teleport(var to, var facing) -> moveTo(entry, to, facing);
        case Move.Settle(var facing, var pose) -> {
          if (entry.walker != null && !entry.walker.moving()) {
            parts.bodies().stop(entity);
          }
          entity.setRotation(facing.yaw(), facing.pitch());
          parts.bodies().pose(entity, pose);
        }
        case Move.Face(var facing) -> entity.setRotation(facing.yaw(), facing.pitch());
        case Move.ReleaseNavigator() -> parts.bodies().stop(entity);
      }
    }
  }

  private boolean moveTo(Live entry, Vec3 to, Rotation facing) {
    var target = Mannequins.location(entry.entity.getWorld(), to, facing);
    if (!parts.bodies().teleport(entry.entity, target)) return false;
    if (displays != null) {
      displays.follow(entry.npc.id(), entry.entity.getLocation());
    }
    return true;
  }

  private static LivingEntity requireFound(Map<UUID, LivingEntity> found, UUID entity) {
    var mannequin = found.get(entity);
    if (mannequin == null) {
      throw new IllegalStateException("reconcile planned for an entity it did not find: " + entity);
    }
    return mannequin;
  }
}
