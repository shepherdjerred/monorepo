package com.shepherdjerred.thestorm.towns.domain.protection;

/** How far a town trusts a player on its land. */
public enum TrustLevel {
  /** Runs the town: may do anything on its land. */
  OWNER,
  /** A member: may do anything on the town's land except what flags forbid everyone. */
  TRUSTED,
  /**
   * A guest builder (a guest pass, or a member of an allied town): may place blocks and break
   * blocks they placed, but not touch the town's own blocks, containers, or animals.
   */
  GUEST,
  /** Anyone else: limited to what the claim's public flags allow. */
  OUTSIDER,
}
