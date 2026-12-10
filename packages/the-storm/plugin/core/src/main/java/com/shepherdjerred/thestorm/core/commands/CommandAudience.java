package com.shepherdjerred.thestorm.core.commands;

import com.fasterxml.jackson.annotation.JsonProperty;

/** Who a command is for. Staff commands never reach the player docs. */
public enum CommandAudience {
  @JsonProperty("player")
  PLAYER,
  @JsonProperty("staff")
  STAFF
}
