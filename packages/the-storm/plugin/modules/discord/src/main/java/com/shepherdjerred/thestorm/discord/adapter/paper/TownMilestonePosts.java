package com.shepherdjerred.thestorm.discord.adapter.paper;

import com.shepherdjerred.thestorm.core.players.Humans;
import com.shepherdjerred.thestorm.core.players.PlayerVisibility;
import com.shepherdjerred.thestorm.discord.app.DiscordRelay;
import com.shepherdjerred.thestorm.discord.app.DmCategory;
import com.shepherdjerred.thestorm.discord.app.PublicLinks;
import com.shepherdjerred.thestorm.towns.app.TownMilestones;
import com.shepherdjerred.thestorm.towns.app.TownRead;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.logger.slf4j.ComponentLogger;
import org.bukkit.Server;

/**
 * Posts saved town foundings and growth. A town founded by a hidden or offline founder is not
 * announced. Main thread; failures are logged, never thrown.
 */
public final class TownMilestonePosts {

  private final DiscordRelay relay;
  private final Server server;
  private final TownRead towns;
  private final ComponentLogger logger;

  public TownMilestonePosts(
      DiscordRelay relay, Server server, TownRead towns, ComponentLogger logger) {
    this.relay = relay;
    this.server = server;
    this.towns = towns;
    this.logger = logger;
  }

  public void accept(TownMilestones.Milestone milestone) {
    try {
      switch (milestone) {
        case TownMilestones.Milestone.Founded(var town, var founder) -> {
          var player = server.getPlayer(founder);
          if (player != null && Humans.isHuman(player) && !PlayerVisibility.hidden(player)) {
            relay.onTownFounded(town, founder, player.getName(), mapLink(town));
          }
        }
        case TownMilestones.Milestone.Grew(var townId, var town, var claims) ->
            relay.onTownGrew(townId, town, claims, mapLink(town));
        case TownMilestones.Milestone.Joined ignored -> {}
        case TownMilestones.Milestone.CampFounded ignored -> {}
        case TownMilestones.Milestone.Chartered ignored -> {}
        case TownMilestones.Milestone.InvitationAccepted ignored -> {}
        case TownMilestones.Milestone.Invited(var town, var invitee) ->
            relay.notifyPlayer(
                invitee,
                DmCategory.TOWN_INVITES,
                "You were invited to "
                    + DiscordRelay.escape(town)
                    + ". Use `/town accept` in game and select the town.");
      }
    } catch (RuntimeException e) {
      logger.error(Component.text("discord: posting a town milestone failed"), e);
    }
  }

  private String mapLink(String town) {
    return towns.mapPoint(town).map(PublicLinks::mapAt).orElse(PublicLinks.MAP);
  }
}
