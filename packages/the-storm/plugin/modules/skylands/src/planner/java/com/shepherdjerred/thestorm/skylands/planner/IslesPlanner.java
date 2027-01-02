package com.shepherdjerred.thestorm.skylands.planner;

import com.shepherdjerred.thestorm.skylands.adapter.resource.IslesResources;
import com.shepherdjerred.thestorm.skylands.domain.isles.Checks;
import com.shepherdjerred.thestorm.skylands.domain.isles.Pictures;
import com.shepherdjerred.thestorm.skylands.domain.isles.PlanText;
import com.shepherdjerred.thestorm.skylands.domain.isles.Report;
import java.awt.image.BufferedImage;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.zip.Deflater;
import java.util.zip.GZIPOutputStream;
import javax.imageio.ImageIO;

/**
 * Plans, checks and draws the isles-v1 world. Run it with {@code gradle :skylands:planIsles},
 * {@code :skylands:checkIsles} or {@code :skylands:drawIsles}.
 */
public final class IslesPlanner {
  /** The seed of the isles-v1 generation. Another seed is another world. */
  private static final long SEED = 1731;

  /** Where villagers work in each building: its name, how many places, then each of them. */
  private static final String JOBS = "/skylands/village-people.txt";

  private static final String USAGE =
      """
      plan <file>
      check
      map <file.png>
      look <textures> <x> <y> <z> <yaw> <back> <pitch> <file.png>
      sample <x> <y> <z> <width> <height> <depth> <file.sky>\
      """;

  private IslesPlanner() {}

  public static void main(String[] args) throws IOException {
    var words = List.of(args);
    if (words.isEmpty() || words.size() != length(words.getFirst())) {
      throw new IllegalArgumentException("Expected one of\n" + USAGE);
    }
    var last = Path.of(words.getLast());
    switch (words.getFirst()) {
      case "plan" -> plan(last);
      case "check" -> check();
      case "map" -> save(pictures().map(), last);
      case "look" -> {
        var shot = words.subList(2, 8).stream().map(Double::valueOf).toList();
        save(pictures().look(Path.of(words.get(1)), shot), last);
      }
      default -> {
        var box = words.subList(1, 7).stream().map(Integer::valueOf).toList();
        Files.writeString(last, pictures().sample(box));
      }
    }
  }

  private static int length(String command) {
    return switch (command) {
      case "check" -> 1;
      case "plan", "map" -> 2;
      case "look" -> 9;
      case "sample" -> 8;
      default -> -1;
    };
  }

  private static String plan() throws IOException {
    try (var jobs = IslesPlanner.class.getResourceAsStream(JOBS)) {
      if (jobs == null) throw new IllegalStateException("Missing planner resource " + JOBS);
      var text = new String(jobs.readAllBytes(), StandardCharsets.UTF_8);
      return PlanText.plan(SEED, IslesResources.text(IslesResources.PIECES), text);
    }
  }

  /** Writes the plan, unless the one in use already tells of the same world. */
  private static void plan(Path file) throws IOException {
    var plan = plan();
    var change = PlanText.difference(plan, IslesResources.text(IslesResources.PLAN));
    if (change == null) {
      say("The plan is up to date");
      return;
    }
    var bytes = new ByteArrayOutputStream();
    try (var packed = new Packed(bytes)) {
      packed.write(plan.getBytes(StandardCharsets.UTF_8));
    }
    Files.write(file, bytes.toByteArray());
    say("Wrote a new plan: " + change);
  }

  /** Spends more time for a smaller plugin. */
  private static final class Packed extends GZIPOutputStream {
    private Packed(ByteArrayOutputStream out) throws IOException {
      super(out);
      def.setLevel(Deflater.BEST_COMPRESSION);
    }
  }

  private static void check() throws IOException {
    var shipped = IslesResources.text(IslesResources.PLAN);
    var change = PlanText.difference(plan(), shipped);
    var report = Checks.run(SEED, shipped, IslesResources.text(IslesResources.PIECES));
    report.facts().forEach(IslesPlanner::say);
    report.problems().forEach(problem -> say("PROBLEM: " + problem));
    if (change != null) say("PROBLEM: the planner makes another plan: " + change);
    if (change != null || !sound(report)) throw new IllegalStateException("The world is not sound");
  }

  private static boolean sound(Report report) {
    return report.problems().isEmpty();
  }

  private static Pictures pictures() {
    return new Pictures(IslesResources.read(SEED));
  }

  private static void save(BufferedImage image, Path file) throws IOException {
    ImageIO.write(image, "png", file.toFile());
  }

  private static void say(String line) {
    System.out.println(line);
  }
}
