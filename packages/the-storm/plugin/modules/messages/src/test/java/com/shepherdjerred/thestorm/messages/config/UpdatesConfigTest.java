package com.shepherdjerred.thestorm.messages.config;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.config.Problem;
import com.shepherdjerred.thestorm.core.config.StrictYaml;
import com.shepherdjerred.thestorm.core.result.Result;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.LocalDate;
import java.util.List;
import org.junit.jupiter.api.Test;

final class UpdatesConfigTest {

  private static final Path SHIPPED =
      Path.of("../../../server/owned/plugins/TheStorm/updates.json").toAbsolutePath().normalize();

  private static UpdatesConfig parseShipped() throws IOException {
    var json = Files.readString(SHIPPED);
    var parsed = StrictYaml.parse("updates.json", json, UpdatesConfig.class);
    assertThat(parsed).isInstanceOf(Result.Ok.class);
    return ((Result.Ok<UpdatesConfig, List<Problem>>) parsed).value();
  }

  /** The shipped releases as they were when the one of 29 December was the latest. */
  private static UpdatesConfig asOfDecember29() throws IOException {
    var shipped = parseShipped();
    var releases =
        shipped.releases().stream()
            .dropWhile(release -> !release.meta().id().equals("2026-12-29"))
            .toList();
    return new UpdatesConfig(shipped.schemaVersion(), shipped.defaults(), releases);
  }

  @Test
  void parsesShippedUpdatesYamlAndComputesFreshnessWindows() throws IOException {
    var feed = asOfDecember29().toFeed();

    assertThat(feed.latest()).isPresent();
    assertThat(feed.latest().orElseThrow().id()).isEqualTo("2026-12-29");
    assertThat(feed.recent(2)).hasSize(2);

    var dec30 = LocalDate.of(2026, 12, 30);
    assertThat(feed.latestFreshMotd(dec30)).isPresent();
    assertThat(feed.latestFreshTab(dec30)).isPresent();
    assertThat(feed.latestFreshJoin(dec30)).isPresent();
    assertThat(feed.latestFreshMail(dec30)).isPresent();
    assertThat(feed.activeTips(dec30)).isNotEmpty();

    var jan06 = LocalDate.of(2027, 1, 6);
    assertThat(feed.latestFreshMotd(jan06)).isEmpty();
    assertThat(feed.latestFreshTab(jan06)).isEmpty();
    assertThat(feed.latestFreshJoin(jan06)).isEmpty();
    assertThat(feed.latestFreshMail(jan06)).isPresent();
    assertThat(feed.activeTips(jan06)).isNotEmpty();

    var jan13 = LocalDate.of(2027, 1, 13);
    assertThat(feed.latestFreshMail(jan13)).isEmpty();
    assertThat(feed.activeTips(jan13)).isEmpty();
  }

  @Test
  void producesStableDeterministicLetterIdPerRelease() throws IOException {
    var feed = asOfDecember29().toFeed();
    var first = feed.latestFreshMail(LocalDate.of(2026, 12, 30)).orElseThrow();
    var second = feed.latestFreshMail(LocalDate.of(2026, 12, 31)).orElseThrow();
    assertThat(first.letterId()).isEqualTo(second.letterId());
  }

  @Test
  void rejectsReleaseWithoutMediaOrWaiver() throws IOException {
    var json = Files.readString(SHIPPED).replace("\"type\": \"image\"", "\"type\": \"audio\"");
    var parsed = StrictYaml.parse("updates.json", json, UpdatesConfig.class);
    assertThat(parsed).isInstanceOf(Result.Err.class);
  }
}
