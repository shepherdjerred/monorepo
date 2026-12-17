package com.shepherdjerred.thestorm.core.world;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Instant;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.Test;

/** A travel mark labels the next world change only while it is fresh, and only once. */
final class TravelIntentsTest {

  private static final UUID PLAYER = UUID.fromString("11111111-2222-4333-8444-555555555555");

  @Test
  void theFirstLiveMarkWinsAndIsTakenOnce() {
    var now = new AtomicReference<>(Instant.parse("2026-12-16T18:00:00Z"));
    var intents = new TravelIntents(now::get);

    intents.mark(PLAYER, TravelRoute.STARGATE);
    intents.markIfAbsent(PLAYER, TravelRoute.RTP);

    assertThat(intents.take(PLAYER)).contains(TravelRoute.STARGATE);
    assertThat(intents.take(PLAYER)).isEmpty();
  }

  @Test
  void aStaleMarkIsIgnoredAndReplaced() {
    var now = new AtomicReference<>(Instant.parse("2026-12-16T18:00:00Z"));
    var intents = new TravelIntents(now::get);

    intents.mark(PLAYER, TravelRoute.TRAVEL_HUB);
    now.set(now.get().plus(TravelIntents.LIFETIME).plusSeconds(1));
    assertThat(intents.take(PLAYER)).isEmpty();

    intents.mark(PLAYER, TravelRoute.TRAVEL_HUB);
    now.set(now.get().plus(TravelIntents.LIFETIME).plusSeconds(1));
    intents.markIfAbsent(PLAYER, TravelRoute.HOME);
    assertThat(intents.take(PLAYER)).contains(TravelRoute.HOME);
  }
}
