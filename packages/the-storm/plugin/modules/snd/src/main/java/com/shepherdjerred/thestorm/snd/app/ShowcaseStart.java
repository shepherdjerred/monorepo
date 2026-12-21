package com.shepherdjerred.thestorm.snd.app;

import com.shepherdjerred.thestorm.snd.domain.SndCopy;
import java.util.Optional;

/** Preflight shared by ordinary and seeded showcase starts, before either changes the lobby. */
public record ShowcaseStart(
    int maximum, boolean ready, boolean hasRoster, boolean running, int humans, boolean lobby) {

  public Optional<String> refusal(int count) {
    if (count < 2 || count > maximum) {
      return Optional.of(SndCopy.adminShowcaseBounds());
    }
    if (!ready) {
      return Optional.of(SndCopy.adminShowcasePreparing());
    }
    if (!hasRoster) {
      return Optional.of(SndCopy.adminLoadtestNoRoster());
    }
    if (running) {
      return Optional.of(SndCopy.adminShowcaseAlreadyRunning());
    }
    if (humans > 0) {
      return Optional.of(SndCopy.adminShowcasePlayersPresent());
    }
    if (!lobby) {
      return Optional.of(SndCopy.adminShowcaseUnderWay());
    }
    return Optional.empty();
  }
}
