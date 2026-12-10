package com.shepherdjerred.thestorm.tracks.adapter.luckperms;

import static com.shepherdjerred.thestorm.tracks.app.Track.MECHANIC;
import static com.shepherdjerred.thestorm.tracks.app.Track.SPELLCASTER;
import static com.shepherdjerred.thestorm.tracks.domain.Progressions.owning;
import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.tracks.adapter.luckperms.LuckPermsPlan.GroupDeclaration;
import com.shepherdjerred.thestorm.tracks.adapter.luckperms.LuckPermsPlan.NodeSpec;
import com.shepherdjerred.thestorm.tracks.app.Track;
import com.shepherdjerred.thestorm.tracks.domain.TrackProgress;
import java.util.HashSet;
import java.util.List;
import org.junit.jupiter.api.Test;

final class LuckPermsPlanTest {

  @Test
  void everyTrackLevelIsDeclaredOnce() {
    var names = LuckPermsPlan.declarations().stream().map(GroupDeclaration::name).toList();

    assertThat(names).hasSize(Track.values().length * Track.MAX_LEVEL).doesNotHaveDuplicates();
  }

  @Test
  void levelOneGrantsOnlyItsPermission() {
    assertThat(LuckPermsPlan.declarations())
        .contains(
            new GroupDeclaration(
                "storm-mechanic-1", List.of(new NodeSpec.Permission("thestorm.track.mechanic.1"))));
  }

  @Test
  void higherLevelsGrantTheirPermissionAndInheritTheLevelBelow() {
    assertThat(LuckPermsPlan.declarations())
        .contains(
            new GroupDeclaration(
                "storm-spellcaster-4",
                List.of(
                    new NodeSpec.Permission("thestorm.track.spellcaster.4"),
                    new NodeSpec.Inherit("storm-spellcaster-3"))));
  }

  @Test
  void parentsAreDeclaredBeforeTheGroupsThatInheritThem() {
    var declared = new HashSet<String>();
    for (var declaration : LuckPermsPlan.declarations()) {
      for (var node : declaration.nodes()) {
        if (node instanceof NodeSpec.Inherit(var parent)) {
          assertThat(declared).as("%s before %s", parent, declaration.name()).contains(parent);
        }
      }
      declared.add(declaration.name());
    }
  }

  @Test
  void retiredTracksGroupsAreDeletedAndNeverDeclared() {
    var declared = LuckPermsPlan.declarations().stream().map(GroupDeclaration::name).toList();

    assertThat(LuckPermsPlan.retiredGroups())
        .hasSize(Track.MAX_LEVEL)
        .doesNotContainAnyElementsOf(declared);
    assertThat(LuckPermsPlan.retiredGroups()).contains("storm-engineer-1", "storm-engineer-5");
  }

  @Test
  void aPlayerInheritsOneGroupPerOwnedTrack() {
    assertThat(LuckPermsPlan.memberships(owning(MECHANIC, 3, SPELLCASTER, 1)))
        .containsExactlyInAnyOrder(
            new NodeSpec.Inherit("storm-mechanic-3"), new NodeSpec.Inherit("storm-spellcaster-1"));
  }

  @Test
  void anUntrainedPlayerInheritsNoTrackGroup() {
    assertThat(LuckPermsPlan.memberships(TrackProgress.empty())).isEmpty();
  }

  @Test
  void onlyTrackGroupMembershipsAreCleared() {
    assertThat(LuckPermsPlan.managed("storm-mechanic-3")).isTrue();
    assertThat(LuckPermsPlan.managed("storm-governor-5")).isTrue();
    assertThat(LuckPermsPlan.managed("default")).isFalse();
    assertThat(LuckPermsPlan.managed("admin")).isFalse();
    assertThat(LuckPermsPlan.managed("storm-staff")).isFalse();
    assertThat(LuckPermsPlan.managed("storm-engineer-1")).isTrue();
    assertThat(LuckPermsPlan.managed("storm-mechanic-6")).isFalse();
  }
}
