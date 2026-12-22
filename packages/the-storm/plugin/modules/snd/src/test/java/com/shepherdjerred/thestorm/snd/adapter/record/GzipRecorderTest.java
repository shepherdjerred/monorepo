package com.shepherdjerred.thestorm.snd.adapter.record;

import static com.shepherdjerred.thestorm.snd.testing.Samples.T0;
import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.compute.ComputePool;
import com.shepherdjerred.thestorm.core.compute.DirectComputePool;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.snd.app.Pseudonyms;
import com.shepherdjerred.thestorm.snd.domain.combat.CombatRules;
import com.shepherdjerred.thestorm.snd.domain.combatant.TeamColor;
import com.shepherdjerred.thestorm.snd.domain.record.Frame;
import com.shepherdjerred.thestorm.snd.domain.record.InputFrame;
import com.shepherdjerred.thestorm.snd.domain.record.MatchRecord;
import com.shepherdjerred.thestorm.snd.domain.record.Occurrence;
import com.shepherdjerred.thestorm.snd.domain.record.RecordCodec;
import com.shepherdjerred.thestorm.snd.domain.record.RecordEnd;
import com.shepherdjerred.thestorm.snd.domain.record.RecordEvent;
import com.shepherdjerred.thestorm.snd.domain.record.RecordHeader;
import com.shepherdjerred.thestorm.snd.domain.record.RosterEntry;
import com.shepherdjerred.thestorm.snd.testing.FakeClock;
import com.shepherdjerred.thestorm.snd.testing.Samples;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.FileTime;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayDeque;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.Executor;
import java.util.zip.GZIPInputStream;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Recordings are written as decodable rows under pseudonyms, and pruned by age and size. */
final class GzipRecorderTest {

  @TempDir Path directory;

  private static String decompress(Path file) {
    try (var in = new GZIPInputStream(Files.newInputStream(file))) {
      return new String(in.readAllBytes(), StandardCharsets.UTF_8);
    } catch (IOException e) {
      throw new UncheckedIOException(e);
    }
  }

  @Test
  void aRecordingDecodesWithTheCodecAndNamesNobody() {
    var pseudonyms = new Pseudonyms("test-salt");
    var alice = pseudonyms.of(Samples.ALICE.uuid());
    var bot = pseudonyms.of(Samples.BOT_1.uuid());
    var recorder =
        new GzipRecorder(
            directory,
            "rwf-recordings",
            new GzipRecorder.Parts(new DirectComputePool(), new FakeClock(T0), new Alarms()));
    var header =
        new RecordHeader(
            MatchRecord.SCHEMA_VERSION,
            Samples.MATCH,
            "training-yard",
            Samples.SHA,
            Samples.SEED,
            List.of(
                new RosterEntry(alice, TeamColor.RED, "trooper", false),
                new RosterEntry(bot, TeamColor.BLUE, "longbow", true)),
            CombatRules.COMBAT_RULES_VERSION);

    var recording = recorder.begin(header);
    recording.event(new RecordEvent(0, "joined", alice, ""));
    recording.frame(new Frame(1, alice, 32, 2080, 32, 0, 0, 80, 1, 0));
    recording.input(
        new InputFrame(new InputFrame.Legacy(1, alice, InputFrame.FORWARD, 9000, -450)));
    recording.frame(new Frame(2, bot, 64, 2080, 64, 128, 0, 80, 1, Frame.SPRINTING));
    recording.event(new RecordEvent(3, "died", bot, alice + " Melee"));
    var summary =
        recording
            .end(
                new RecordEnd(
                    4,
                    Optional.of(TeamColor.RED),
                    RecordEnd.Reason.LAST_TEAM_STANDING,
                    Map.of(alice, 3L)))
            .join();

    var file = directory.resolve(summary.file().orElseThrow());
    assertThat(file.toString().replace('\\', '/'))
        .contains("rwf-recordings/2026/10/03/" + Samples.MATCH + ".rwfrec.gz");
    assertThat(summary.bytes()).isEqualTo(size(file));
    assertThat(summary.droppedFrames()).isZero();
    var text = decompress(file);
    assertThat(text).doesNotContain(Samples.ALICE.uuid().toString()).doesNotContain("Alice");
    var decoded = RecordCodec.decode(text);
    assertThat(decoded).isInstanceOf(Result.Ok.class);
    var record = ((Result.Ok<MatchRecord, RecordCodec.Problem>) decoded).value();
    assertThat(record.header().roster()).hasSize(2);
    assertThat(record.events()).hasSize(2);
    assertThat(record.frames()).hasSize(2);
    assertThat(record.inputs())
        .containsExactly(
            new InputFrame(new InputFrame.Legacy(1, alice, InputFrame.FORWARD, 9000, -450)));
    assertThat(record.end().payouts()).containsEntry(alice, 3L);
    assertThat(recorder.close(Duration.ofSeconds(1)).isDone()).isTrue();
  }

