package com.shepherdjerred.thestorm.voice.domain;

/** Simple Voice Chat group isolation modes mapped to bounded telemetry labels. */
public enum VoiceGroupKind {
  NORMAL("normal"),
  OPEN("open"),
  ISOLATED("isolated");

  private final String wireLabel;

  VoiceGroupKind(String wireLabel) {
    this.wireLabel = wireLabel;
  }

  public String wireLabel() {
    return wireLabel;
  }
}
