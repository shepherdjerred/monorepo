package com.shepherdjerred.thestorm.core.hud;

import static org.jooq.impl.DSL.field;
import static org.jooq.impl.DSL.table;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.core.settings.SettingBinding;
import com.shepherdjerred.thestorm.core.settings.SettingsRegistry;
import com.shepherdjerred.thestorm.core.settings.domain.SettingValue;
import java.util.EnumSet;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.Executor;
import java.util.function.Consumer;
import java.util.function.Supplier;
import org.jooq.Field;
import org.jooq.Record;
import org.jooq.Table;
import org.jspecify.annotations.Nullable;

final class HudPreferences {
  enum Key {
    QUEST_SIDEBAR,
    COMBAT_BAR,
    BOSS_BARS,
    SOUNDS;

    String setting() {
      return "settings.hud." + name().toLowerCase(Locale.ROOT);
    }
  }

  private static final Table<Record> HIDDEN = table("core_hidden_hud");
  private static final Field<String> PLAYER = field("player", String.class);
  private static final Field<String> KEY = field("preference", String.class);

  private final StormDatabase database;
  private final Executor mainThread;
  private final Consumer<UUID> refresh;
  private Map<UUID, EnumSet<Key>> hidden = new HashMap<>();
  private @Nullable CompletableFuture<Void> loaded;
  private CompletableFuture<Void> writes = CompletableFuture.completedFuture(null);

  HudPreferences(StormDatabase database, Executor mainThread, Consumer<UUID> refresh) {
    this.database = database;
    this.mainThread = mainThread;
    this.refresh = refresh;
  }

  CompletableFuture<Void> load() {
    var pending = loaded;
    if (pending != null && !pending.isCompletedExceptionally()) return pending;
    var next =
        database
            .read(dsl -> dsl.select(PLAYER, KEY).from(HIDDEN).fetch())
            .thenAcceptAsync(
                rows -> {
                  var restored = new HashMap<UUID, EnumSet<Key>>();
                  for (var row : rows) {
                    var id = UUID.fromString(row.value1());
                    var key = Key.valueOf(row.value2());
                    restored.computeIfAbsent(id, ignored -> EnumSet.noneOf(Key.class)).add(key);
                  }
                  hidden = restored;
                  hidden.keySet().forEach(refresh);
                },
                mainThread);
    loaded = next;
    return next;
  }

  boolean enabled(UUID player, Key key) {
    var keys = hidden.get(player);
    return keys == null || !keys.contains(key);
  }

  void bind(SettingsRegistry registry) {
    for (var key : Key.values()) {
      registry.requireDefault(key.setting(), SettingValue.of(true));
      registry.bind(
          key.setting(),
          SettingBinding.of(
              player ->
                  afterWrites()
                      .thenComposeAsync(
                          ignored ->
                              SettingBinding.available(SettingValue.of(enabled(player, key))),
                          mainThread),
              (player, value) ->
                  save(player, key, SettingBinding.on(value))
                      .thenComposeAsync(ignored -> SettingBinding.saved(value), mainThread)));
    }
  }

  private CompletableFuture<Void> save(UUID player, Key key, boolean show) {
    return enqueue(() ->
        database
            .write(dsl -> {
              if (show) {
                dsl.deleteFrom(HIDDEN)
                    .where(PLAYER.eq(player.toString()).and(KEY.eq(key.name())))
                    .execute();
              } else {
                dsl.insertInto(HIDDEN, PLAYER, KEY)
                    .values(player.toString(), key.name())
                    .onConflictDoNothing()
                    .execute();
              }
              return null;
            })
            .thenAcceptAsync(ignored -> apply(player, key, show), mainThread));
  }

  CompletableFuture<Void> reset(UUID player) {
    return CompletableFuture.completedFuture(player)
        .thenComposeAsync(
            id ->
                enqueue(() ->
                    database
                        .write(
                            dsl -> dsl.deleteFrom(HIDDEN).where(PLAYER.eq(id.toString())).execute())
                        .thenAcceptAsync(
                            ignored -> {
                              hidden.remove(id);
                              refresh.accept(id);
                            },
                            mainThread)),
            mainThread);
  }

  private void apply(UUID player, Key key, boolean show) {
    if (show) {
      var keys = hidden.get(player);
      if (keys != null && keys.remove(key) && keys.isEmpty()) hidden.remove(player);
    } else {
      hidden.computeIfAbsent(player, ignored -> EnumSet.noneOf(Key.class)).add(key);
    }
    refresh.accept(player);
  }

  private CompletableFuture<Void> enqueue(Supplier<CompletableFuture<Void>> save) {
    var next = afterWrites().thenComposeAsync(ignored -> save.get(), mainThread);
    writes = next;
    return next;
  }

  private CompletableFuture<Void> afterWrites() {
    return writes
        .handle((ignored, failure) -> (Void) null)
        .thenComposeAsync(ignored -> load(), mainThread);
  }
}
