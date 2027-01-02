package com.shepherdjerred.thestorm.core.snapshot;

import java.util.UUID;

/**
 * Whose belongings are stored away while they play something else. A module that hands out items on
 * its own accord leaves these players alone: what they carry now is not theirs. Main thread only.
 */
@FunctionalInterface
public interface StoredBelongings {
  boolean of(UUID player);
}
