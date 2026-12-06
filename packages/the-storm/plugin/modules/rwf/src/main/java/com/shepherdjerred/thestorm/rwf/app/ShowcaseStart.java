package com.shepherdjerred.thestorm.rwf.app;

import com.shepherdjerred.thestorm.rwf.domain.RwfCopy;
import java.util.Optional;

/** Preflight shared by ordinary and seeded showcase starts, before either changes the lobby. */
public record ShowcaseStart(
    int maximum, boolean ready, boolean hasRoster, boolean running, int humans, boolean lobby) {

  public Optional<String> refusal(int count) {
    if (count < 2 || count > maximum) {
      return Optional.of(RwfCopy.adminShowcaseBounds());
    }
    if (!ready) {
      return Optional.of(RwfCopy.adminShowcasePreparing());
    }
    if (!hasRoster) {
      return Optional.of(RwfCopy.adminLoadtestNoRoster());
    }
    if (running) {
      return Optional.of(RwfCopy.adminShowcaseAlreadyRunning());
    }
    if (humans > 0) {
      return Optional.of(RwfCopy.adminShowcasePlayersPresent());
    }
    if (!lobby) {
      return Optional.of(RwfCopy.adminShowcaseUnderWay());
    }
    return Optional.empty();
  }
}