  @Test
  void pseudonymsAreStableForASaltAndDifferBetweenSalts() {
    var a = new Pseudonyms("one");
    var b = new Pseudonyms("two");

    assertThat(a.of(Samples.ALICE.uuid())).isEqualTo(a.of(Samples.ALICE.uuid()));
    assertThat(a.of(Samples.ALICE.uuid())).isNotEqualTo(a.of(Samples.BOB.uuid()));
    assertThat(a.of(Samples.ALICE.uuid())).isNotEqualTo(b.of(Samples.ALICE.uuid()));
    assertThat(a.of(Samples.ALICE.uuid())).matches("p[0-9a-f]{16}");
  }

  @Test
  void retentionDeletesArchivedOldThenOversizedRecordings() throws IOException {
    var root = directory.resolve("rwf-recordings");
    var old = write(root.resolve("2026/09/01/a.rwfrec.gz"), 100, T0.minus(Duration.ofDays(40)));
    var big = write(root.resolve("2026/10/01/b.rwfrec.gz"), 300, T0.minus(Duration.ofDays(2)));
    var recent = write(root.resolve("2026/10/03/c.rwfrec.gz"), 100, T0.minus(Duration.ofHours(1)));
    write(root.resolve("2026/10/03/notes.txt"), 10, T0);
    for (var file : List.of(old, big, recent)) {
      archive(file);
    }

    var report = Retention.prune(root, Duration.ofDays(30), 250, T0);

    assertThat(report.deleted()).isEqualTo(2);
    assertThat(report.kept()).isEqualTo(1);
    assertThat(report.unarchived()).isZero();
    assertThat(report.bytesOverCap()).isZero();
    assertThat(Files.exists(old)).isFalse();
    assertThat(Files.exists(Retention.markerOf(old))).isFalse();
    assertThat(Files.exists(big)).isFalse();
    assertThat(Files.exists(recent)).isTrue();
    assertThat(Retention.list(root)).containsExactly(recent);
  }

  @Test
  void retentionNeverDeletesARecordingThatIsNotArchived() throws IOException {
    var root = directory.resolve("rwf-recordings");
    var ancient =
        write(root.resolve("2026/01/01/a.rwfrec.gz"), 400, T0.minus(Duration.ofDays(200)));
    var mismatched =
        write(root.resolve("2026/02/01/b.rwfrec.gz"), 400, T0.minus(Duration.ofDays(100)));
    Files.writeString(
        Retention.markerOf(mismatched),
        new Retention.Marker("rwf/b.rwfrec.gz", "a".repeat(64), 399).encode());
    var garbled = write(root.resolve("2026/03/01/c.rwfrec.gz"), 400, T0.minus(Duration.ofDays(90)));
    Files.writeString(Retention.markerOf(garbled), "archived, honest");
    var writing =
        write(root.resolve("2026/03/02/d.rwfrec.gz.part"), 400, T0.minus(Duration.ofDays(80)));
    var archived =
        write(root.resolve("2026/03/03/e.rwfrec.gz"), 400, T0.minus(Duration.ofDays(70)));
    archive(archived);

    var report = Retention.prune(root, Duration.ofDays(30), 100, T0);

    assertThat(report.deleted()).isEqualTo(1);
    assertThat(Files.exists(archived)).isFalse();
    assertThat(List.of(ancient, mismatched, garbled, writing)).allMatch(Files::exists);
    assertThat(report.unarchived()).isEqualTo(3);
    assertThat(report.kept()).isEqualTo(3);
    assertThat(report.bytesOverCap()).isEqualTo(1200 - 100);
  }

  @Test
  void markersRoundTripAndRefuseNonsense() {
    var marker = new Retention.Marker("the-storm/rwf/x.rwfrec.gz", "b".repeat(64), 12);
    assertThat(Retention.Marker.decode(marker.encode())).contains(marker);
    assertThat(Retention.Marker.decode("rwf-archive-v2\tk\t" + "b".repeat(64) + "\t1")).isEmpty();
    assertThat(Retention.Marker.decode("rwf-archive-v1\tk\tnot-hex\t1")).isEmpty();
    assertThat(Retention.Marker.decode("rwf-archive-v1\tk\t" + "b".repeat(64) + "\t-1")).isEmpty();
  }

