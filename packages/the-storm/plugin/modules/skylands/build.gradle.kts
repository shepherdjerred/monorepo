plugins { id("storm.jooq-conventions") }

dependencies { testImplementation(libs.mockito) }

// SkylandsConfigTest parses the generation identity shared with the image guard, and
// RareFindsConfigTest the rarity the server ships.
tasks.test {
  inputs
      .file(rootProject.file("../server/owned/plugins/TheStorm/skylands.json"))
      .withPropertyName("shippedConfig")
      .withPathSensitivity(PathSensitivity.RELATIVE)
  inputs
      .file(rootProject.file("../server/owned/plugins/TheStorm/rare-finds.yml"))
      .withPropertyName("shippedRarity")
      .withPathSensitivity(PathSensitivity.RELATIVE)
}
