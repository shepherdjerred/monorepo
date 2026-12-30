package com.shepherdjerred.thestorm.core.updates;

import java.time.LocalDate;
import java.util.Optional;
import java.util.UUID;

/** Supplies the currently active server update letter, if a fresh release has mail enabled. */
@FunctionalInterface
public interface UpdateMailFeed {

  /**
   * One idempotent server update letter.
   *
   * @param id deterministic UUID derived from the release id so {@code Letters.post} delivers once
   * @param body plain-text letter body
   */
  record UpdateLetter(UUID id, String body) {}

  Optional<UpdateLetter> activeMail(LocalDate today);
}
