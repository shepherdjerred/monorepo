package com.shepherdjerred.thestorm.sndbots.adapter.paper;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.live.BlockWork;
import com.shepherdjerred.thestorm.sndbots.domain.work.Craft;
import com.shepherdjerred.thestorm.sndbots.domain.work.Crew;
import com.shepherdjerred.thestorm.sndbots.domain.work.Diggable;
import com.shepherdjerred.thestorm.sndbots.domain.work.Handiwork;
import com.shepherdjerred.thestorm.sndbots.domain.world.BodyCommand;
import com.shepherdjerred.thestorm.sndbots.domain.world.CombatantId;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.stream.Collectors;
import org.bukkit.Material;
import org.bukkit.World;
import org.bukkit.block.data.BlockData;
import org.bukkit.entity.Player;

/**
 * Everybody's digging and building in one battle. Main thread only, except for {@link #of} and what
 * it gives.
 */
final class BattleWork implements AutoCloseable {

  /** What the work is done on and with. */
  record Parts(World world, Makeup makeup, Bodies bodies, Masonry masonry) {}

  private record Worker(Craft.Self self, PaperSite site, Handiwork<BlockData> hands) {}

  private final Parts parts;
  private final BlockStates states = new BlockStates();

  /** Cells some rule of the server would not have changed. */
  private final Set<BlockPos> refused = ConcurrentHashMap.newKeySet();

  private final Map<Set<Material>, Toolbox> toolboxes = new HashMap<>();
  private final Map<UUID, Worker> workers = new HashMap<>();
  private final Map<CombatantId, Worker> byId = new ConcurrentHashMap<>();
  private volatile Crew crew = Crew.NOBODY;

  BattleWork(Parts parts) {
    this.parts = parts;
  }

  /** Begins a life of {@code bot}, which is {@code self}, with a new supply of blocks. */
  void begin(UUID bot, Craft.Self self) {
    end(bot);
    var site = new PaperSite(this, bot, self);
    var worker = new Worker(self, site, new Handiwork<>(site));
    workers.put(bot, worker);
    byId.put(self.id(), worker);
  }

  private void end(UUID bot) {
    var worker = workers.remove(bot);
    if (worker == null) return;
    worker.hands().stop();
    byId.remove(worker.self().id());
  }

  /** Takes in where everybody alive is; whoever is not among {@code members} has died. */
  void look(List<Crew.Member> members) {
    crew = new Crew(members);
    var alive = members.stream().map(Crew.Member::id).collect(Collectors.toUnmodifiableSet());
    for (var bot : List.copyOf(workers.keySet())) {
      var worker = workers.get(bot);
      if (worker == null) continue;
      if (!alive.contains(worker.self().id())) end(bot);
      else body(bot).ifPresent(body -> worker.site().tools(toolbox(Toolbox.carried(body))));
    }
  }

  private Toolbox toolbox(Set<Material> tools) {
    return toolboxes.computeIfAbsent(tools, carried -> new Toolbox(parts.masonry(), carried));
  }

  /** Has {@code bot} do what this tick's {@code commands} ask of its hands. */
  void tick(UUID bot, List<BodyCommand> commands, long tick) {
    var worker = workers.get(bot);
    var body = body(bot);
    if (worker == null || body.isEmpty()) return;
    var player = body.orElseThrow();
    var eye = player.getEyeLocation();
    worker
        .hands()
        .tick(
            new Handiwork.Body(
                new Vec3(eye.getX(), eye.getY(), eye.getZ()),
                player.getHealth() + player.getAbsorptionAmount(),
                player.getVelocity().getY()),
            commands,
            tick);
  }

  /** What the body of {@code id} can dig and build now, if it is alive. Any thread may ask. */
  Optional<BlockWork> of(CombatantId id) {
    return Optional.ofNullable(byId.get(id))
        .map(worker -> new Craft(worker.site(), crew, worker.self(), worker.hands().blocks()));
  }

  Optional<Player> body(UUID bot) {
    return parts.bodies().entity(bot).filter(body -> !body.isDead());
  }

  Parts parts() {
    return parts;
  }

  Crew crew() {
    return crew;
  }

  Set<BlockPos> refused() {
    return refused;
  }

  /** Whether {@code data} is in a walker's way and breaking it would clear it. */
  boolean breakable(BlockData data) {
    return states.find(data).filter(block -> Diggable.breakable(block.shape())).isPresent();
  }

  /** Whether {@code data} is something a block can be put against. */
  boolean holds(BlockData data) {
    return states.find(data).filter(block -> block.shape().standable()).isPresent();
  }

  /** Whether {@code data} leaves room for a block. */
  boolean open(BlockData data) {
    return states.find(data).filter(block -> Diggable.open(block.shape())).isPresent()
        && parts.masonry().yields(data);
  }

  @Override
  public void close() {
    for (var bot : List.copyOf(workers.keySet())) end(bot);
  }
}
