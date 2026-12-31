package com.shepherdjerred.thestorm.reset.adapter.files;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.compute.DirectComputePool;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.List;
import java.util.UUID;
import java.util.stream.Stream;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

final class VanillaPlayerResetTest {

  @Test
  void deletesOnlyTheTargetsFilesInCurrentAndOlderPlaces(@TempDir Path world) throws Exception {
    var player = UUID.randomUUID();
    var other = UUID.randomUUID();
    var targets = playerFiles(world, player);
    var others = playerFiles(world, other);
    for (var file : Stream.concat(targets.stream(), others.stream()).toList()) {
      Files.createDirectories(file.getParent());
      Files.writeString(file, "state");
    }
    var reset = new VanillaPlayerReset(new DirectComputePool(), List.of(world));

    assertThat(reset.erase(player)).succeedsWithin(Duration.ofSeconds(1));

    assertThat(targets).allSatisfy(file -> assertThat(file).doesNotExist());
    assertThat(others).allSatisfy(file -> assertThat(file).exists());
  }

  @Test
  void aResetIsNotFinishedWhileAnyOneFileRemains(@TempDir Path world) throws Exception {
    var player = UUID.randomUUID();
    var reset = new VanillaPlayerReset(new DirectComputePool(), List.of(world));
    assertThat(reset.missing(player).get()).isTrue();

    for (var file : playerFiles(world, player)) {
      if (file.toString().endsWith("_old")) {
        continue;
      }
      Files.createDirectories(file.getParent());
      Files.writeString(file, "state");
      assertThat(reset.missing(player).get()).as(world.relativize(file).toString()).isFalse();
      Files.delete(file);
    }
  }

  private static List<Path> playerFiles(Path world, UUID player) {
    return Stream.of(
            Path.of("players", "data", player + ".dat"),
            Path.of("players", "data", player + ".dat_old"),
            Path.of("players", "stats", player + ".json"),
            Path.of("players", "advancements", player + ".json"),
            Path.of("playerdata", player + ".dat"),
            Path.of("playerdata", player + ".dat_old"),
            Path.of("stats", player + ".json"),
            Path.of("advancements", player + ".json"))
        .map(world::resolve)
        .toList();
  }
}
