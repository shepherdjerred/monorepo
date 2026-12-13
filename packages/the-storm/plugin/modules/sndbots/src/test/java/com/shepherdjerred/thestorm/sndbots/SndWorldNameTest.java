package com.shepherdjerred.thestorm.sndbots;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.config.StrictYaml;
import com.shepherdjerred.thestorm.core.result.Result;
import org.junit.jupiter.api.Test;

final class SndWorldNameTest {

  @Test
  void readsWorldIdentitiesAlongsideRwfOwnedProvisioning() {
    assertThat(
            StrictYaml.parse(
                "snd.yml",
                "worlds:\n  lobby: rwf_lobby\n  maps: rwf\n  lobbyProvisioning: owned-void\n",
                SndWorldName.class))
        .isEqualTo(Result.ok(new SndWorldName(new SndWorldName.Worlds("rwf_lobby", "rwf"))));
  }

  @Test
  void stillRequiresBothWorldIdentities() {
    assertThat(
            StrictYaml.parse(
                "snd.yml",
                "worlds:\n  lobby: rwf_lobby\n  lobbyProvisioning: owned-void\n",
                SndWorldName.class))
        .isInstanceOf(Result.Err.class);
  }
}
