plugins { id("storm.jooq-conventions") }

// The welcome back posts a letter through mail and names the player's towns.
dependencies {
  implementation(project(":mail"))
  implementation(project(":towns"))
}

// ReturningConfigTest parses the returning.yml the server ships.
tasks.test {
  inputs
      .file(rootProject.file("../server/owned/plugins/TheStorm/returning.yml"))
      .withPropertyName("shippedConfig")
      .withPathSensitivity(PathSensitivity.RELATIVE)
}
