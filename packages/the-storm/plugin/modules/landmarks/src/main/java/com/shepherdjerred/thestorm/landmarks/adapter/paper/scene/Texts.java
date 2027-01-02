package com.shepherdjerred.thestorm.landmarks.adapter.paper.scene;

import com.shepherdjerred.thestorm.landmarks.domain.LandmarksCopy;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/** Copy that the settings name by id. */
public final class Texts {
  private static final String IS = " = ";

  public static final Texts STEPS = new Texts(LandmarksCopy.stepNames());
  public static final Texts STEP_HINTS = new Texts(LandmarksCopy.stepHints());
  public static final Texts SAFE = new Texts(LandmarksCopy.climbSafe());
  public static final Texts TOPS = new Texts(LandmarksCopy.climbTops());
  public static final Texts WAVES = new Texts(LandmarksCopy.waveNames());
  public static final Texts WAVE_HINTS = new Texts(LandmarksCopy.waveHints());
  public static final Texts MOBS = new Texts(LandmarksCopy.mobNames());

  private final Map<String, String> byId = new HashMap<>();

  private Texts(List<String> lines) {
    for (var line : lines) {
      var at = line.indexOf(IS);
      if (at < 0) throw new IllegalStateException("Expected id = text: " + line);
      byId.put(line.substring(0, at), line.substring(at + IS.length()));
    }
  }

  public String of(String id) {
    var text = byId.get(id);
    if (text == null) throw new IllegalStateException("No copy for " + id);
    return text;
  }
}
