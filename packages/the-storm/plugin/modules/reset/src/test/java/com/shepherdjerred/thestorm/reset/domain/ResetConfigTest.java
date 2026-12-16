package com.shepherdjerred.thestorm.reset.domain;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.config.Problem;
import com.shepherdjerred.thestorm.core.config.StrictYaml;
import com.shepherdjerred.thestorm.core.result.Result;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.Test;

final class ResetConfigTest {

  /** The file the server runs with, relative to this module's directory. */
  static final Path SHIPPED = Path.of("../../../server/owned/plugins/TheStorm/reset.yml");

  private static final UUID XIGUA_JERRED = UUID.fromString("455dad50-64e1-45ce-a45e-550b90c1d7b0");
  private static final UUID OTHER = new UUID(0, 2);

  private static Result<ResetConfig, List<Problem>> parse(String yaml) {
    return StrictYaml.parse("reset.yml", yaml, ResetConfig.class);
  }

  @Test
  void theShippedFileAlwaysAllowsXiguaJerred() throws Exception {
    var config =
        switch (parse(Files.readString(SHIPPED))) {
          case Result.Ok<ResetConfig, List<Problem>>(var value) -> value;
          case Result.Err<ResetConfig, List<Problem>>(var problems) ->
              throw new AssertionError(problems.toString());
        };

    assertThat(config.alwaysAllowed()).containsExactly(XIGUA_JERRED);
  }

  @Test
  void aMissingAllowListIsRejected() {
    assertThat(parse("{}")).isInstanceOf(Result.Err.class);
  }

  @Test
  void anAllowListedPlayerWithoutThePermissionIsAllowed() {
    var config = new ResetConfig(Set.of(XIGUA_JERRED));

    assertThat(config.allows(new ResetActor.Player(XIGUA_JERRED, false))).isTrue();
  }

  @Test
  void aPermittedPlayerOutsideTheAllowListIsAllowed() {
    var config = new ResetConfig(Set.of(XIGUA_JERRED));

    assertThat(config.allows(new ResetActor.Player(OTHER, true))).isTrue();
  }

  @Test
  void anyOtherPlayerIsDenied() {
    var config = new ResetConfig(Set.of(XIGUA_JERRED));

    assertThat(config.allows(new ResetActor.Player(OTHER, false))).isFalse();
  }

  @Test
  void theConsoleIsAllowed() {
    var config = new ResetConfig(Set.of());

    assertThat(config.allows(new ResetActor.NonPlayer())).isTrue();
  }
}
