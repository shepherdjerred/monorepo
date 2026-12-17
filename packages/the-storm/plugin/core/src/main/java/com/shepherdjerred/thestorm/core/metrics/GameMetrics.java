package com.shepherdjerred.thestorm.core.metrics;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.LongAdder;
import java.util.regex.Pattern;

/**
 * The plugin's registry of monotonically increasing counters, published as a core service. Any
 * module registers a counter once and increments it from any thread; the stats module renders every
 * registered counter on its Prometheus endpoint. Names follow Prometheus conventions: {@code
 * thestorm_} prefix, {@code _total} suffix, lower snake case. Label values must come from bounded
 * sets (enums, world buckets), never from player input.
 */
public final class GameMetrics {

  private static final Pattern NAME = Pattern.compile("thestorm_[a-z0-9_]+_total");
  private static final Pattern LABEL = Pattern.compile("[a-z][a-z0-9_]*");

  private final Map<String, Counter> counters = new ConcurrentHashMap<>();

  /**
   * The counter called {@code name}, registering it on first use. Registering the same name again
   * returns the same counter; a different help text or label set is a wiring bug and throws.
   */
  public Counter counter(String name, String help, List<String> labelNames) {
    if (!NAME.matcher(name).matches()) {
      throw new IllegalArgumentException("counter name must match " + NAME + ": " + name);
    }
    for (var label : labelNames) {
      if (!LABEL.matcher(label).matches() || "le".equals(label)) {
        throw new IllegalArgumentException("invalid label name " + label + " on " + name);
      }
    }
    var created = new Counter(name, help, List.copyOf(labelNames));
    var existing = counters.putIfAbsent(name, created);
    if (existing == null) {
      return created;
    }
    if (!existing.help().equals(help) || !existing.labelNames().equals(labelNames)) {
      throw new IllegalStateException("counter " + name + " registered twice with another shape");
    }
    return existing;
  }

  /** Every registered counter, sorted by name. */
  public List<Counter> counters() {
    var all = new ArrayList<>(counters.values());
    all.sort(Comparator.comparing(Counter::name));
    return List.copyOf(all);
  }

  /** One named counter with a fixed label set; each distinct label-value tuple is a series. */
  public static final class Counter {

    private final String name;
    private final String help;
    private final List<String> labelNames;
    private final Map<List<String>, LongAdder> series = new ConcurrentHashMap<>();

    private Counter(String name, String help, List<String> labelNames) {
      this.name = name;
      this.help = help;
      this.labelNames = labelNames;
    }

    public String name() {
      return name;
    }

    public String help() {
      return help;
    }

    public List<String> labelNames() {
      return labelNames;
    }

    /** Adds one to the series named by {@code labelValues}, in {@link #labelNames()} order. */
    public void increment(String... labelValues) {
      add(1L, labelValues);
    }

    /** Adds {@code amount} (at least zero) to the series named by {@code labelValues}. */
    public void add(long amount, String... labelValues) {
      if (amount < 0L) {
        throw new IllegalArgumentException("counter " + name + " cannot decrease");
      }
      if (labelValues.length != labelNames.size()) {
        throw new IllegalArgumentException(
            "counter " + name + " takes labels " + labelNames + ", got " + labelValues.length);
      }
      series.computeIfAbsent(List.of(labelValues), ignored -> new LongAdder()).add(amount);
    }

    /**
     * A point-in-time copy of every series, keyed by label values in {@link #labelNames()} order.
     */
    public Map<List<String>, Long> values() {
      var copy = new java.util.HashMap<List<String>, Long>();
      series.forEach((labels, adder) -> copy.put(labels, adder.sum()));
      return Map.copyOf(copy);
    }
  }
}
