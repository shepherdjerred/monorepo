package com.shepherdjerred.thestorm.skylands.planner;

import com.shepherdjerred.thestorm.skylands.adapter.resource.IslesResources;
import com.shepherdjerred.thestorm.skylands.domain.isles.PlanText;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.zip.Deflater;
import java.util.zip.GZIPOutputStream;

/** Plans the isles-v1 world. Run it with {@code gradle :skylands:planIsles}. */
public final class IslesPlanner {
  /** The seed of the isles-v1 generation. Another seed is another world. */
  private static final long SEED = 1731;

  /** Where villagers work in each building: its name, how many places, then each of them. */
  private static final String JOBS = "/skylands/village-people.txt";

  private IslesPlanner() {}

  public static void main(String[] args) throws IOException {
    if (args.length != 1) throw new IllegalArgumentException("Expected the file for the plan");
    plan(Path.of(args[0]));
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

  private static void say(String line) {
    System.out.println(line);
  }
}
