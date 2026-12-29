package com.shepherdjerred.thestorm.stats.app;

import com.shepherdjerred.thestorm.essentials.app.ConnectionLatency;
import java.time.InstantSource;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import org.jspecify.annotations.Nullable;

/**
 * One live Java connection. Packet callbacks and the main thread share only this connection's lock.
 * Keepalive identifiers live only until a reply or eviction. No packet buffers are retained.
 */
public final class ConnectionTrace {
  private static final int WINDOW = ConnectionWire.MAX_SAMPLES;
  private final InstantSource time;
  private final LinkedHashMap<Long, Long> pending = new LinkedHashMap<>();
  private final Second[] seconds = new Second[WINDOW];
  private long current;
  private long first;
  private long lastReplyAt;
  private @Nullable Long lastRttMs;

  ConnectionTrace(InstantSource time) {
    this.time = time;
    current = time.millis() / 1000;
    first = current;
    seconds[index(current)] = new Second();
  }

  public synchronized void sent(int bytes, boolean chunk, @Nullable Long challenge) {
    long now = time.millis();
    var second = advance(now);
    second.outboundBytes += bytes;
    if (chunk) second.chunksSent++;
    if (challenge != null) {
      second.keepalivesSent++;
      pending.put(challenge, now);
      if (pending.size() > WINDOW) pending.pollFirstEntry();
    }
  }

  public synchronized void received(int bytes, @Nullable Long response) {
    long now = time.millis();
    var second = advance(now);
    second.inboundBytes += bytes;
    if (response == null) return;
    var sentAt = pending.remove(response);
    if (sentAt == null) return;
    lastReplyAt = now;
    lastRttMs = Math.max(0, now - sentAt);
    second.lastRttMs = lastRttMs;
    second.replies++;
  }

  synchronized ConnectionLatency.@Nullable Reply lastReply() {
    return lastRttMs == null
        ? null
        : new ConnectionLatency.Reply(lastRttMs, Math.max(0, time.millis() - lastReplyAt));
  }

  synchronized List<ConnectionWire.Sample> samples(long now) {
    advance(now).oldestPendingMs = pendingAge(now);
    var result = new ArrayList<ConnectionWire.Sample>(WINDOW);
    for (long bucket = first; bucket <= current; bucket++) {
      result.add(seconds[index(bucket)].snapshot((int) (current - bucket)));
    }
    return result;
  }

  // Close each elapsed second before applying new traffic, including gaps during a stall.
  private Second advance(long now) {
    long next = now / 1000;
    first = Math.max(first, next - WINDOW + 1);
    if (first > current) {
      current = first;
      seconds[index(current)] = new Second();
    }
    while (current < next) {
      seconds[index(current)].oldestPendingMs = pendingAge((current + 1) * 1000);
      current++;
      seconds[index(current)] = new Second();
    }
    return seconds[index(current)];
  }

  private @Nullable Long pendingAge(long at) {
    return pending.isEmpty() ? null : Math.max(0, at - pending.firstEntry().getValue());
  }

  private static int index(long second) {
    return Math.floorMod(second, WINDOW);
  }

  private static final class Second {
    private int keepalivesSent;
    private int replies;
    private @Nullable Long lastRttMs;
    private @Nullable Long oldestPendingMs;
    private int chunksSent;
    private long outboundBytes;
    private long inboundBytes;

    ConnectionWire.Sample snapshot(int age) {
      return new ConnectionWire.Sample(
          age,
          new ConnectionWire.Keepalives(keepalivesSent, replies, lastRttMs, oldestPendingMs),
          new ConnectionWire.Traffic(chunksSent, outboundBytes, inboundBytes));
    }
  }
}
