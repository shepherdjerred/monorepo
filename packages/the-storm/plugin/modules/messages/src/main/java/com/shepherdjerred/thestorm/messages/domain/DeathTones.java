package com.shepherdjerred.thestorm.messages.domain;

import java.util.List;
import java.util.random.RandomGenerator;

/** Three editorial voices, with the same broadcast mix regardless of list sizes. */
public record DeathTones(TemplatePool plain, TemplatePool playful, TemplatePool throwback) {

  public enum Tone {
    PLAIN,
    PLAYFUL,
    THROWBACK;

    static Tone draw(RandomGenerator random) {
      int roll = random.nextInt(100);
      if (roll < 50) {
        return PLAIN;
      }
      return roll < 85 ? PLAYFUL : THROWBACK;
    }
  }

  TemplatePool pool(Tone tone) {
    return switch (tone) {
      case PLAIN -> plain;
      case PLAYFUL -> playful;
      case THROWBACK -> throwback;
    };
  }

  public List<TemplatePool> pools() {
    return List.of(plain, playful, throwback);
  }
}
