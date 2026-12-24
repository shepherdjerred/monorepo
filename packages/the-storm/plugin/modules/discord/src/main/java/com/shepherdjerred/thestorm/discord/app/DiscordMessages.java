package com.shepherdjerred.thestorm.discord.app;

import com.shepherdjerred.thestorm.discord.domain.MessageTemplate;
import java.util.List;

/**
 * What the bot posts, from {@code discord.yml}. Each message is Discord markdown with {@code
 * {name}} placeholders; the values are escaped.
 *
 * @param chat a Global chat line: {@code {player}}, {@code {message}}
 * @param channelChat a non-Global relayed chat line: {@code {channel}}, {@code {player}}, {@code
 *     {message}}
 * @param join a player joined: {@code {player}}
 * @param firstJoin a player joined for the first time: {@code {player}}
 * @param leave a player left: {@code {player}}
 * @param death a death: {@code {message}}, the game's death message
 * @param advancement an advancement: {@code {player}}, {@code {advancement}}
 * @param start the server came online
 * @param stop the server is stopping, briefly restarting for an update
 * @param list the {@code /list} reply: {@code {count}}, {@code {players}}
 * @param listEmpty the {@code /list} reply when nobody is online
 * @param ticketOpened the owner DM for a newly filed ticket: {@code {id}}, {@code {server}}, {@code
 *     {category}}, {@code {priority}}, {@code {reporter}}, {@code {location}}, {@code {text}}
 * @param ticketEscalated the owner DM for a ticket needing human review: the same placeholders
 * @param ticketReopened the owner DM for a reopened ticket: the same placeholders
 * @param ticketTriaged the owner DM for a ticket triage result: the same placeholders and {@code
 *     {evidence}}
 * @param staffWarning the owner DM for a staff {@code /warn}: {@code {target}}, {@code {issuer}},
 *     {@code {reason}}, {@code {delivery}} (whether the player saw it at once or on next join)
 * @param rwfLobbyOpened a Search and Destroy lobby opened: {@code {player}}
 * @param rwfStarted a Search and Destroy match began with humans: {@code {map}}, {@code {players}}
 * @param rwfDeath a human-involved Search and Destroy kill or death: {@code {message}}
 * @param rwfKillstreak a human reached a 3+ killstreak: {@code {player}}, {@code {kills}}
 * @param rwfKillstreakReward a human reached a 3+ killstreak and earned a reward: {@code {player}},
 *     {@code {kills}}, {@code {reward}}
 * @param rwfBombArmed a human armed a bomb or nuke: {@code {players}}, {@code {target}}
 * @param rwfBombDefused a human defused a bomb or nuke: {@code {players}}, {@code {target}}
 * @param rwfBombExploded a human-involved bomb or nuke exploded: {@code {team}}, {@code {bomb}}
 * @param rwfLastManStanding a human is last man standing: {@code {player}}, {@code {team}}
 * @param rwfWon a Search and Destroy match was won: {@code {map}}, {@code {team}}, {@code
 *     {winners}}, {@code {duration}}
 * @param rwfDraw a Search and Destroy match ended in a draw: {@code {map}}, {@code {players}},
 *     {@code {duration}}
 * @param arenaLobbyOpened an arena lobby opened: {@code {arena}}, {@code {player}}
 * @param arenaBossWave a rewarding arena boss wave began: {@code {arena}}, {@code {wave}}, {@code
 *     {boss}}
 * @param arenaRunEnded an arena run ended: {@code {arena}}, {@code {tier}}, {@code {wave}}, {@code
 *     {players}}
 * @param arenaRecord an arena run beat the arena's best wave: the same placeholders
 * @param townFounded a town was founded: {@code {town}}, {@code {player}}
 * @param townGrew a town reached a claim milestone: {@code {town}}, {@code {claims}}
 * @param questMilestone a story or questline quest was completed: {@code {player}}, {@code {quest}}
 * @param skillMilestone a skill reached a milestone level: {@code {player}}, {@code {skill}},
 *     {@code {level}}
 * @param seasonalActive a seasonal event is running as the server starts: {@code {event}}, {@code
 *     {until}}
 */
