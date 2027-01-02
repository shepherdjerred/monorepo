plugins { id("storm.module-conventions") }

dependencies {
  // Automatons fight through sndbots' battle port (sndbots.app.battle).
  implementation(project(":sndbots"))
  // The lab fights whole wars with sndbots' headless simulator.
  testImplementation(testFixtures(project(":sndbots")))
}

// The shipped rules and bots, which WarConfigTest and the lab read.
val shipped = rootProject.file("../server/owned/plugins/TheStorm")

fun Test.shippedConfig() {
  inputs
      .files(
          shipped.resolve("war.yml"),
          shipped.resolve("sndbots.yml"),
          fileTree(shipped.resolve("sndbots/personalities")),
      )
      .withPropertyName("shippedConfig")
      .withPathSensitivity(PathSensitivity.RELATIVE)
}

tasks.test { shippedConfig() }

// The wars tagged "simulation", which PR `test` excludes: extended tier (`test:extended:jvm`).
tasks.register<Test>("simulationTest") {
  description = "Fights whole wars without a server and checks how they go."
  group = "verification"
  testClassesDirs = sourceSets["test"].output.classesDirs
  classpath = sourceSets["test"].runtimeClasspath
  useJUnitPlatform { includeTags("simulation") }
  jvmArgs("--enable-native-access=ALL-UNNAMED")
  maxHeapSize = "512m"
  shippedConfig()
}

// gradle :war:lab --args="drill --seeds 8 --replay /tmp/replays"
tasks.register<JavaExec>("lab") {
  description = "Fights wars without a server and prints how they went."
  group = "verification"
  classpath = sourceSets["test"].runtimeClasspath
  mainClass = "com.shepherdjerred.thestorm.war.lab.LabMain"
  maxHeapSize = "3g"
}
