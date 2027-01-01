package com.shepherdjerred.thestorm.core.world;

import static org.jooq.impl.DSL.field;
import static org.jooq.impl.DSL.table;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import java.util.concurrent.CompletableFuture;
import org.jooq.DSLContext;
import org.jooq.Field;
import org.jooq.Record;
import org.jooq.Table;

/**
 * Clears what a module saved about a world that has been replaced, once for each replacement. A
 * migration runs once ever, but a world can be replaced again.
 */
public final class ReplacedWorldData {
  private static final Table<Record> GENERATIONS = table("core_world_generation");
  private static final Field<String> OWNER = field("owner", String.class);
  private static final Field<String> WORLD = field("world", String.class);
  private static final Field<String> GENERATION = field("generation", String.class);

  /** One module's stored data about worlds. */
  @FunctionalInterface
  public interface Data {
    /** Deletes the rows about the world named {@code world}, and returns how many there were. */
    int clear(DSLContext sql, String world);
  }

  private final StormDatabase database;
  private final GeneratedWorlds worlds;

  public ReplacedWorldData(StormDatabase database, GeneratedWorlds worlds) {
    this.database = database;
    this.worlds = worlds;
  }

  /**
   * Clears {@code data} as {@link #clear(String, Data)} does, and logs how many rows went. Nothing
   * about the rows is logged, because they say where players live. A failure is logged and tried
   * again at the next start.
   */
  public static void clear(ModuleContext context, String owner, Data data) {
    var worlds = GeneratedWorlds.from(context.services());
    var _ =
        new ReplacedWorldData(context.database(), worlds)
            .clear(owner, data)
            .whenComplete((cleared, failure) -> {
              if (failure != null) {
                context
                    .logger()
                    .error(
                        "{} could not clear what it saved about a replaced world", owner, failure);
              } else if (cleared > 0) {
                context
                    .logger()
                    .info("{} cleared {} rows about a world that was replaced", owner, cleared);
              }
            });
  }

  /**
   * Clears {@code data} for every loaded world that changed since {@code owner} last asked. The
   * clearing and the note of it commit together. Reads and writes requested after this call see the
   * result.
   *
   * @return how many rows were cleared
   */
  public CompletableFuture<Integer> clear(String owner, Data data) {
    var loaded = worlds.loaded();
    return database.write(sql ->
        loaded.entrySet().stream()
            .mapToInt(world -> clear(sql, new Key(owner, world.getKey()), world.getValue(), data))
            .sum());
  }

  private record Key(String owner, String world) {}

  private static int clear(
      DSLContext sql, Key key, GeneratedWorlds.Generation generation, Data data) {
    var row = OWNER.eq(key.owner()).and(WORLD.eq(key.world()));
    var recorded = sql.select(GENERATION).from(GENERATIONS).where(row).fetchOptional(GENERATION);
    if (recorded.filter(generation.id()::equals).isPresent()) {
      return 0;
    }
    // Before the first note, only the original world can be the one the rows are about.
    var cleared = recorded.isEmpty() && generation.original() ? 0 : data.clear(sql, key.world());
    sql.insertInto(GENERATIONS, OWNER, WORLD, GENERATION)
        .values(key.owner(), key.world(), generation.id())
        .onConflict(OWNER, WORLD)
        .doUpdate()
        .set(GENERATION, generation.id())
        .execute();
    return cleared;
  }
}
