package com.shepherdjerred.thestorm.core.snapshot;

import static org.jooq.impl.DSL.field;
import static org.jooq.impl.DSL.table;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import org.jooq.DSLContext;
import org.jooq.Field;
import org.jooq.Record;
import org.jooq.Table;

/**
 * {@link SnapshotStore} over a module's own two tables, {@code <module>_snapshots} and {@code
 * <module>_snapshot_effects}. The module's migration makes them; deleting a snapshot must delete
 * its effects.
 */
public final class SqlSnapshotStore implements SnapshotStore {

  private static final Field<String> PLAYER = field("player", String.class);
  private static final Field<String> SCOPE = field("scope", String.class);
  private static final Field<String> WORLD = field("world", String.class);
  private static final Field<Double> X = field("x", Double.class);
  private static final Field<Double> Y = field("y", Double.class);
  private static final Field<Double> Z = field("z", Double.class);
  private static final Field<Float> YAW = field("yaw", Float.class);
  private static final Field<Float> PITCH = field("pitch", Float.class);
  private static final Field<Double> HEALTH = field("health", Double.class);
  private static final Field<Integer> FOOD = field("food", Integer.class);
  private static final Field<Float> SATURATION = field("saturation", Float.class);
  private static final Field<Float> EXHAUSTION = field("exhaustion", Float.class);
  private static final Field<String> GAME_MODE = field("game_mode", String.class);
  private static final Field<Boolean> ALLOW_FLIGHT = field("allow_flight", Boolean.class);
  private static final Field<Boolean> FLYING = field("flying", Boolean.class);
  private static final Field<Float> FLY_SPEED = field("fly_speed", Float.class);
  private static final Field<Integer> NO_DAMAGE = field("maximum_no_damage_ticks", Integer.class);
  private static final Field<Integer> VERSION = field("vitals_version", Integer.class);
  private static final Field<Integer> LEVEL = field("level", Integer.class);
  private static final Field<Float> PROGRESS = field("progress", Float.class);
  private static final Field<Integer> EXPERIENCE = field("total_experience", Integer.class);
  private static final Field<byte[]> INVENTORY = field("inventory", byte[].class);
  private static final Field<Long> TAKEN_AT = field("taken_at", Long.class);
  private static final Field<Long> RESTORED_AT = field("restored_at", Long.class);

  /** Named one by one, so that each is read as its own type. */
  private static final List<Field<?>> COLUMNS =
      List.of(
          PLAYER,
          SCOPE,
          WORLD,
          X,
          Y,
          Z,
          YAW,
          PITCH,
          HEALTH,
          FOOD,
          SATURATION,
          EXHAUSTION,
          GAME_MODE,
          ALLOW_FLIGHT,
          FLYING,
          FLY_SPEED,
          NO_DAMAGE,
          VERSION,
          LEVEL,
          PROGRESS,
          EXPERIENCE,
          INVENTORY,
          TAKEN_AT);

  private static final Field<Integer> POSITION = field("position", Integer.class);
  private static final Field<String> EFFECT = field("effect", String.class);
  private static final Field<Integer> AMPLIFIER = field("amplifier", Integer.class);
  private static final Field<Integer> DURATION = field("duration", Integer.class);
  private static final Field<Boolean> AMBIENT = field("ambient", Boolean.class);
  private static final Field<Boolean> PARTICLES = field("particles", Boolean.class);
  private static final Field<Boolean> ICON = field("icon", Boolean.class);

  private final StormDatabase database;
  private final Table<Record> snapshots;
  private final Table<Record> effects;

  /**
   * @param module the prefix of the two tables' names
   */
  public SqlSnapshotStore(StormDatabase database, String module) {
    if (!module.matches("[a-z_]+")) {
      throw new IllegalArgumentException("not a module: " + module);
    }
    this.database = database;
    this.snapshots = table(module + "_snapshots");
    this.effects = table(module + "_snapshot_effects");
  }

  @Override
  public CompletableFuture<Void> save(Snapshot snapshot) {
    return database
        .write(dsl -> {
          dsl.deleteFrom(snapshots).where(PLAYER.eq(snapshot.player().toString())).execute();
          insert(dsl, snapshot);
          for (var place = 0; place < snapshot.effects().size(); place++) {
            insert(dsl, snapshot.player(), place, snapshot.effects().get(place));
          }
          return true;
        })
        .thenAccept(ignored -> {});
  }

