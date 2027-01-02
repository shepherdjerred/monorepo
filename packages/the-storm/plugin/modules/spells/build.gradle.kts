plugins { id("storm.jooq-conventions") }

// Spells are gated by the Spellcaster track's level permissions.
dependencies {
  implementation(project(":tracks"))
  // Allies for helpful spells: town membership through the towns module's TownMembership port.
  implementation(project(":towns"))
}

// SpellsConfigTest parses the spells.yml the server ships.
val shippedConfig = file("../../../server/owned/plugins/TheStorm/spells.yml")

tasks.test {
  inputs
      .file(shippedConfig)
      .withPropertyName("shippedConfig")
      .withPathSensitivity(PathSensitivity.RELATIVE)
  systemProperty("thestorm.spells.config", shippedConfig.relativeTo(workingDir).path)
}
