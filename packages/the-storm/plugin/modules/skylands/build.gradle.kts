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

fun isles(name: String, about: String, action: JavaExec.() -> Unit) =
    tasks.register<JavaExec>(name) {
      group = "isles"
      description = about
      classpath = planner.runtimeClasspath
      mainClass.set("com.shepherdjerred.thestorm.skylands.planner.IslesPlanner")
      maxHeapSize = "6g"
      systemProperty("java.awt.headless", "true")
      action()
    }

isles("planIsles", "Rewrites the plan of the isles-v1 world after a change to the planner.") {
  args("plan", layout.projectDirectory.file("src/main/resources/skylands/isles-plan.txt.gz"))
}

isles("checkIsles", "Proves that the shipped plan is current and its world sound.") {
  args("check")
}

isles("drawIsles", "Draws the world: --args='map <file.png>', or look or sample.") {}