  private void insert(DSLContext dsl, Snapshot snapshot) {
    var at = snapshot.position();
    var vitals = snapshot.vitals();
    var condition = vitals.condition();
    var flight = vitals.flight();
    var experience = snapshot.experience();
    dsl.insertInto(snapshots)
        .set(PLAYER, snapshot.player().toString())
        .set(SCOPE, snapshot.scope())
        .set(WORLD, at.world())
        .set(X, at.x())
        .set(Y, at.y())
        .set(Z, at.z())
        .set(YAW, at.yaw())
        .set(PITCH, at.pitch())
        .set(HEALTH, condition.health())
        .set(FOOD, condition.food())
        .set(SATURATION, condition.saturation())
        .set(EXHAUSTION, condition.exhaustion())
        .set(GAME_MODE, vitals.gameMode())
        .set(ALLOW_FLIGHT, flight.allowFlight())
        .set(FLYING, flight.flying())
        .set(FLY_SPEED, flight.flySpeed())
        .set(NO_DAMAGE, vitals.maximumNoDamageTicks())
        .set(VERSION, vitals.formatVersion())
        .set(LEVEL, experience.level())
        .set(PROGRESS, experience.progress())
        .set(EXPERIENCE, experience.total())
        .set(INVENTORY, snapshot.inventory().bytes())
        .set(TAKEN_AT, snapshot.takenAt().toEpochMilli())
        .execute();
  }

  private void insert(DSLContext dsl, UUID player, int place, EffectRecord effect) {
    dsl.insertInto(effects)
        .set(PLAYER, player.toString())
        .set(POSITION, place)
        .set(EFFECT, effect.type())
        .set(AMPLIFIER, effect.amplifier())
        .set(DURATION, effect.duration())
        .set(AMBIENT, effect.ambient())
        .set(PARTICLES, effect.particles())
        .set(ICON, effect.icon())
        .execute();
  }

  @Override
  public CompletableFuture<Boolean> markRestored(UUID player, Instant at) {
    return database.write(dsl ->
        dsl.update(snapshots)
                .set(RESTORED_AT, at.toEpochMilli())
                .where(PLAYER.eq(player.toString()), RESTORED_AT.isNull())
                .execute()
            > 0);
  }

  @Override
  public CompletableFuture<Void> deleteRestored(UUID player) {
    return database
        .write(dsl ->
            dsl.deleteFrom(snapshots)
                .where(PLAYER.eq(player.toString()), RESTORED_AT.isNotNull())
                .execute())
        .thenAccept(ignored -> {});
  }

  @Override
  public CompletableFuture<List<Snapshot>> loadAll() {
    return database.read(dsl -> {
      var loaded = new ArrayList<Snapshot>();
      for (var row :
          dsl.select(COLUMNS)
              .from(snapshots)
              .where(RESTORED_AT.isNull())
              .orderBy(TAKEN_AT)
              .fetch()) {
        loaded.add(snapshot(row, effects(dsl, row.get(PLAYER))));
      }
      return List.copyOf(loaded);
    });
  }

  private List<EffectRecord> effects(DSLContext dsl, String player) {
    return dsl.select(EFFECT, AMPLIFIER, DURATION, AMBIENT, PARTICLES, ICON)
        .from(effects)
        .where(PLAYER.eq(player))
        .orderBy(POSITION)
        .fetch(row ->
            new EffectRecord(
                row.get(EFFECT),
                row.get(AMPLIFIER),
                row.get(DURATION),
                row.get(AMBIENT),
                row.get(PARTICLES),
                row.get(ICON)));
  }

  private static Snapshot snapshot(Record row, List<EffectRecord> effects) {
    return new Snapshot(
        UUID.fromString(row.get(PLAYER)),
        row.get(SCOPE),
        new Position(
            row.get(WORLD), row.get(X), row.get(Y), row.get(Z), row.get(YAW), row.get(PITCH)),
        new Vitals(
            new Vitals.Condition(
                row.get(HEALTH), row.get(FOOD), row.get(SATURATION), row.get(EXHAUSTION)),
            row.get(GAME_MODE),
            new Vitals.Flight(row.get(ALLOW_FLIGHT), row.get(FLYING), row.get(FLY_SPEED)),
            row.get(NO_DAMAGE),
            row.get(VERSION)),
        new Experience(row.get(LEVEL), row.get(PROGRESS), row.get(EXPERIENCE)),
        ItemData.of(row.get(INVENTORY)),
        effects,
        Instant.ofEpochMilli(row.get(TAKEN_AT)));
  }
}
