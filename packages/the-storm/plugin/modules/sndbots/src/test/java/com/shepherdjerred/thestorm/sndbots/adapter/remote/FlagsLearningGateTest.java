package com.shepherdjerred.thestorm.sndbots.adapter.remote;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.sndbots.app.learning.LearningGate;
import java.net.URI;
import java.util.UUID;
import java.util.concurrent.CompletionException;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.json.JsonMapper;

final class FlagsLearningGateTest {
  @Test
  void sendsMatchTargetingAndDistinguishesAnswersFromOutagesAndInvalidValues() throws Exception {
    var json = JsonMapper.builder().build();
    var context = new LearningGate.Context(new UUID(1, 2), "map\"name", "rwf", 123);
    try (var server = FakeFlagsServer.start();
        var gate = new FlagsLearningGate(server.baseUri(), "the-storm/beta")) {
      assertThat(gate.evaluate(context).join())
          .isEqualTo(new LearningGate.Decision(true, LearningGate.Source.FLAGS));
      var payload = json.readTree(server.lastRequest());
      assertThat(payload.path("deployment").asString()).isEqualTo("the-storm/beta");
      assertThat(payload.path("key").asString()).isEqualTo("the-storm-sndbots-learning-enabled");
      assertThat(payload.path("context").path("match").asString())
          .isEqualTo(context.match().toString());
      assertThat(payload.path("context").path("map").asString()).isEqualTo(context.map());
      assertThat(payload.path("context").path("world").asString()).isEqualTo("rwf");
      assertThat(server.lastAuthorization()).isNull();

      server.setResponse("{\"enabled\":false}");
      assertThat(gate.evaluate(context).join())
          .isEqualTo(new LearningGate.Decision(false, LearningGate.Source.FLAGS));
      for (var invalid :
          new String[] {"{}", "{\"enabled\":0}", "{\"enabled\":\"true\"}", "{\"enabled\":null}"}) {
        server.setResponse(invalid);
        assertThatThrownBy(() -> gate.evaluate(context).join())
            .isInstanceOf(CompletionException.class)
            .hasCauseInstanceOf(IllegalStateException.class);
      }
      for (int unavailable : new int[] {429, 503}) {
        server.setStatus(unavailable);
        assertThat(gate.evaluate(context).join())
            .isEqualTo(new LearningGate.Decision(false, LearningGate.Source.UNAVAILABLE));
      }
      for (int invalid : new int[] {400, 403, 404}) {
        server.setStatus(invalid);
        assertThatThrownBy(() -> gate.evaluate(context).join())
            .hasCauseInstanceOf(IllegalStateException.class);
      }
      server.stop();
      assertThat(gate.evaluate(context).join())
          .isEqualTo(new LearningGate.Decision(false, LearningGate.Source.UNAVAILABLE));
    }
  }

  @Test
  void refusesInvalidBootstrapValuesAndEnabledDefaults() {
    assertThatThrownBy(() -> new FlagsLearningGate(URI.create("ftp://flags"), "minecraft/tsmc"))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(
            () -> new FlagsLearningGate(URI.create("http://user@flags"), "minecraft/tsmc"))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> new FlagsLearningGate(URI.create("http://flags"), "staging"))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> new FlagsLearningGate(URI.create("http://flags"), "the-storm/staging"))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> new LearningGate.Decision(true, LearningGate.Source.ABSENT))
        .isInstanceOf(IllegalArgumentException.class);
  }
}
