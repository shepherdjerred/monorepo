package com.shepherdjerred.thestorm.stats.app.details;

import com.shepherdjerred.thestorm.stats.app.DetailsWire;
import java.time.Duration;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import java.util.function.Function;
import java.util.function.Supplier;

/**
 * One kind of detail event. {@code read} runs every {@code period}, not on the main thread, and
 * returns everything known now. Only rows that changed since they were last sent leave the server,
 * paged into events. An empty list sends nothing.
 */
public record DetailStream<R>(
    String type, Duration period, Supplier<CompletableFuture<List<Row<R>>>> read, Pages<R> pages) {

  /** Builds events of up to {@code size} rows. */
  public record Pages<R>(int size, Function<List<R>, DetailsWire.Body> event) {}

  /** {@code key} names the row across reads. A row about one player uses their UUID. */
  public record Row<R>(String key, R value) {}

  /** A stream whose rows are events of their own, such as a complete set or one result. */
  static <B extends DetailsWire.Body> DetailStream<B> whole(
      String type, Duration period, Supplier<CompletableFuture<List<Row<B>>>> read) {
    return new DetailStream<>(type, period, read, new Pages<>(1, List::getFirst));
  }

  /** For a stream nothing collects yet. */
  static <R> CompletableFuture<List<Row<R>>> notCollected() {
    return CompletableFuture.completedFuture(List.of());
  }
}
