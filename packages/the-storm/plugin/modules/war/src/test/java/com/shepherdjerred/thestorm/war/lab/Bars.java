package com.shepherdjerred.thestorm.war.lab;

import com.shepherdjerred.thestorm.sndbots.domain.map.Footways;
import com.shepherdjerred.thestorm.war.domain.War;
import com.shepherdjerred.thestorm.war.lab.Bar.Spread;
import com.shepherdjerred.thestorm.war.lab.Bar.Verdict;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.function.ToDoubleFunction;

/**
 * Holds what was measured against the plan's bars for finding the way. Each bar is the plan's own;
 * a number that misses is the answer, not a reason to change one.
 */
final class Bars {

  private static final double SHARE_STUCK = 0.005;
  private static final int CROWD = 80;

  /**
   * A war that was fought.
   *
   * @param cores how many worker cores the thinking took, for each automaton alive
   */
  record Fought(Scorecard card, double cores) {}

  /** Everything that was run; a course that was not has no entry. */
  record Findings(Map<Trial, List<TrialRun.Result>> trials, Map<String, List<Fought>> wars) {

    List<TrialRun.Result> of(Trial trial) {
      return trials.getOrDefault(trial, List.of());
    }

    List<Fought> of(String course) {
      return wars.getOrDefault(course, List.of());
    }
  }

  private final Findings findings;
  private final List<Bar> bars = new ArrayList<>();

  private Bars(Findings findings) {
    this.findings = findings;
  }

  /** Every bar that something was run for. */
  static List<Bar> judge(Findings findings) {
    var bars = new Bars(findings);
    bars.drill();
    bars.walk();
    bars.cratered();
    bars.stuck();
    bars.cost();
    bars.through(Trial.PIT, 10, "Out of a pit 3 deep");
    bars.walled();
    bars.through(Trial.TRENCH, 20, "Across a trench 4 wide");
    bars.river();
    bars.lastResort();
    return List.copyOf(bars.bars);
  }

  private void add(String measure, String wanted, String measured, Verdict verdict) {
    bars.add(new Bar(measure, wanted, measured, verdict));
  }

  private void drill() {
    var drills = findings.of("drill");
    if (drills.isEmpty()) return;
    var won = drills.stream().map(Fought::card).filter(Bars::conquered).toList();
    var took = new Spread(won.stream().map(card -> card.outcome().seconds()).toList());
    add(
        "Drill: 22 chunks, nobody defending",
        "at most 120 s",
        String.format(
            Locale.ROOT, "%d of %d won; %s", won.size(), drills.size(), took.say("%.0f s")),
        Verdict.of(won.size() == drills.size() && took.worst() <= 120));
  }

  private static boolean conquered(Scorecard card) {
    return card.outcome().ending() == War.Ending.CONQUERED;
  }

  /**
   * Who got there, as {@code 19 of 20 took up their positions}: not "arrived", as it was while that
   * took standing still as well ({@link Site}).
   */
  private static String arrived(Trial trial, List<TrialRun.Result> runs) {
    return String.format(
        Locale.ROOT,
        "%d of %d took up their positions",
        runs.stream().filter(run -> all(trial, run)).count(),
        runs.size());
  }

  private static boolean all(Trial trial, TrialRun.Result run) {
    return run.trips().size() == trial.squad();
  }

  private static boolean all(Trial trial, List<TrialRun.Result> runs) {
    return runs.stream().allMatch(run -> all(trial, run));
  }

  private void walk() {
    var runs = findings.of(Trial.WALK);
    if (runs.isEmpty()) return;
    var all = all(Trial.WALK, runs);
    var arrived = arrived(Trial.WALK, runs);
    var length = ratios(runs, TrialRun.Trip::blocks, Footways.Best::blocks);
    add(
        "Route length over the shortest, intact ground",
        "median at most 1.05, worst at most 1.15",
        arrived + "; " + length.say("%.3f"),
        Verdict.of(all && length.median() <= 1.05 && length.worst() <= 1.15));
    var time = ratios(runs, TrialRun.Trip::seconds, Footways.Best::seconds);
    add(
        "Travel time over a perfect sprint, intact ground",
        "median at most 1.10",
        arrived + "; " + time.say("%.3f"),
        Verdict.of(all && time.median() <= 1.1));
  }

  private static Spread ratios(
      List<TrialRun.Result> runs,
      ToDoubleFunction<TrialRun.Trip> done,
      ToDoubleFunction<Footways.Best> best) {
    return new Spread(
        runs.stream()
            .flatMap(run -> run.trips().stream())
            .flatMap(trip ->
                trip.best().stream()
                    .map(ideal -> done.applyAsDouble(trip) / best.applyAsDouble(ideal)))
            .toList());
  }

  private void cratered() {
    var runs = findings.of(Trial.CRATERED);
    if (runs.isEmpty()) return;
    var times =
        new Spread(
            runs.stream().filter(run -> all(Trial.CRATERED, run)).map(Bars::slowest).toList());
    var length = ratios(runs, TrialRun.Trip::blocks, Footways.Best::blocks);
    add(
        "Squad's time over the best, ten craters",
        "median at most 1.20",
        String.format(
            Locale.ROOT,
            "%s; %s (route length %s)",
            arrived(Trial.CRATERED, runs),
            times.say("%.3f"),
            length.say("%.3f")),
        Verdict.of(all(Trial.CRATERED, runs) && times.median() <= 1.2));
  }

