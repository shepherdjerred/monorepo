package com.shepherdjerred.thestorm.core.settings;

import java.net.URI;
import java.util.function.BooleanSupplier;

/** Public settings destination and the plugin rollout decision. Sign-in links remain private. */
public record SettingsWebPage(URI destination, BooleanSupplier enabled) {
  public boolean available() {
    return enabled.getAsBoolean();
  }
}
