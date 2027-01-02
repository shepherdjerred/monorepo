plugins { id("storm.module-conventions") }

// SkylandsConfigTest parses the generation identity shared with the image guard.
tasks.test {
  inputs
      .file(rootProject.file("../server/owned/plugins/TheStorm/skylands.json"))
      .withPropertyName("shippedConfig")
      .withPathSensitivity(PathSensitivity.RELATIVE)
}

// Plans the isles-v1 world, draws pictures of it and proves it sound. It shares the plugin's
// ground code, so there is one definition of the terrain, but it is never part of TheStorm.jar.
val planner =
    sourceSets.create("planner") {
      compileClasspath += sourceSets.main.get().output + configurations.compileClasspath.get()
      runtimeClasspath += output + compileClasspath
    }
