package com.shepherdjerred.thestorm.war.lab;

import com.shepherdjerred.thestorm.war.domain.Gear;
import java.io.IOException;
import java.io.PrintStream;
import java.lang.management.ManagementFactory;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.EnumMap;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.concurrent.Callable;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.stream.LongStream;

/**
 * {@code gradle :war:lab --args="stage3 --seeds 20"}: runs every course the plan sets bars for and
 * prints how the bots did against each.
 */
final class StageThree {

  static final String NAME = "stage3";

  private static final int MAX_THREADS = 4;
  private static final Set<String> KNOWN =
      Set.of("seeds", "wars", "from", "threads", "only", "town", "replay");

  /** The wars some bars are about. */
  private static final List<String> WARS = List.of("drill", "battle");

  private final Map<String, String> options;
  private final PrintStream out;

  private StageThree(Map<String, String> options, PrintStream out) {
    this.options = options;
    this.out = out;
  }

  /**
   * Runs with {@code words} after the name: {@code --seeds} for each course, {@code --wars} for
   * each of the slow ones, {@code --only walk,pit} for some of them.
   */
  static void run(List<String> words, PrintStream out) throws Exception {
    var options = new HashMap<String, String>();
    for (var n = 0; n < words.size(); n += 2) {
      var name = words.get(n).replaceFirst("^--", "");
      if (!KNOWN.contains(name) || n + 1 == words.size()) {
        throw new IllegalArgumentException("usage: stage3 [--option value]..., of " + KNOWN);
      }
      options.put(name, words.get(n + 1));
    }
    new StageThree(options, out).run();
  }

  private int number(String name, int otherwise) {
    return Optional.ofNullable(options.get(name)).map(Integer::parseInt).orElse(otherwise);
  }

  private List<String> wanted() {
    var all = new ArrayList<>(Arrays.stream(Trial.values()).map(Trial::key).toList());
    all.addAll(WARS);
    var only = options.get("only");
    if (only == null) return all;
    var wanted = List.of(only.split(",", -1));
    if (!all.containsAll(wanted)) throw new IllegalArgumentException("only these: " + all);
    return wanted;
  }

  private void run() throws Exception {
    var wanted = wanted();
    var ground =
        WarLab.Ground.of(Town.named(options.getOrDefault("town", "flat")), LabMain.SHIPPED);
    var seeds = number("seeds", 1);
    var trials = new EnumMap<Trial, List<TrialRun.Result>>(Trial.class);
    var wars = new LinkedHashMap<String, List<Bars.Fought>>();
    try (var pool =
        Executors.newFixedThreadPool(Math.clamp(number("threads", 2), 1, MAX_THREADS))) {
      for (var trial : Trial.values()) {
        if (!wanted.contains(trial.key())) continue;
        var results = each(pool, seeds, seed -> trial(ground, trial, seed));
        results.forEach(result -> print(trial, result));
        trials.put(trial, results);
      }
      for (var war : WARS) {
        if (!wanted.contains(war)) continue;
        var fights = each(pool, number("wars", seeds), seed -> fight(ground, war, seed));
        fights.forEach(fought -> print(war, fought));
        wars.put(war, fights);
      }
    }
    out.print(Bar.table(Bars.judge(new Bars.Findings(trials, wars))));
  }

  /** Something done once for a seed. */
  @FunctionalInterface
  private interface Seeded<T> {
    T run(long seed) throws Exception;
  }

  private <T> List<T> each(ExecutorService pool, int seeds, Seeded<T> task)
      throws InterruptedException, ExecutionException {
    var first = number("from", 1);
    var running =
        LongStream.range(first, (long) first + seeds)
            .mapToObj(seed -> pool.submit((Callable<T>) () -> task.run(seed)))
            .toList();
    var results = new ArrayList<T>();
    for (var run : running) results.add(run.get());
    return List.copyOf(results);
  }

  private TrialRun.Result trial(WarLab.Ground ground, Trial trial, long seed) throws IOException {
    var run = new TrialRun(ground, trial, seed);
    var result = run.run();
    var directory = options.get("replay");
    if (directory != null) {
      var scores = new LinkedHashMap<String, Object>();
      scores.put("Through", result.trips().size() + " of " + trial.squad());
      scores.put("Stuck (s)", result.trouble().stuck());
      var json = run.replay().json(scores);
      var into = Files.createDirectories(Path.of(directory));
      var template = Files.readString(LabMain.VIEWER);
      Files.writeString(
          into.resolve(trial.key() + "-" + seed + ".html"), Replay.html(template, json));
    }
    return result;
  }

  /** Counts processor time, which a busy machine does not add to. */
  private static Bars.Fought fight(WarLab.Ground ground, String war, long seed) {
    var threads = ManagementFactory.getThreadMXBean();
    var before = threads.getCurrentThreadCpuTime();
    var fight = new WarLab.Fight(Course.named(war), Gear.IRON, Double.POSITIVE_INFINITY);
    var card = WarLab.run(ground, fight, seed).card();
    var used = (threads.getCurrentThreadCpuTime() - before) / 1e9;
    var thinking =
        used * card.pace().thinking().toNanos() / Math.max(1, card.pace().all().toNanos());
    return new Bars.Fought(card, thinking / card.losses().toil().alive());
  }

  private void print(Trial trial, TrialRun.Result result) {
    var toil = result.trouble().toil();
    out.printf(
        Locale.ROOT,
        "%s, seed %d: %d of %d through, stuck %.1f s, %d rescues, %d dug, %d built, %d needless%n",
        trial.key(),
        result.seed(),
        result.trips().size(),
        trial.squad(),
        result.trouble().stuck(),
        result.trouble().rescues(),
        toil.dug(),
        toil.built(),
        toil.needless());
    for (var trip : result.trips()) {
      out.printf(Locale.ROOT, "    %.1f blocks in %.2f s", trip.blocks(), trip.seconds());
      trip.best()
          .ifPresent(best ->
              out.printf(Locale.ROOT, "; at best %.1f in %.2f s", best.blocks(), best.seconds()));
      out.println();
    }
  }

  private void print(String war, Bars.Fought fought) {
    out.printf(
        Locale.ROOT,
        "%s: %s, %.4f cores an automaton%n",
        war,
        fought.card().scores(),
        fought.cores());
  }
}
