package com.shepherdjerred.thestorm.stats.domain;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;

final class ProtocolVersionsTest {

  @Test
  void distinguishesRecent26SeriesAnd121ProtocolNumbers() {
    assertThat(ProtocolVersions.clientVersion(Platform.JAVA, 778)).isEqualTo("26.4");
    assertThat(ProtocolVersions.clientVersion(Platform.JAVA, 777)).isEqualTo("26.3");
    assertThat(ProtocolVersions.clientVersion(Platform.JAVA, 776)).isEqualTo("26.2");
    assertThat(ProtocolVersions.clientVersion(Platform.JAVA, 775)).isEqualTo("26.1");
    assertThat(ProtocolVersions.clientVersion(Platform.JAVA, 774)).isEqualTo("1.21.11");
    assertThat(ProtocolVersions.clientVersion(Platform.JAVA, 773)).isEqualTo("1.21.9");
    assertThat(ProtocolVersions.clientVersion(Platform.JAVA, 779)).isEqualTo("protocol-779");
  }

  @Test
  void handlesUnknownOrNonPositiveProtocolNumbers() {
    assertThat(ProtocolVersions.clientVersion(Platform.JAVA, 0)).isEqualTo("unknown");
    assertThat(ProtocolVersions.clientVersion(Platform.JAVA, -1)).isEqualTo("unknown");
    assertThat(ProtocolVersions.clientVersion(Platform.BEDROCK, 0)).isEqualTo("bedrock");
  }
}
