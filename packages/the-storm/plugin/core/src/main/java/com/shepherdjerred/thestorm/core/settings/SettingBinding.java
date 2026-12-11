package com.shepherdjerred.thestorm.core.settings;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.core.settings.domain.SettingState;
import com.shepherdjerred.thestorm.core.settings.domain.SettingValue;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.function.BiPredicate;

/**
 * How one module reads and changes one setting, through the same service its own commands use, so
 * both paths stay consistent. Called on the main thread; never blocks it. Storage work runs off it
 * and the returned future may complete on any thread: {@link SettingsRegistry} brings results back
 * to the main thread.
 */
public interface SettingBinding {

  /** The player's value, or why the setting does not apply to them now. */
  CompletableFuture<SettingState> read(UUID player);

  /**
   * Changes the player's value. The registry has already checked {@code value} against the
   * definition.
   *
   * @return the value now in effect, or a player-facing reason the change was refused
   */
  CompletableFuture<Result<SettingValue, String>> write(UUID player, SettingValue value);

  /** Whether to offer an enum choice to this player. The write still validates access. */
  default boolean offersChoice(UUID player, String choice) {
    return true;
  }

  /** Reads a value. */
  @FunctionalInterface
  interface Reader {
    CompletableFuture<SettingState> read(UUID player);
  }

  /** Writes a value. */
  @FunctionalInterface
  interface Writer {
    CompletableFuture<Result<SettingValue, String>> write(UUID player, SettingValue value);
  }

  /** A binding from a reader and a writer. */
  static SettingBinding of(Reader reader, Writer writer) {
    return of(reader, writer, (player, choice) -> true);
  }

  /** A binding whose enum choices depend on the player. */
  static SettingBinding of(Reader reader, Writer writer, BiPredicate<UUID, String> offersChoice) {
    return new SettingBinding() {
      @Override
      public CompletableFuture<SettingState> read(UUID player) {
        return reader.read(player);
      }

      @Override
      public CompletableFuture<Result<SettingValue, String>> write(
          UUID player, SettingValue value) {
        return writer.write(player, value);
      }

      @Override
      public boolean offersChoice(UUID player, String choice) {
        return offersChoice.test(player, choice);
      }
    };
  }

  /** The value of a bool setting a writer was given. */
  static boolean on(SettingValue value) {
    if (value instanceof SettingValue.Bool(var on)) {
      return on;
    }
    throw new IllegalArgumentException("not a bool setting value: " + value);
  }

  /** The choice id of an enum setting a writer was given. */
  static String choice(SettingValue value) {
    if (value instanceof SettingValue.Choice(var id)) {
      return id;
    }
    throw new IllegalArgumentException("not an enum setting value: " + value);
  }

  /** A completed read of a present value. */
  static CompletableFuture<SettingState> available(SettingValue value) {
    return CompletableFuture.completedFuture(new SettingState.Available(value));
  }

  /** A completed read of a setting that does not apply to the player now. */
  static CompletableFuture<SettingState> unavailable(String reason) {
    return CompletableFuture.completedFuture(new SettingState.Unavailable(reason));
  }

  /** A completed successful write. */
  static CompletableFuture<Result<SettingValue, String>> saved(SettingValue value) {
    return CompletableFuture.completedFuture(Result.ok(value));
  }

  /** A completed refused write. */
  static CompletableFuture<Result<SettingValue, String>> refused(String reason) {
    return CompletableFuture.completedFuture(Result.err(reason));
  }
}
