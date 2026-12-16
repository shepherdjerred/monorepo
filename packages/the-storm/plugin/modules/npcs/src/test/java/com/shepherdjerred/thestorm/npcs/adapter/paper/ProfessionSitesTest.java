package com.shepherdjerred.thestorm.npcs.adapter.paper;

import static java.util.Objects.requireNonNull;
import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.config.ConfigFiles;
import com.shepherdjerred.thestorm.npcs.adapter.content.ContentLoader;
import com.shepherdjerred.thestorm.npcs.domain.content.ContentRules;
import com.shepherdjerred.thestorm.npcs.domain.work.ProfessionFile;
import com.shepherdjerred.thestorm.tracks.app.Track;
import java.nio.file.Path;
import java.util.Arrays;
import java.util.Set;
import java.util.stream.Collectors;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.MockBukkit;

final class ProfessionSitesTest {

  @Test
  void shippedJobsCompileAgainstTheNpcCatalog() {
    var server = MockBukkit.mock();
    try {
      var owned = Path.of("../../../server/owned/plugins/TheStorm");
      var tracks =
          Arrays.stream(Track.values()).map(Track::id).collect(Collectors.toUnmodifiableSet());
      var content =
          ContentLoader.load(owned, new ContentRules(Set.of(ProfessionSites.WORLD), tracks))
              .fold(
                  value -> value,
                  errors -> {
                    throw new AssertionError(errors);
                  });
      var file = ConfigFiles.load(owned.resolve("npcs-professions.yml"), ProfessionFile.class);
      var jobs = ProfessionSites.compile(server, content, file);

      assertThat(jobs).containsOnlyKeys("hale", "bryn", "cole");
      assertThat(requireNonNull(jobs.get("hale")).resources()).hasSize(4);
      assertThat(requireNonNull(jobs.get("bryn")).resources()).hasSize(38);
      assertThat(requireNonNull(jobs.get("cole")).resources()).hasSize(1);
    } finally {
      MockBukkit.unmock();
    }
  }
}
