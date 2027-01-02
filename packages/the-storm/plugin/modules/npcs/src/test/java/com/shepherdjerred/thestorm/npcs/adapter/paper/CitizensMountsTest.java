package com.shepherdjerred.thestorm.npcs.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import java.util.List;
import net.citizensnpcs.api.npc.MetadataStore;
import net.citizensnpcs.api.npc.NPC;
import org.bukkit.entity.Boat;
import org.bukkit.entity.Player;
import org.jspecify.annotations.Nullable;
import org.junit.jupiter.api.Test;

/** After a restart an NPC can have two bodies, each in its own boat. */
final class CitizensMountsTest {

  private static NPC npc(String key, String id) {
    NPC npc = mock();
    MetadataStore data = mock();
    when(npc.data()).thenReturn(data);
    when(data.get(key)).thenReturn(id);
    return npc;
  }

  private static NPC boat(String owner, int entityId) {
    var npc = npc(CitizensBodies.MOUNT_OWNER, owner);
    Boat boat = mock();
    when(boat.getEntityId()).thenReturn(entityId);
    when(npc.isSpawned()).thenReturn(true);
    when(npc.getEntity()).thenReturn(boat);
    return npc;
  }

  private static NPC rider(String id, @Nullable NPC boat) {
    var npc = npc(CitizensBodies.OWNER, id);
    Player body = mock();
    when(npc.getEntity()).thenReturn(body);
    if (boat != null) {
      var vehicle = boat.getEntity();
      when(body.getVehicle()).thenReturn(vehicle);
    }
    return npc;
  }

  @Test
  void anExtraTakesOnlyItsOwnBoat() {
    var keptBoat = boat("finn", 1);
    var extraBoat = boat("finn", 2);
    var kept = rider("finn", keptBoat);
    var extra = rider("finn", extraBoat);

    assertThat(CitizensMounts.leavingWith(extra, List.of(kept, keptBoat, extra, extraBoat)))
        .containsExactly(extraBoat);
  }

  @Test
  void anExtraWithoutABoatLeavesTheOtherBoatAlone() {
    var keptBoat = boat("finn", 1);
    var kept = rider("finn", keptBoat);
    var extra = rider("finn", null);

    assertThat(CitizensMounts.leavingWith(extra, List.of(kept, keptBoat, extra))).isEmpty();
  }

  @Test
  void theLastBodyTakesEveryBoatOfItsNpcButNoOther() {
    var ridden = boat("finn", 1);
    var left = boat("finn", 2);
    var other = boat("nora", 3);
    var finn = rider("finn", ridden);

    assertThat(CitizensMounts.leavingWith(finn, List.of(finn, ridden, left, other)))
        .containsExactly(ridden, left);
  }
}
