package com.shepherdjerred.thestorm.client;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;

final class RecordingSessionTest {
  @Test
  void needsARecentObservationAndRejectsStalePlayHandlers() {
    var session = new RecordingSession();
    var connection = new Object();
    var oldHandler = new Object();
    var newHandler = new Object();
    var oldSender = new Object();
    var newSender = new Object();
    assertThat(session.active()).isFalse();
    assertThat(session.join(connection, oldHandler, oldSender)).isTrue();
    session.observe(oldSender, 12);
    assertThat(session.active()).isTrue();
    assertThat(session.nextSequence()).isZero();
    assertThat(session.join(connection, oldHandler, oldSender)).isFalse();
    assertThat(session.active()).isTrue();
    assertThat(session.join(connection, newHandler, newSender)).isTrue();
    assertThat(session.active()).isFalse();
    session.observe(oldSender, 13);
    assertThat(session.active()).isFalse();
    assertThat(session.disconnect(oldHandler)).isFalse();
    session.observe(newSender, 14);
    assertThat(session.active()).isTrue();
    assertThat(session.nextSequence()).isEqualTo(1);
    for (int tick = 0; tick < 21; tick++) session.tick();
    assertThat(session.active()).isFalse();
    session.observe(newSender, 13);
    assertThat(session.active()).isFalse();
    session.observe(newSender, 14);
    assertThat(session.active()).isFalse();
    session.observe(newSender, 15);
    assertThat(session.observation()).isEqualTo(15);
    assertThat(session.active()).isTrue();
  }

  @Test
  void reconnectStartsANewSequenceAndCannotReplayPriorObservations() {
    var session = new RecordingSession();
    var first = new Object();
    var second = new Object();
    session.join(new Object(), first, first);
    session.observe(first, 40);
    assertThat(session.nextSequence()).isZero();
    assertThat(session.disconnect(first)).isTrue();
    session.join(new Object(), second, second);
    session.observe(first, 41);
    assertThat(session.active()).isFalse();
    session.observe(second, 1);
    assertThat(session.active()).isTrue();
    assertThat(session.nextSequence()).isZero();
  }

  @Test
  void leavingPlayForReconfigurationPreservesThePhysicalConnectionSequence() {
    var session = new RecordingSession();
    var connection = new Object();
    var first = new Object();
    var second = new Object();
    session.join(connection, first, first);
    session.observe(first, 1);
    assertThat(session.nextSequence()).isZero();
    assertThat(session.disconnect(first)).isTrue();
    assertThat(session.active()).isFalse();
    session.join(connection, second, second);
    session.observe(second, 2);
    assertThat(session.nextSequence()).isEqualTo(1);
  }
}
