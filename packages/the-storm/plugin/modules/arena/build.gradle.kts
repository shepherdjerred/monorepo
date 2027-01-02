plugins { id("storm.jooq-conventions") }

// Wave rewards are paid in crystals through the economy module's Wallets port.
dependencies {
  implementation(project(":economy"))
  implementation(project(":towns"))
  // Lobbies, boss waves and runs are announced through the discord module's relay port.
  implementation(project(":discord"))
  // Lobbies, starts and finished runs are announced in game through the messages module's port.
  implementation(project(":messages"))
  testImplementation(libs.mockito)
}

// The content tests parse the arena config and content the server ships.
tasks.withType<Test>().configureEach {
  inputs
      .file(rootProject.file("../server/owned/plugins/TheStorm/towns.yml"))
      .withPropertyName("shippedTowns")
      .withPathSensitivity(PathSensitivity.RELATIVE)
  inputs
      .file(rootProject.file("../server/owned/plugins/TheStorm/arena.yml"))
      .withPropertyName("shippedConfig")
      .withPathSensitivity(PathSensitivity.RELATIVE)
  inputs
      .dir(rootProject.file("../server/owned/plugins/TheStorm/arena"))
      .withPropertyName("shippedContent")
      .withPathSensitivity(PathSensitivity.RELATIVE)
}

tasks.register<Test>("simulationTest") {
  description = "Runs complete duel scenarios with inventory restoration and history."
  group = "verification"
  testClassesDirs = sourceSets["test"].output.classesDirs
  classpath = sourceSets["test"].runtimeClasspath
  useJUnitPlatform { includeTags("simulation") }
  jvmArgs("--enable-native-access=ALL-UNNAMED")
  maxHeapSize = "512m"
}
