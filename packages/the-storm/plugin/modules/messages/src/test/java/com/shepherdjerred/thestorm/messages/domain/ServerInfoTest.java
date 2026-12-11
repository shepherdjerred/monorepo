package com.shepherdjerred.thestorm.messages.domain;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.List;
import org.junit.jupiter.api.Test;

final class ServerInfoTest {

  private static VersionRanges.Known known(boolean supported, String... releases) {
    return new VersionRanges.Known(List.of(releases), supported);
  }

  @Test
  void aContiguousViaProtocolListCollapsesToOneRange() {
    var versions =
        List.of(
            known(true, "1.10", "1.10.0", "1.10.1", "1.10.2"),
            known(true, "1.11"),
            known(true, "1.21.9", "1.21.10"),
            known(true, "26.1", "26.1.0", "26.1.1", "26.1.2"),
            known(true, "26.3"));

    assertThat(VersionRanges.collapse(versions)).containsExactly("1.10 – 26.3");
    assertThat(VersionRanges.describe(versions)).isEqualTo("1.10 – 26.3");
  }

  @Test
  void blockedVersionsSplitTheRange() {
    var versions =
        List.of(
            known(true, "1.12.2"),
            known(true, "1.13"),
            known(false, "1.13.1"),
            known(true, "1.18", "1.18.0", "1.18.1"),
            known(false, "1.18.2"),
            known(true, "26.3"));

    assertThat(VersionRanges.collapse(versions))
        .containsExactly("1.12.2 – 1.13", "1.18 – 1.18.1", "26.3");
    assertThat(VersionRanges.describe(versions)).isEqualTo("1.12.2 – 1.13, 1.18 – 1.18.1, 26.3");
  }

  @Test
  void aRunEndsOnItsNewestIncludedRelease() {
    var versions = List.of(known(false, "1.20.2"), known(true, "1.20.3", "1.20.4"));

    assertThat(VersionRanges.describe(versions)).isEqualTo("1.20.3 – 1.20.4");
  }

  @Test
  void bedrockReleasesCollapseFromOldestToNewest() {
    var versions =
        List.of(
            VersionRanges.Known.supported("26.40"),
            VersionRanges.Known.supported("26.41"),
            VersionRanges.Known.supported("26.66"));

    assertThat(VersionRanges.describe(versions)).isEqualTo("26.40 – 26.66");
    assertThat(VersionRanges.describe(List.of(VersionRanges.Known.supported("26.66"))))
        .isEqualTo("26.66");
  }

  @Test
  void aListWithNothingSupportedIsABrokenContract() {
    assertThatThrownBy(() -> VersionRanges.collapse(List.of(known(false, "1.8"))))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("no supported version");
    assertThatThrownBy(() -> VersionRanges.collapse(List.of()))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> known(true)).isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> known(true, " ")).isInstanceOf(IllegalArgumentException.class);
  }

  @Test
  void pluginsAreSortedCaseInsensitivelyWithACount() {
    var roster =
        PluginRoster.of(
            List.of(
                new PluginRoster.Entry("WorldEdit", "In-game map editor"),
                new PluginRoster.Entry("floodgate", ""),
                new PluginRoster.Entry("TheStorm", "The Storm (ts-mc.net) gameplay"),
                new PluginRoster.Entry("BlueMap", "  A 3D map  ")));

    assertThat(roster.entries())
        .extracting(PluginRoster.Entry::name)
        .containsExactly("BlueMap", "floodgate", "TheStorm", "WorldEdit");
    assertThat(roster.heading()).isEqualTo("Plugins (4): ");
    assertThat(roster.entries().getFirst().hover()).isEqualTo("A 3D map");
    assertThat(roster.entries().get(1).hover()).isEqualTo("No description.");
  }

  @Test
  void aPluginNeedsAName() {
    assertThatThrownBy(() -> new PluginRoster.Entry(" ", "x"))
        .isInstanceOf(IllegalArgumentException.class);
  }
}
