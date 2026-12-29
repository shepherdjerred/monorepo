package com.shepherdjerred.thestorm.friends.domain;

/**
 * One player's friend switches.
 *
 * @param notifyOnline whether they hear when a friend comes online or leaves
 * @param tpaAuto whether a friend's {@code /tpa} to them is accepted without asking
 */
public record FriendSettings(boolean notifyOnline, boolean tpaAuto, boolean suggestions) {
  public FriendSettings(boolean notifyOnline, boolean tpaAuto) {
    this(notifyOnline, tpaAuto, true);
  }

  /** A player who never changed a switch: notices on, auto-accept off. */
  public static final FriendSettings DEFAULT = new FriendSettings(true, false);

  public FriendSettings withNotifyOnline(boolean on) {
    return new FriendSettings(on, tpaAuto, suggestions);
  }

  public FriendSettings withTpaAuto(boolean on) {
    return new FriendSettings(notifyOnline, on, suggestions);
  }

  public FriendSettings withSuggestions(boolean on) {
    return new FriendSettings(notifyOnline, tpaAuto, on);
  }
}
