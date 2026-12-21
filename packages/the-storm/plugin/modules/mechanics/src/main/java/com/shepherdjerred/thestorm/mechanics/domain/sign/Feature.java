package com.shepherdjerred.thestorm.mechanics.domain.sign;

import com.shepherdjerred.thestorm.mechanics.domain.MechanicsCopy;

/**
 * One unlockable Mechanic-track feature. Each has its own section in {@code mechanics.yml} with an
 * on/off switch and the track level it needs.
 */
public enum Feature {
  HIDDEN_SWITCH(MechanicsCopy.featureHiddenSwitch()),
  LIGHT_SWITCH(MechanicsCopy.featureLightSwitch()),
  COOKING_POT(MechanicsCopy.featureCookingPot()),
  BLOCK_DROPS(MechanicsCopy.featureBlockDrops()),
  ELEVATOR(MechanicsCopy.featureElevator()),
  BRIDGE(MechanicsCopy.featureBridge()),
  GATE(MechanicsCopy.featureGate()),
  DOOR(MechanicsCopy.featureDoor()),
  SIGN_COPIER(MechanicsCopy.featureSignCopier()),
  PAINTING_SWITCHER(MechanicsCopy.featurePaintingSwitcher()),
  CRUSH(MechanicsCopy.featureCrush()),
  BOUNCE(MechanicsCopy.featureBounce()),
  SUPER_STICKY(MechanicsCopy.featureSuperSticky()),
  SUPER_PUSH(MechanicsCopy.featureSuperPush());

  private final String displayName;

  Feature(String displayName) {
    this.displayName = displayName;
  }

  /** The name players see, also the label of the feature's messages. */
  public String displayName() {
    return displayName;
  }
}
