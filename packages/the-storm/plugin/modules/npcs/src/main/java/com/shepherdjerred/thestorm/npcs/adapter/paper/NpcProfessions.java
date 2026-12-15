package com.shepherdjerred.thestorm.npcs.adapter.paper;

import com.shepherdjerred.thestorm.core.expansion.ManagedGameplay;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.protection.Protection;
import com.shepherdjerred.thestorm.npcs.adapter.paper.ProfessionSites.Job;
import com.shepherdjerred.thestorm.npcs.app.NpcCatalog;
import com.shepherdjerred.thestorm.npcs.domain.ambient.AmbientDirector;
import com.shepherdjerred.thestorm.npcs.domain.geo.Rotation;
import com.shepherdjerred.thestorm.npcs.domain.geo.Spot;
import com.shepherdjerred.thestorm.npcs.domain.schedule.TimeOfDay;
import com.shepherdjerred.thestorm.npcs.domain.work.ProfessionFile;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import org.bukkit.Chunk;
import org.bukkit.FluidCollisionMode;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.block.Block;
import org.bukkit.block.BlockFace;
import org.bukkit.block.data.BlockData;
import org.bukkit.block.data.Waterlogged;
import org.bukkit.entity.LivingEntity;

final class NpcProfessions {

  private static final int SWING_INTERVAL = 10;
  private static final int WORK_TICKS = 40;
  private static final int RETRY_TICKS = 100;
  private static final int FLAG_REFRESH_TICKS = 600;
  // The native navigator can finish a path just over a block before the requested point.
  private static final double STATION_TOLERANCE = 1.5;

  private static final List<BlockFace> NEIGHBORS =
      List.of(
          BlockFace.UP,
          BlockFace.DOWN,
          BlockFace.NORTH,
          BlockFace.SOUTH,
          BlockFace.WEST,
          BlockFace.EAST);

  private record Progress(long tick, int elapsed, Spot standingPoint) {}

  private final ModuleContext context;
  private final Protection protection;
  private final ManagedGameplay gameplay;
  private final ProfessionRecovery recovery;
  private final Map<String, Job> jobs;
  private final BlockData worked;
  private final Map<String, Progress> progress = new HashMap<>();
  private final Map<String, Long> retryAfter = new HashMap<>();
  private boolean enabled;
  private boolean disabledByOperator;
  private boolean refreshing;
  private long elapsedTicks;

  NpcProfessions(ModuleContext context, NpcCatalog catalog, ProfessionFile file) {
    this.context = context;
    protection = context.services().require(Protection.class);
    gameplay = context.services().require(ManagedGameplay.class);
    var server = context.plugin().getServer();
    jobs = ProfessionSites.compile(server, catalog.content(), file);
    worked = server.createBlockData(Material.AIR);
    recovery = new ProfessionRecovery(server, protection, context.logger());
  }

  void initialize() {
    var plugin = context.plugin();
    plugin.getServer().getPluginManager().registerEvents(recovery, plugin);
    recovery.initialize();
  }

  void tick() {
    var tick = ++elapsedTicks;
    if (tick % FLAG_REFRESH_TICKS == 1 && !refreshing) {
      refreshing = true;
      var _ =
          gameplay
              .enabled(ManagedGameplay.NPC_PROFESSIONS, Protection.SERVER_AUTOMATION)
              .whenCompleteAsync(
                  (result, error) -> {
                    refreshing = false;
                    enabled = error == null && Boolean.TRUE.equals(result);
                    if (error == null) {
                      disabledByOperator = !enabled;
                    } else {
                      context
                          .logger()
                          .warn(
                              "Cannot evaluate the NPC professions flag; pausing new work.", error);
                    }
                  },
                  context.scheduler().mainThread());
    }
    if (tick % 20 == 0) recovery.tick(disabledByOperator);
  }

