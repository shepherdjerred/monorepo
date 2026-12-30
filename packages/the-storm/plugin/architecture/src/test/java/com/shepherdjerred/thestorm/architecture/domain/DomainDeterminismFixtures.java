package com.shepherdjerred.thestorm.architecture.domain;

import java.time.Clock;
import java.time.Instant;
import java.util.Random;
import java.util.SplittableRandom;
import java.util.UUID;
import java.util.concurrent.ThreadLocalRandom;

/** Synthetic {@code ..domain..} test fixtures for {@code DOMAIN_IS_DETERMINISTIC}. */
public final class DomainDeterminismFixtures {
  private DomainDeterminismFixtures() {}

  public static final class UsesCurrentTimeMillis {
    public long sample() {
      return System.currentTimeMillis();
    }
  }

  public static final class UsesNanoTime {
    public long sample() {
      return System.nanoTime();
    }
  }

  public static final class UsesUnseededRandom {
    public int sample() {
      return new Random().nextInt();
    }
  }

  public static final class UsesMathRandom {
    public double sample() {
      return Math.random();
    }
  }

  public static final class UsesThreadLocalRandom {
    public int sample() {
      return ThreadLocalRandom.current().nextInt();
    }
  }

  public static final class UsesRandomUuid {
    public UUID sample() {
      return UUID.randomUUID();
    }
  }

  public static final class DeterministicDomain {
    public Instant sampleClock(Clock clock) {
      return Instant.now(clock);
    }

    public int sampleSeeded(long seed) {
      return new SplittableRandom(seed).nextInt();
    }
  }
}