public record DiscordMessages(
    String chat,
    String channelChat,
    String join,
    String firstJoin,
    String leave,
    String death,
    String advancement,
    String start,
    String stop,
    String list,
    String listEmpty,
    String ticketOpened,
    String ticketEscalated,
    String ticketReopened,
    String ticketTriaged,
    String staffWarning,
    String rwfLobbyOpened,
    String rwfStarted,
    String rwfDeath,
    String rwfKillstreak,
    String rwfKillstreakReward,
    String rwfBombArmed,
    String rwfBombDefused,
    String rwfBombExploded,
    String rwfLastManStanding,
    String rwfWon,
    String rwfDraw,
    String arenaLobbyOpened,
    String arenaBossWave,
    String arenaRunEnded,
    String arenaRecord,
    String townFounded,
    String townGrew,
    String questMilestone,
    String skillMilestone,
    String seasonalActive) {

  private static final List<String> TICKET_PLACEHOLDERS =
      List.of("id", "server", "category", "priority", "reporter", "location", "text");

  public DiscordMessages {
    chatTemplate(chat);
    channelChatTemplate(channelChat);
    playerTemplate(join);
    playerTemplate(firstJoin);
    playerTemplate(leave);
    deathTemplate(death);
    advancementTemplate(advancement);
    fixed(start);
    fixed(stop);
    listTemplate(list);
    fixed(listEmpty);
    ticketTemplate(ticketOpened);
    ticketTemplate(ticketEscalated);
    ticketTemplate(ticketReopened);
    ticketTriagedTemplate(ticketTriaged);
    staffWarningTemplate(staffWarning);
    playerTemplate(rwfLobbyOpened);
    rwfStartedTemplate(rwfStarted);
    deathTemplate(rwfDeath);
    rwfKillstreakTemplate(rwfKillstreak);
    rwfKillstreakRewardTemplate(rwfKillstreakReward);
    rwfBombActionTemplate(rwfBombArmed);
    rwfBombActionTemplate(rwfBombDefused);
    rwfBombExplodedTemplate(rwfBombExploded);
    rwfLastManStandingTemplate(rwfLastManStanding);
    rwfWonTemplate(rwfWon);
    rwfDrawTemplate(rwfDraw);
    arenaLobbyTemplate(arenaLobbyOpened);
    arenaBossWaveTemplate(arenaBossWave);
    arenaRunTemplate(arenaRunEnded);
    arenaRunTemplate(arenaRecord);
    townFoundedTemplate(townFounded);
    townGrewTemplate(townGrew);
    questMilestoneTemplate(questMilestone);
    skillMilestoneTemplate(skillMilestone);
    seasonalTemplate(seasonalActive);
  }

  MessageTemplate chatTemplate() {
    return chatTemplate(chat);
  }

  MessageTemplate channelChatTemplate() {
    return channelChatTemplate(channelChat);
  }

  MessageTemplate joinTemplate() {
    return playerTemplate(join);
  }

  MessageTemplate firstJoinTemplate() {
    return playerTemplate(firstJoin);
  }

  MessageTemplate leaveTemplate() {
    return playerTemplate(leave);
  }

  MessageTemplate deathTemplate() {
    return deathTemplate(death);
  }

  MessageTemplate advancementTemplate() {
    return advancementTemplate(advancement);
  }

  MessageTemplate listTemplate() {
    return listTemplate(list);
  }

  MessageTemplate listEmptyTemplate() {
    return fixed(listEmpty);
  }

  MessageTemplate ticketOpenedTemplate() {
    return ticketTemplate(ticketOpened);
  }

  MessageTemplate ticketEscalatedTemplate() {
    return ticketTemplate(ticketEscalated);
  }

  MessageTemplate ticketReopenedTemplate() {
    return ticketTemplate(ticketReopened);
  }

  MessageTemplate ticketTriagedTemplate() {
    return ticketTriagedTemplate(ticketTriaged);
  }

  MessageTemplate staffWarningTemplate() {
    return staffWarningTemplate(staffWarning);
  }

  MessageTemplate rwfLobbyOpenedTemplate() {
    return playerTemplate(rwfLobbyOpened);
  }

  MessageTemplate rwfStartedTemplate() {
    return rwfStartedTemplate(rwfStarted);
  }

  MessageTemplate rwfDeathTemplate() {
    return deathTemplate(rwfDeath);
  }

  MessageTemplate rwfKillstreakTemplate() {
    return rwfKillstreakTemplate(rwfKillstreak);
  }

  MessageTemplate rwfKillstreakRewardTemplate() {
    return rwfKillstreakRewardTemplate(rwfKillstreakReward);
  }

  MessageTemplate rwfBombArmedTemplate() {
    return rwfBombActionTemplate(rwfBombArmed);
  }

  MessageTemplate rwfBombDefusedTemplate() {
    return rwfBombActionTemplate(rwfBombDefused);
  }

  MessageTemplate rwfBombExplodedTemplate() {
    return rwfBombExplodedTemplate(rwfBombExploded);
  }

  MessageTemplate rwfLastManStandingTemplate() {
    return rwfLastManStandingTemplate(rwfLastManStanding);
  }

  MessageTemplate rwfWonTemplate() {
    return rwfWonTemplate(rwfWon);
  }

  MessageTemplate rwfDrawTemplate() {
    return rwfDrawTemplate(rwfDraw);
  }

  MessageTemplate arenaLobbyOpenedTemplate() {
    return arenaLobbyTemplate(arenaLobbyOpened);
  }

  MessageTemplate arenaBossWaveTemplate() {
    return arenaBossWaveTemplate(arenaBossWave);
  }

  MessageTemplate arenaRunEndedTemplate() {
    return arenaRunTemplate(arenaRunEnded);
  }

  MessageTemplate arenaRecordTemplate() {
    return arenaRunTemplate(arenaRecord);
  }

  MessageTemplate townFoundedTemplate() {
    return townFoundedTemplate(townFounded);
  }

  MessageTemplate townGrewTemplate() {
    return townGrewTemplate(townGrew);
  }

  MessageTemplate questMilestoneTemplate() {
    return questMilestoneTemplate(questMilestone);
  }

  MessageTemplate skillMilestoneTemplate() {
    return skillMilestoneTemplate(skillMilestone);
  }

  MessageTemplate seasonalActiveTemplate() {
    return seasonalTemplate(seasonalActive);
  }

  private static MessageTemplate chatTemplate(String source) {
    return new MessageTemplate(source, List.of("player", "message"));
  }

  private static MessageTemplate channelChatTemplate(String source) {
    return new MessageTemplate(source, List.of("channel", "player", "message"));
  }

  private static MessageTemplate playerTemplate(String source) {
    return new MessageTemplate(source, List.of("player"));
  }

  private static MessageTemplate deathTemplate(String source) {
    return new MessageTemplate(source, List.of("message"));
  }

  private static MessageTemplate advancementTemplate(String source) {
    return new MessageTemplate(source, List.of("player", "advancement"));
  }

  private static MessageTemplate listTemplate(String source) {
    return new MessageTemplate(source, List.of("count", "players"));
  }

  private static MessageTemplate ticketTemplate(String source) {
    return new MessageTemplate(source, TICKET_PLACEHOLDERS);
  }

  private static MessageTemplate ticketTriagedTemplate(String source) {
    var placeholders = new java.util.ArrayList<>(TICKET_PLACEHOLDERS);
    placeholders.add("evidence");
    return new MessageTemplate(source, placeholders);
  }

  private static MessageTemplate staffWarningTemplate(String source) {
    return new MessageTemplate(source, List.of("target", "issuer", "reason", "delivery"));
  }

  private static MessageTemplate rwfStartedTemplate(String source) {
    return new MessageTemplate(source, List.of("map", "players"));
  }

  private static MessageTemplate rwfKillstreakTemplate(String source) {
    return new MessageTemplate(source, List.of("player", "kills"));
  }

  private static MessageTemplate rwfKillstreakRewardTemplate(String source) {
    return new MessageTemplate(source, List.of("player", "kills", "reward"));
  }

  private static MessageTemplate rwfBombActionTemplate(String source) {
    return new MessageTemplate(source, List.of("players", "target"));
  }

  private static MessageTemplate rwfBombExplodedTemplate(String source) {
    return new MessageTemplate(source, List.of("team", "bomb"));
  }

  private static MessageTemplate rwfLastManStandingTemplate(String source) {
    return new MessageTemplate(source, List.of("player", "team"));
  }

  private static MessageTemplate rwfWonTemplate(String source) {
    return new MessageTemplate(source, List.of("map", "team", "winners", "duration"));
  }

  private static MessageTemplate rwfDrawTemplate(String source) {
    return new MessageTemplate(source, List.of("map", "players", "duration"));
  }

  private static MessageTemplate arenaLobbyTemplate(String source) {
    return new MessageTemplate(source, List.of("arena", "player"));
  }

  private static MessageTemplate arenaBossWaveTemplate(String source) {
    return new MessageTemplate(source, List.of("arena", "wave", "boss"));
  }

  private static MessageTemplate arenaRunTemplate(String source) {
    return new MessageTemplate(source, List.of("arena", "tier", "wave", "players"));
  }

  private static MessageTemplate townFoundedTemplate(String source) {
    return new MessageTemplate(source, List.of("town", "player"));
  }

  private static MessageTemplate townGrewTemplate(String source) {
    return new MessageTemplate(source, List.of("town", "claims"));
  }

  private static MessageTemplate questMilestoneTemplate(String source) {
    return new MessageTemplate(source, List.of("player", "quest"));
  }

  private static MessageTemplate skillMilestoneTemplate(String source) {
    return new MessageTemplate(source, List.of("player", "skill", "level"));
  }

  private static MessageTemplate seasonalTemplate(String source) {
    return new MessageTemplate(source, List.of("event", "until"));
  }

  private static MessageTemplate fixed(String source) {
    return new MessageTemplate(source, List.of());
  }
}
