package com.shepherdjerred.thestorm.war.lab;

import com.shepherdjerred.thestorm.war.domain.Gear;
import com.shepherdjerred.thestorm.war.domain.Side;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.concurrent.Executors;
import java.util.stream.IntStream;

/**
 * {@code gradle :war:lab --args="<course> --seeds 8 --replay /tmp/replays"}: fights a course over
 * several seeds and prints how each went.
 */
public final class LabMain {

  private static final int MAX_THREADS = 4;

  /** The plugin's shipped data directory, from the module's own, where Gradle runs this. */
  static final Path SHIPPED = Path.of("../../../server/owned/plugins/TheStorm");

  /** The page replays are shown in. */
  static final Path VIEWER = Path.of("src/test/resources/lab/viewer.html");

  private LabMain() {}

  /** What was asked for on the command line. */
  private record Asked(String course, Map<String, String> options) {

    private static final Set<String> KNOWN =
        Set.of(
            "seeds",
            "from",
            "threads",
            "size",
            "gear",
            "replay",
            "template",
            "every",
            "aim",
            "radius",
            "town",
            "lone",
            "craters",
            "seconds");

    static Asked of(String[] words) {
      if (words.length % 2 == 0) {
        throw new IllegalArgumentException("usage: <course> [--option value]..., of " + KNOWN);
      }
      var options = new HashMap<String, String>();
      for (var n = 1; n < words.length; n += 2) {
        var name = words[n].startsWith("--") ? words[n].substring(2) : words[n];
        if (!KNOWN.contains(name)) {
          throw new IllegalArgumentException("no option " + words[n] + ", only " + KNOWN);
        }
        options.put(name, words[n + 1]);
      }
      return new Asked(words[0], options);
    }

    int number(String name, int otherwise) {
      return Optional.ofNullable(options.get(name)).map(Integer::parseInt).orElse(otherwise);
    }

    double decimal(String name, double otherwise) {
      return Optional.ofNullable(options.get(name)).map(Double::parseDouble).orElse(otherwise);
    }

    boolean yes(String name, boolean otherwise) {
      return switch (options.getOrDefault(name, otherwise ? "yes" : "no")) {
        case "yes" -> true;
        case "no" -> false;
        default -> throw new IllegalArgumentException(name + " is yes or no");
      };
    }

    Optional<Path> path(String name) {
      return Optional.ofNullable(options.get(name)).map(Path::of);
    }

    /** Who fights without squads: {@code attackers}, {@code defenders} or {@code both}. */
    Set<Side> lone() {
      var who = options.getOrDefault("lone", "nobody");
      return switch (who) {
        case "nobody" -> Set.of();
        case "attackers" -> Set.of(Side.ATTACKERS);
        case "defenders" -> Set.of(Side.DEFENDERS);
        case "both" -> Set.of(Side.values());
        default -> throw new IllegalArgumentException("no side called " + who);
      };
    }

    /** Which posts are shelled: {@code front} or {@code both}. */
    Course.Aim aim(Course.Aim otherwise) {
      return Optional.ofNullable(options.get("aim"))
          .map(word -> Course.Aim.valueOf(word.toUpperCase(Locale.ROOT)))
          .orElse(otherwise);
    }

    WarLab.Fight fight() {
      var named = Course.named(course);
      var gear = options.getOrDefault("gear", Gear.IRON.key());
      var shells =
          new Course.Shelling(
              decimal("every", named.shelling().everySeconds()),
              decimal("radius", named.shelling().radius()),
              aim(named.shelling().aim()));
      return new WarLab.Fight(
          named.sized(number("size", named.size())).shelled(shells),
          Gear.named(gear)
              .orElseThrow(() -> new IllegalArgumentException("no gear called " + gear)),
          new WarLab.Terms(
              decimal("seconds", Double.POSITIVE_INFINITY), yes("craters", true), lone()));
    }
  }

  public static void main(String[] words) throws Exception {
    if (words.length > 0 && words[0].equals(StageThree.NAME)) {
      StageThree.run(List.of(words).subList(1, words.length), System.out);
      return;
    }
    var asked = Asked.of(words);
    var fight = asked.fight();
    var out = System.out;
    var ground =
        WarLab.Ground.of(Town.named(asked.options().getOrDefault("town", "flat")), SHIPPED);
    out.printf(
        Locale.ROOT,
        "Mapped the %s in %.1f s: %d walkable cells%n",
        ground.town().name(),
        ground.survey().took().toNanos() / 1e9,
        ground.survey().walkable());
    var started = System.nanoTime();
    var cards = new LinkedHashMap<Long, Scorecard>();
    var threads = Math.clamp(asked.number("threads", MAX_THREADS), 1, MAX_THREADS);
    try (var pool = Executors.newFixedThreadPool(threads)) {
      var first = asked.number("from", 1);
      var running =
          IntStream.range(first, first + asked.number("seeds", 1))
              .mapToObj(seed -> pool.submit(() -> fight(ground, fight, seed, asked)))
              .toList();
      for (var battle : running) {
        var fought = battle.get();
        cards.put(fought.seed(), fought.card());
        var outcome = fought.card().outcome();
        out.printf(
            Locale.ROOT,
            "Seed %d: %s after %.0f s%n",
            fought.seed(),
            outcome.ending(),
            outcome.seconds());
      }
    }
    out.print(table(cards));
    out.printf(Locale.ROOT, "%d battles in %.1f s%n", cards.size(), since(started));
  }

  private static double since(long started) {
    return (System.nanoTime() - started) / 1e9;
  }

  private record Fought(long seed, Scorecard card) {}

  /** Fights one seed and writes its replay, keeping only the scores. */
  private static Fought fight(WarLab.Ground ground, WarLab.Fight fight, long seed, Asked asked)
      throws IOException {
    var result = WarLab.run(ground, fight, seed);
    var directory = asked.path("replay");
    if (directory.isPresent()) {
      var into = Files.createDirectories(directory.orElseThrow());
      var name = fight.course().name() + "-" + seed;
      var json = result.replay().json(result.card());
      Files.writeString(into.resolve(name + ".json"), json);
      var template = Files.readString(asked.path("template").orElse(VIEWER));
      Files.writeString(into.resolve(name + ".html"), Replay.html(template, json));
    }
    return new Fought(seed, result.card());
  }

  private static String table(Map<Long, Scorecard> cards) {
    var rows = new ArrayList<List<String>>();
    cards.forEach((seed, card) -> {
      var row = new LinkedHashMap<String, Object>();
      row.put("Seed", seed);
      card.scores().forEach((name, score) -> row.put(heading(name), score));
      row.put("Took (s)", Scorecard.round(card.pace().all().toNanos() / 1e9));
      row.put("Thinking (s)", Scorecard.round(card.pace().thinking().toNanos() / 1e9));
      row.put("Times real", Math.round(card.speed()));
      if (rows.isEmpty()) rows.add(List.copyOf(row.keySet()));
      rows.add(row.values().stream().map(String::valueOf).toList());
    });
    var table = new StringBuilder();
    for (var row : rows) {
      for (var n = 0; n < row.size(); n++) {
        var column = n;
        var width = rows.stream().mapToInt(other -> other.get(column).length()).max().orElse(0);
        table.append(" ".repeat(width - row.get(n).length())).append(row.get(n)).append("  ");
      }
      table.append(System.lineSeparator());
    }
    return table.toString();
  }

  /** One column for how long it was fought, whoever won. */
  private static String heading(String score) {
    return score.startsWith("Time to win") || score.startsWith("Fought") ? "Fought (s)" : score;
  }
}
