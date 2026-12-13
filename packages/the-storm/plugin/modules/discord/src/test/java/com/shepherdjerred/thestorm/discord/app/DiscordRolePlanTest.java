package com.shepherdjerred.thestorm.discord.app;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.towns.app.TownRoles.RoleTown;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.Test;

final class DiscordRolePlanTest {
  @Test
  void mirrorsLinkedMembersAndOnlyConfiguredRanks() {
    var mayor = new UUID(0, 1);
    var unlinked = new UUID(0, 2);
    var town = new UUID(0, 3);
    var config = new DiscordRoleConfig("Linked", "Town · ", Map.of("builder", "Storm Builder"));
    var links = Map.of(mayor, new Links.Link(mayor, 42L, false));
    var groups = Map.of(mayor, Set.of("builder", "unconfigured"), unlinked, Set.of("builder"));

    var active =
        DiscordRolePlan.desired(
            config, links, List.of(new RoleTown(town, "Harbor", List.of(mayor, unlinked))), groups);

    assertThat(active.names())
        .containsExactlyInAnyOrderEntriesOf(
            Map.of(
                "linked",
                "Linked",
                "rank:builder",
                "Storm Builder",
                "town:" + town,
                "Town · Harbor"));
    assertThat(active.assigned())
        .containsExactlyEntriesOf(Map.of(42L, Set.of("linked", "rank:builder", "town:" + town)));
    var disbanded = DiscordRolePlan.desired(config, links, List.of(), groups);
    assertThat(disbanded.names()).doesNotContainKey("town:" + town);
    assertThat(disbanded.assigned().get(42L)).containsExactlyInAnyOrder("linked", "rank:builder");
  }
}
