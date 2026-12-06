package com.shepherdjerred.thestorm.core.players;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.ArrayList;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.Test;

final class HostPresenceTest {

  @Test
  void notifiesSubscribersOnTransitionsAndDeliversPrivateMessages() {
    var presence = new HostPresence();
    var events = new ArrayList<Optional<HostPresence.Identity>>();
    var unsubscribe = presence.subscribe(events::add);
    var hostUuid = UUID.fromString("455dad50-64e1-45ce-a45e-550b90c1d7b0");
    var identity = new HostPresence.Identity(hostUuid, "XiguaJerred", Optional.empty(), 32, true);

    presence.activate(identity);
    presence.activate(identity); // deduplicated
    assertThat(presence.isActiveFor(hostUuid)).isTrue();
    assertThat(events).hasSize(1);

    var received = new ArrayList<HostPresence.PrivateMessage>();
    presence.onPrivateMessage(received::add);
    assertThat(
            presence.deliverPrivateMessage(
                new HostPresence.PrivateMessage(UUID.randomUUID(), "Alice", "hi")))
        .isTrue();
    assertThat(received).hasSize(1);

    presence.deactivate();
    presence.deactivate(); // deduplicated
    assertThat(presence.active()).isEmpty();
    assertThat(events).hasSize(2);

    unsubscribe.run();
    presence.activate(identity);
    assertThat(events).hasSize(2);
  }
}
