package com.shepherdjerred.thestorm.snd.adapter.db;

import static com.shepherdjerred.thestorm.snd.adapter.db.generated.Tables.SND_SNAPSHOTS;
import static com.shepherdjerred.thestorm.snd.adapter.db.generated.Tables.SND_SNAPSHOT_EFFECTS;
import static java.util.stream.Collectors.groupingBy;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.core.snapshot.EffectRecord;
import com.shepherdjerred.thestorm.core.snapshot.Experience;
import com.shepherdjerred.thestorm.core.snapshot.ItemData;
import com.shepherdjerred.thestorm.core.snapshot.Position;
import com.shepherdjerred.thestorm.core.snapshot.Snapshot;
import com.shepherdjerred.thestorm.core.snapshot.SnapshotOwnership;
import com.shepherdjerred.thestorm.core.snapshot.SnapshotStore;
import com.shepherdjerred.thestorm.core.snapshot.Vitals;
import com.shepherdjerred.thestorm.snd.adapter.db.generated.tables.records.SndSnapshotEffectsRecord;
import com.shepherdjerred.thestorm.snd.adapter.db.generated.tables.records.SndSnapshotsRecord;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/** {@link SnapshotStore} over {@code snd_snapshots} and {@code snd_snapshot_effects}. */
public final class JooqSnapshotStore implements SnapshotStore {

  private final StormDatabase database;

  public JooqSnapshotStore(StormDatabase database) {
    this.database = database;
  }

  @Override
  public CompletableFuture<Void> save(Snapshot snapshot) {
    return SnapshotOwnership.save(
        database,
        snapshot,
        "snd",
        dsl -> {
          var player = snapshot.player().toString();
          dsl.deleteFrom(SND_SNAPSHOTS).where(SND_SNAPSHOTS.PLAYER.eq(player)).execute();
          var position = snapshot.position();
          var vitals = snapshot.vitals();
          var experience = snapshot.experience();
          dsl.insertInto(SND_SNAPSHOTS)
              .set(SND_SNAPSHOTS.PLAYER, player)
              .set(SND_SNAPSHOTS.SCOPE, snapshot.scope())
              .set(SND_SNAPSHOTS.WORLD, position.world())
              .set(SND_SNAPSHOTS.X, position.x())
              .set(SND_SNAPSHOTS.Y, position.y())
              .set(SND_SNAPSHOTS.Z, position.z())
              .set(SND_SNAPSHOTS.YAW, (double) position.yaw())
              .set(SND_SNAPSHOTS.PITCH, (double) position.pitch())
              .set(SND_SNAPSHOTS.HEALTH, vitals.health())
              .set(SND_SNAPSHOTS.FOOD, vitals.food())
              .set(SND_SNAPSHOTS.SATURATION, (double) vitals.saturation())
              .set(SND_SNAPSHOTS.EXHAUSTION, (double) vitals.exhaustion())
              .set(SND_SNAPSHOTS.GAME_MODE, vitals.gameMode())
              .set(SND_SNAPSHOTS.ALLOW_FLIGHT, vitals.allowFlight())
              .set(SND_SNAPSHOTS.FLYING, vitals.flying())
              .set(SND_SNAPSHOTS.FLY_SPEED, vitals.flySpeed())
              .set(SND_SNAPSHOTS.MAXIMUM_NO_DAMAGE_TICKS, vitals.maximumNoDamageTicks())
              .set(SND_SNAPSHOTS.VITALS_VERSION, vitals.formatVersion())
              .set(SND_SNAPSHOTS.LEVEL, experience.level())
              .set(SND_SNAPSHOTS.PROGRESS, (double) experience.progress())
              .set(SND_SNAPSHOTS.TOTAL_EXPERIENCE, experience.total())
              .set(SND_SNAPSHOTS.INVENTORY, snapshot.inventory().bytes())
              .set(SND_SNAPSHOTS.SURVIVAL_STATE, snapshot.state())
              .set(SND_SNAPSHOTS.TAKEN_AT, snapshot.takenAt().toEpochMilli())
              .execute();
          var effects = snapshot.effects();
          for (var i = 0; i < effects.size(); i++) {
            var effect = effects.get(i);
            dsl.insertInto(SND_SNAPSHOT_EFFECTS)
                .set(SND_SNAPSHOT_EFFECTS.PLAYER, player)
                .set(SND_SNAPSHOT_EFFECTS.POSITION, i)
                .set(SND_SNAPSHOT_EFFECTS.EFFECT, effect.type())
                .set(SND_SNAPSHOT_EFFECTS.AMPLIFIER, effect.amplifier())
                .set(SND_SNAPSHOT_EFFECTS.DURATION, effect.duration())
                .set(SND_SNAPSHOT_EFFECTS.AMBIENT, effect.ambient())
                .set(SND_SNAPSHOT_EFFECTS.PARTICLES, effect.particles())
                .set(SND_SNAPSHOT_EFFECTS.ICON, effect.icon())
                .execute();
          }
        });
  }

