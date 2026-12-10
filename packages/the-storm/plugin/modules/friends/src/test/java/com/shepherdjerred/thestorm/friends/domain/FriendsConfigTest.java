package com.shepherdjerred.thestorm.friends.domain;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.config.ConfigFiles;
import com.shepherdjerred.thestorm.core.config.StrictYaml;
import java.nio.file.Path;
import org.junit.jupiter.api.Test;

final class FriendsConfigTest {

  /** The file the server ships, relative to this module's project directory. */
  private static final Path SHIPPED = Path.of("../../../server/owned/plugins/TheStorm/friends.yml");

  @Test
  void theShippedFileParses() {
    assertThat(ConfigFiles.load(SHIPPED, FriendsConfig.class))
        .isEqualTo(new FriendsConfig(100, 20));
  }

  @Test
  void missingUnknownAndInvalidKeysFail() {
    assertThat(StrictYaml.parse("friends.yml", "maxFriends: 5\n", FriendsConfig.class).isOk())
        .isFalse();
    assertThat(
            StrictYaml.parse(
                    "friends.yml",
                    "maxFriends: 5\nmaxPendingRequests: 5\nextra: 1\n",
                    FriendsConfig.class)
                .isOk())
        .isFalse();
    assertThat(
            StrictYaml.parse(
                    "friends.yml", "maxFriends: 0\nmaxPendingRequests: 5\n", FriendsConfig.class)
                .isOk())
        .isFalse();
    assertThat(
            StrictYaml.parse(
                    "friends.yml", "maxFriends: 5\nmaxPendingRequests: 5\n", FriendsConfig.class)
                .isOk())
        .isTrue();
  }
}
