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
   * @param id deterministic UUID identifying the release announcement for every recipient
   * @param body plain-text letter body
   */
  record UpdateLetter(UUID id, String body) {}

  Optional<UpdateLetter> activeMail(LocalDate today);
}
