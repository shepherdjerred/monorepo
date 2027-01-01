package com.shepherdjerred.thestorm.skylands.adapter.remote;

import com.shepherdjerred.thestorm.core.flags.FlagSnapshots;
import com.shepherdjerred.thestorm.skylands.domain.SkylandsAccess;
import java.util.concurrent.CompletableFuture;
import tools.jackson.databind.DeserializationFeature;
import tools.jackson.databind.json.JsonMapper;

/** Reads the Skylands access list from its managed flag. */
public final class FlagsSkylandsAccess {
  private static final String FLAG_KEY = "the-storm-skylands-access";
  private static final JsonMapper JSON =
      JsonMapper.builder()
          .enable(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES)
          .enable(DeserializationFeature.FAIL_ON_MISSING_CREATOR_PROPERTIES)
          .build();

  private final FlagSnapshots flags;

  public FlagsSkylandsAccess(FlagSnapshots flags) {
    this.flags = flags;
  }

  public CompletableFuture<SkylandsAccess> read() {
    return flags
        .variant(FLAG_KEY)
        .thenApply(value ->
            JSON.readValue(
                value.orElseThrow(() -> new IllegalStateException("No flag named " + FLAG_KEY)),
                SkylandsAccess.class));
  }
}