  @Test
  void aLaggingWriterDropsNothingAndOnlyWarns() throws IOException {
    var alarms = new Alarms();
    var pool = new ManualPool();
    var recorder =
        new GzipRecorder(
            directory, "rwf-recordings", new GzipRecorder.Parts(pool, new FakeClock(T0), alarms));
    var samples = GzipRecorder.BACKLOG_WARNING * 2 + 7;

    var recording = recorder.begin(header(MatchRecord.SCHEMA_VERSION));
    for (var tick = 0; tick < samples; tick++) {
      recording.frame(new Frame(tick, "p1", 0, 2048, 0, 0, 0, 80, 0, 0));
    }
    assertThat(Files.exists(directory.resolve("rwf-recordings"))).isFalse();
    var summary =
        recording.end(new RecordEnd(samples, Optional.empty(), RecordEnd.Reason.DRAW, Map.of()));
    pool.runAll();

    var done = summary.join();
    assertThat(done.droppedFrames()).isZero();
    assertThat(alarms.backlogs).isEqualTo(1);
    assertThat(alarms.drops).isZero();
    var file = directory.resolve(done.file().orElseThrow());
    assertThat(file.getFileName().toString()).endsWith(".rwfrec.gz");
    assertThat(Files.exists(file.resolveSibling(file.getFileName() + ".part"))).isFalse();
    var record =
        ((Result.Ok<MatchRecord, RecordCodec.Problem>) RecordCodec.decode(decompress(file)))
            .value();
    assertThat(record.frames()).hasSize(samples);
  }

  @Test
  void aStalledWriterDropsPastTheCapAndSaysSoLoudly() {
    var alarms = new Alarms();
    var pool = new ManualPool();
    var recorder =
        new GzipRecorder(
            directory,
            "rwf-recordings",
            new GzipRecorder.Parts(pool, new FakeClock(T0), alarms),
            10);

    var recording = recorder.begin(header(MatchRecord.SCHEMA_VERSION));
    for (var tick = 0; tick < 25; tick++) {
      recording.frame(new Frame(tick, "p1", 0, 2048, 0, 0, 0, 80, 0, 0));
    }
    var summary =
        recording.end(new RecordEnd(25, Optional.empty(), RecordEnd.Reason.DRAW, Map.of()));
    pool.runAll();

    assertThat(summary.join().droppedFrames()).isEqualTo(15);
    assertThat(alarms.drops).isEqualTo(1);
    assertThat(alarms.finishedWithDrops).isEqualTo(15);
  }

  @Test
  void anOpenRecordingIsAPartFileUntilItEnds() {
    var pool = new ManualPool();
    var recorder =
        new GzipRecorder(
            directory,
            "rwf-recordings",
            new GzipRecorder.Parts(pool, new FakeClock(T0), new Alarms()));

    var recording = recorder.begin(header(MatchRecord.SCHEMA_VERSION));
    recording.occurrence(new Occurrence.Killstreak(1, "p1", "compass", 2));
    pool.runAll();

    var root = directory.resolve("rwf-recordings");
    assertThat(Retention.list(root)).isEmpty();
    var summary =
        recording.end(new RecordEnd(2, Optional.empty(), RecordEnd.Reason.DRAW, Map.of()));
    pool.runAll();
    assertThat(Retention.list(root))
        .containsExactly(directory.resolve(summary.join().file().orElseThrow()));
  }

  private static RecordHeader header(int version) {
    return new RecordHeader(
        version,
        Samples.MATCH,
        "training-yard",
        Samples.SHA,
        Samples.SEED,
        List.of(new RosterEntry("p1", TeamColor.RED, "trooper", false)),
        CombatRules.COMBAT_RULES_VERSION);
  }

  private static void archive(Path file) throws IOException {
    Files.writeString(
        Retention.markerOf(file),
        new Retention.Marker("the-storm/rwf/" + file.getFileName(), "c".repeat(64), size(file))
            .encode());
  }

  /** Counts what the recorder reported. */
  private static final class Alarms implements GzipRecorder.Alarms {
    int backlogs;
    int drops;
    int finishedWithDrops;

    @Override
    public void backlog(Path file, int waiting) {
      backlogs++;
    }

    @Override
    public void dropped(Path file, int total) {
      drops++;
    }

    @Override
    public void finishedWithDrops(Path file, int total) {
      finishedWithDrops = total;
    }
  }

  /** A pool that holds work until the test runs it, as a writer that has fallen behind. */
  private static final class ManualPool implements ComputePool {
    private final ArrayDeque<Runnable> queued = new ArrayDeque<>();

    @Override
    public Executor executor() {
      return queued::add;
    }

    void runAll() {
      while (!queued.isEmpty()) {
        queued.poll().run();
      }
    }

    @Override
    public void close() {}
  }

  private static Path write(Path file, int bytes, Instant modified) throws IOException {
    Files.createDirectories(file.getParent());
    Files.write(file, new byte[bytes]);
    Files.setLastModifiedTime(file, FileTime.from(modified));
    return file;
  }

  private static long size(Path file) {
    try {
      return Files.size(file);
    } catch (IOException e) {
      throw new UncheckedIOException(e);
    }
  }
}
