package com.shepherdjerred.thestorm.discord.app;

/** A player can opt in to each kind of Discord delivery independently. */
public enum DmCategory {
  MAIL("discord.dm_mail"),
  TICKET_REPLIES("discord.dm_ticket_replies"),
  TOWN_INVITES("discord.dm_town_invites"),
  MATCH_RESULTS("discord.dm_match_results");

  private final String setting;

  DmCategory(String setting) {
    this.setting = setting;
  }

  public String setting() {
    return setting;
  }
}
