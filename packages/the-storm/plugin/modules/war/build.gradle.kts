plugins { id("storm.module-conventions") }

dependencies {
  // Automatons fight through sndbots' battle port (sndbots.app.battle).
  implementation(project(":sndbots"))
}

// WarConfigTest parses the shipped war.yml.
tasks.test {
  inputs
      .file(rootProject.file("../server/owned/plugins/TheStorm/war.yml"))
      .withPropertyName("shippedConfig")
      .withPathSensitivity(PathSensitivity.RELATIVE)
}