  /** Called each uninterrupted tick while a human is nearby and the worker is free to move. */
  Optional<Spot> work(String npc, LivingEntity worker, Location feet, long tick) {
    var job = jobs.get(npc);
    if (job == null || !enabled || tick < retryAfter.getOrDefault(npc, 0L)) return Optional.empty();
    var world = feet.getWorld();
    if (!world.getKey().asString().equals(job.station().world())
        || world.hasStorm()
        || !job.shift().contains(TimeOfDay.fromWorldTicks(world.getTime())))
      return Optional.empty();
    var anchor = job.anchor();
    if (!world.isChunkLoaded(anchor.chunkX(), anchor.chunkZ())) return Optional.empty();
    var chunk = world.getChunkAt(anchor.chunkX(), anchor.chunkZ());
    var day = AmbientDirector.worldDay(world.getFullTime());
    if (recovery.lastWorked(chunk, npc) >= day || recovery.outstanding(chunk, npc))
      return Optional.empty();

    var station = job.station().position();
    if (Mannequins.position(feet).distance(station) > STATION_TOLERANCE) {
      progress.remove(npc);
      return Optional.of(job.station());
    }
    var elapsed = uninterruptedWorkTicks(npc, tick);
    if (elapsed == 0 && !canWork(job, chunk, worker)) {
      retryAfter.put(npc, tick + RETRY_TICKS);
      return Optional.empty();
    }
    var standingPoint = workingPosition(npc, elapsed, job, worker);
    if (elapsed % SWING_INTERVAL == 0) {
      var facing = standingPoint.rotation();
      worker.setRotation(facing.yaw(), facing.pitch());
      worker.swingMainHand();
    }
    if (elapsed >= WORK_TICKS) {
      progress.remove(npc);
      if (!finish(npc, job, chunk, worker)) retryAfter.put(npc, tick + RETRY_TICKS);
      return Optional.empty();
    }
    progress.put(npc, new Progress(tick, elapsed, standingPoint));
    return Optional.of(standingPoint);
  }

  private Spot workingPosition(String npc, int elapsed, Job job, LivingEntity worker) {
    if (elapsed != 0) return Objects.requireNonNull(progress.get(npc)).standingPoint();
    var eyes = Mannequins.position(worker.getEyeLocation());
    var facing = Rotation.looking(eyes, job.anchor().center());
    return new Spot(job.station().world(), Mannequins.position(worker.getLocation()), facing);
  }

  private int uninterruptedWorkTicks(String npc, long tick) {
    var prior = progress.get(npc);
    return prior != null && prior.tick() == tick - 1 ? prior.elapsed() + 1 : 0;
  }

  private boolean finish(String npc, Job job, Chunk chunk, LivingEntity worker) {
    if (!canWork(job, chunk, worker)) return false;
    var day = AmbientDirector.worldDay(chunk.getWorld().getFullTime());
    var edits =
        job.resources().stream()
            .map(resource ->
                new ProfessionRecovery.Edit(resource.cell(), resource.original(), worked))
            .toList();
    recovery.record(chunk, npc, day, edits);
    for (var edit : edits.reversed()) {
      var block = ProfessionRecovery.block(chunk, edit.cell());
      block.setBlockData(worked, false);
    }
    context
        .logger()
        .info("{} worked {} Spawn resource blocks on world day {}", npc, edits.size(), day);
    return true;
  }

  private boolean canWork(Job job, Chunk chunk, LivingEntity worker) {
    return canReach(worker, ProfessionRecovery.block(chunk, job.anchor()))
        && job.resources().stream()
            .allMatch(resource -> {
              var block = ProfessionRecovery.block(chunk, resource.cell());
              return block.getBlockData().equals(resource.original())
                  && protection.mayWorkSpawnResource(block.getLocation())
                  && !ProfessionRecovery.occupied(block)
                  && neighborsDry(block);
            });
  }

  private static boolean canReach(LivingEntity worker, Block target) {
    var eyes = worker.getEyeLocation();
    var to = target.getLocation().add(0.5, 0.5, 0.5).subtract(eyes).toVector();
    var length = to.length();
    if (length == 0 || length > 4.5) return false;
    var hit = target.getWorld().rayTraceBlocks(eyes, to, length, FluidCollisionMode.NEVER, false);
    return hit != null && target.equals(hit.getHitBlock());
  }

  private static boolean neighborsDry(Block block) {
    return NEIGHBORS.stream()
        .allMatch(face -> {
          var world = block.getWorld();
          var x = block.getX() + face.getModX();
          var y = block.getY() + face.getModY();
          var z = block.getZ() + face.getModZ();
          if (y < world.getMinHeight() || y >= world.getMaxHeight()) return true;
          return world.isChunkLoaded(Math.floorDiv(x, 16), Math.floorDiv(z, 16))
              && dry(world.getBlockAt(x, y, z));
        });
  }

  private static boolean dry(Block block) {
    return !block.isLiquid()
        && !(block.getBlockData() instanceof Waterlogged waterlogged
            && waterlogged.isWaterlogged());
  }
}
