package com.shepherdjerred.thestorm.core.status;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.List;
import org.junit.jupiter.api.Test;

final class GameDiscoveryTest {
  @Test
  void providersExposeEmptyGamesAndCanBeRemoved() {
    var catalog = new GameDiscovery();
    var game =
        new GameDiscovery.Game("snd", "Search and Destroy", "rwf join", "Waiting for players");
    catalog.register("snd", () -> List.of(game));
    assertThat(catalog.games()).containsExactly(game);
    assertThatThrownBy(() -> catalog.register("snd", List::of))
        .isInstanceOf(IllegalStateException.class);
    catalog.unregister("snd");
    assertThat(catalog.games()).isEmpty();
  }
}
