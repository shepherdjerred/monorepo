package com.shepherdjerred.thestorm.titles.domain;

/** Progression source that unlocks a chat title. */
public enum TitleSource {
  STARTER,
  SKILL,
  POWER_LEVEL,
  TRACK,
  PLAYTIME,
  ADVANCEMENT,
  QUEST,
  ARENA,
  PERMISSION,
  /** Given to a player by a quest reward or a seasonal event. */
  GRANTED
}
