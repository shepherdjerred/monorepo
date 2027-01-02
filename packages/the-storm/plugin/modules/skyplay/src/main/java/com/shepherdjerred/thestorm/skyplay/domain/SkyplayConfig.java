package com.shepherdjerred.thestorm.skyplay.domain;

import com.shepherdjerred.thestorm.skyplay.domain.fishing.FishingConfig;
import com.shepherdjerred.thestorm.skyplay.domain.race.RacesConfig;

/** {@code skyplay.json}: every number of the Skylands activities. */
public record SkyplayConfig(FishingConfig fishing, RacesConfig races) {}