  /** When the last of a squad got there, over when the last could have. */
  private static double slowest(TrialRun.Result run) {
    var took = run.trips().stream().mapToDouble(TrialRun.Trip::seconds).max().orElseThrow();
    var best =
        run.trips().stream()
            .flatMap(trip -> trip.best().stream())
            .mapToDouble(Footways.Best::seconds)
            .max();
    return took / best.orElse(0);
  }

  /** The bar holds on every course, so that none can hide behind the others. */
  private void stuck() {
    var said = new ArrayList<String>();
    var rescues = 0;
    var passed = true;
    for (var course : findings.wars().entrySet()) {
      var cards = course.getValue().stream().map(Fought::card).toList();
      var alive = cards.stream().mapToDouble(card -> card.losses().toil().alive()).sum();
      var stuck = cards.stream().mapToDouble(card -> card.stuckShare() * alive(card)).sum() / alive;
      rescues += cards.stream().mapToInt(card -> card.bots().trouble().rescued().size()).sum();
      said.add(String.format(Locale.ROOT, "%s %.2f%%", course.getKey(), 100 * stuck));
      passed &= stuck < SHARE_STUCK;
    }
    for (var course : findings.trials().entrySet()) {
      var troubles = course.getValue().stream().map(TrialRun.Result::trouble).toList();
      var alive = troubles.stream().mapToDouble(trouble -> trouble.toil().alive()).sum();
      var stuck = troubles.stream().mapToDouble(TrialRun.Trouble::stuck).sum() / alive;
      rescues += troubles.stream().mapToInt(TrialRun.Trouble::rescues).sum();
      said.add(String.format(Locale.ROOT, "%s %.2f%%", course.getKey().key(), 100 * stuck));
      passed &= stuck < SHARE_STUCK;
    }
    add(
        "Time stuck, and teleport rescues",
        "under 0.5% on every course, and none",
        String.join(", ", said) + "; " + rescues + " rescues",
        Verdict.of(passed && rescues == 0));
  }

  private static double alive(Scorecard card) {
    return card.losses().toil().alive();
  }

  private void cost() {
    add(
        "Server tick cost, 40 automatons",
        "at most 8 ms at p95",
        "not measured: it takes a real server",
        Verdict.OPEN);
    var battles = findings.of("battle");
    if (battles.isEmpty()) return;
    var cores = new Spread(battles.stream().map(battle -> battle.cores() * CROWD).toList());
    var alive =
        battles.stream()
            .map(Fought::card)
            .mapToDouble(card -> alive(card) / card.outcome().seconds())
            .average()
            .orElseThrow();
    add(
        "Thinking cost, 80 automatons",
        "under 2 worker cores for finding the way",
        String.format(
            Locale.ROOT,
            "%s, for all their thinking; scaled up from %.0f alive",
            cores.say("%.2f"),
            alive),
        // All of it being cheap enough settles it; a part of too much may still be.
        cores.worst() < 2 ? Verdict.PASS : Verdict.OPEN);
  }

  private void through(Trial trial, double seconds, String measure) {
    var runs = findings.of(trial);
    if (runs.isEmpty()) return;
    var took = times(runs);
    add(
        measure,
        String.format(Locale.ROOT, "at most %.0f s", seconds),
        through(trial, runs) + "; " + took.say("%.1f s"),
        Verdict.of(all(trial, runs) && took.worst() <= seconds));
  }

  private static String through(Trial trial, List<TrialRun.Result> runs) {
    var all = runs.stream().filter(run -> all(trial, run)).count();
    return String.format(Locale.ROOT, "%d of %d through in %d s", all, runs.size(), trial.limit());
  }

  private static Spread times(List<TrialRun.Result> runs) {
    return new Spread(
        runs.stream().flatMap(run -> run.trips().stream()).map(TrialRun.Trip::seconds).toList());
  }

  private void walled() {
    var runs = findings.of(Trial.WALLED);
    if (runs.isEmpty()) return;
    var mining = runs.getFirst().quarrying();
    through(
        Trial.WALLED,
        mining + 5,
        String.format(Locale.ROOT, "Out of a stone cell (%.1f s of mining, plus 5)", mining));
  }

  private void river() {
    var runs = findings.of(Trial.RIVER);
    if (runs.isEmpty()) return;
    add(
        "Squad across a river 6 wide",
        "none in this stage; 45 s by a bridge in the next",
        through(Trial.RIVER, runs) + "; " + times(runs).say("%.1f s"),
        Verdict.OPEN);
  }

  private void lastResort() {
    var all = Toil.NONE;
    for (var war : findings.wars().values()) {
      for (var fought : war) all = all.plus(fought.card().losses().toil());
    }
    for (var runs : findings.trials().values()) {
      for (var run : runs) all = all.plus(run.trouble().toil());
    }
    var idle = all.dug() + all.built() == 0;
    add(
        "Blocks broken or placed with a way on foot",
        "0",
        String.format(
            Locale.ROOT,
            "%d, of %d broken and %d placed%s",
            all.needless(),
            all.dug(),
            all.built(),
            idle ? ": nobody dug, so it proves nothing" : ""),
        idle ? Verdict.OPEN : Verdict.of(all.needless() == 0));
  }
}
