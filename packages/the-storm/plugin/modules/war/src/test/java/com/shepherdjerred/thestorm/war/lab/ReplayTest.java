package com.shepherdjerred.thestorm.war.lab;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.war.domain.Gear;
import java.util.Base64;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.json.JsonMapper;

final class ReplayTest {

  private static final String PAGE =
      "<body><script type=\"application/json\" id=\"replay\">null</script></body>";

  @Test
  void aReplayGoesIntoTheViewerWithoutEndingItsScript() {
    var page = Replay.html(PAGE, "{\"title\":\"</script>$1\"}");
    assertThat(page).isEqualTo(PAGE.replace("null", "{\"title\":\"\\u003c/script>$1\"}"));
  }

  @Test
  void aReplayHasEveryPartTheViewerReads() {
    var ground = WarLab.Ground.of(Town.hamlet(), LabMain.SHIPPED);
    var fight = new WarLab.Fight(Course.named("shelled").sized(12), Gear.MIXED, 24);
    var result = WarLab.run(ground, fight, 3);
    var replay = JsonMapper.shared().readTree(result.replay().json(result.card()));
    assertThat(replay.get("version").asInt()).isEqualTo(1);
    var map = replay.get("map");
    var columns = map.get("width").asInt() * map.get("depth").asInt();
    assertThat(Base64.getDecoder().decode(map.get("heights").asString())).hasSize(columns);
    assertThat(Base64.getDecoder().decode(map.get("colors").asString())).hasSize(columns);
    assertThat(replay.get("chunks").size()).isEqualTo(9);
    assertThat(replay.get("actors").size()).isEqualTo(20);
    var frames = replay.get("frames").values().stream().map(frame -> frame.get("t").asInt());
    assertThat(frames.toList()).startsWith(0, 5, 10).isSorted();
    var events = replay.get("events").values();
    assertThat(events.stream().map(event -> event.get("t").asInt()).toList()).isSorted();
    assertThat(events.stream().map(event -> event.get("type").asString()).toList())
        .contains("spawn", "owner", "blast", "blocks", "death")
        .endsWith("over");
  }
}