  @Override
  public CompletableFuture<Boolean> markRestored(UUID player, Instant at) {
    return database.write(dsl -> {
      var marked =
          dsl.update(SND_SNAPSHOTS)
                  .set(SND_SNAPSHOTS.RESTORED_AT, at.toEpochMilli())
                  .where(SND_SNAPSHOTS.PLAYER.eq(player.toString()))
                  .and(SND_SNAPSHOTS.RESTORED_AT.isNull())
                  .execute()
              > 0;
      if (marked) SnapshotOwnership.release(dsl, player.toString(), "snd");
      return marked;
    });
  }

  @Override
  public CompletableFuture<Void> deleteRestored(UUID player) {
    return Writes.done(
        database.write(dsl ->
            dsl.deleteFrom(SND_SNAPSHOTS)
                .where(SND_SNAPSHOTS.PLAYER.eq(player.toString()))
                .and(SND_SNAPSHOTS.RESTORED_AT.isNotNull())
                .execute()));
  }

  @Override
  public CompletableFuture<List<Snapshot>> loadAll() {
    return database.read(dsl -> {
      Map<String, List<SndSnapshotEffectsRecord>> effects =
          dsl
              .selectFrom(SND_SNAPSHOT_EFFECTS)
              .orderBy(SND_SNAPSHOT_EFFECTS.PLAYER, SND_SNAPSHOT_EFFECTS.POSITION)
              .fetch()
              .stream()
              .collect(groupingBy(SndSnapshotEffectsRecord::getPlayer));
      return dsl
          .selectFrom(SND_SNAPSHOTS)
          .where(SND_SNAPSHOTS.RESTORED_AT.isNull())
          .orderBy(SND_SNAPSHOTS.TAKEN_AT)
          .fetch()
          .stream()
          .map(row -> toSnapshot(row, effects.getOrDefault(row.getPlayer(), List.of())))
          .toList();
    });
  }

  private static Snapshot toSnapshot(
      SndSnapshotsRecord row, List<SndSnapshotEffectsRecord> effects) {
    var survivalLocation =
        new Position(
            row.getWorld(),
            row.getX(),
            row.getY(),
            row.getZ(),
            row.getYaw().floatValue(),
            row.getPitch().floatValue());
    var vitals =
        new Vitals(
            new Vitals.Condition(
                row.getHealth(),
                row.getFood(),
                row.getSaturation().floatValue(),
                row.getExhaustion().floatValue()),
            row.getGameMode(),
            new Vitals.Flight(
                row.getAllowFlight(), row.getFlying(), row.getFlySpeed().floatValue()),
            row.getMaximumNoDamageTicks(),
            row.getVitalsVersion());
    var potions = effects.stream().map(JooqSnapshotStore::toEffect).toList();
    return new Snapshot(
        UUID.fromString(row.getPlayer()),
        row.getScope(),
        survivalLocation,
        vitals,
        new Experience(row.getLevel(), row.getProgress().floatValue(), row.getTotalExperience()),
        ItemData.of(row.getInventory()),
        potions,
        Instant.ofEpochMilli(row.getTakenAt()),
        row.getSurvivalState());
  }

  private static EffectRecord toEffect(SndSnapshotEffectsRecord row) {
    return new EffectRecord(
        row.getEffect(),
        row.getAmplifier(),
        row.getDuration(),
        row.getAmbient(),
        row.getParticles(),
        row.getIcon());
  }
}
