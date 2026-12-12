package com.shepherdjerred.thestorm.client;

import java.util.Collections;
import java.util.IdentityHashMap;
import java.util.Set;

/** Connection-owned input sequence and recently observed server recording heartbeat. */
final class RecordingSession {
  private static final int HEARTBEAT_TICKS = 20;
  private final Set<Object> connection = Collections.newSetFromMap(new IdentityHashMap<>());
  private final Set<Object> listener = Collections.newSetFromMap(new IdentityHashMap<>());
  private final Set<Object> sender = Collections.newSetFromMap(new IdentityHashMap<>());
  private long sequence;
  private long observation = -1;
  private int age = HEARTBEAT_TICKS + 1;

  /** True when the play handler changed and pending clicks must be discarded. */
  boolean join(Object physical, Object playListener, Object packetSender) {
    if (listener.contains(playListener)) return false;
    if (!connection.contains(physical)) sequence = 0;
    connection.clear();
    connection.add(physical);
    listener.clear();
    listener.add(playListener);
    sender.clear();
    sender.add(packetSender);
    observation = -1;
    age = HEARTBEAT_TICKS + 1;
    return true;
  }

  boolean disconnect(Object playListener) {
    if (!listener.contains(playListener)) return false;
    listener.clear();
    sender.clear();
    observation = -1;
    age = HEARTBEAT_TICKS + 1;
    return true;
  }

  void observe(Object packetSender, long tick) {
    if (!sender.contains(packetSender) || tick <= observation) return;
    observation = tick;
    age = 0;
  }

  void tick() {
    if (age <= HEARTBEAT_TICKS) age++;
  }

  boolean active() {
    return !listener.isEmpty() && observation >= 0 && age <= HEARTBEAT_TICKS;
  }

  long observation() {
    return observation;
  }

  long nextSequence() {
    return sequence++;
  }
}
