import java.nio.file.Path

plugins {
  id("storm.jooq-conventions")
  // The headless simulator, which the war module's lab runs battles in as well.
  `java-test-fixtures`
}

dependencies {
  // Bots fill rwf matches through its app ports (BotBodies, BotActions, MatchView, MatchEvents).
  implementation(project(":snd"))
  // Bots talk through chat's NpcChat, so their lines meet the same routing, ignores and filters.
  implementation(project(":chat"))
  implementation(libs.onnxruntime)
  // Citizens is a runtime plugin (server/plugins.json); only rwfbots.adapter.citizens
  // may use it here (architecture tests). Non-transitive: the plugin jar is the API.
  compileOnly(libs.citizens) { isTransitive = false }
  testCompileOnly(libs.citizens) { isTransitive = false }
  // The simulator plays by the same rule code as the plugin.
  testFixturesCompileOnly(libs.jspecify)
  testFixturesCompileOnly(libs.paper.api)
  testFixturesImplementation(project(":core"))
  testFixturesImplementation(project(":snd"))
}

// Bundle the single neutral contracts consumed by Python/TypeScript and Java promotion.
tasks.processResources {
  from(rootProject.file("../tools/learning/evaluation.json")) {
    rename { "rwf-strength-evaluation.json" }
  }
  from(rootProject.file("../tools/learning/maps/protocol.json")) {
    rename { "rwf-training-maps.json" }
  }
}

// The shipped personality files and sndbots.yml are parsed by tests, so they are test inputs.
val shippedPersonalities = file("../../../server/owned/plugins/TheStorm/sndbots/personalities")
val shippedConfig = file("../../../server/owned/plugins/TheStorm/sndbots.yml")
// The training yard's baked nav artifact: the headless sim plays on it as well as SyntheticMap.
val trainingYardNav =
    file("../../../server/owned/plugins/TheStorm/snd/maps/training-yard/nav.sndnav")
// Shipped maps the sim plays on: live bots were recorded stuck on most, and the run-hop test runs
// routes on valley as well.
val shippedMaps = file("../../../server/owned/plugins/TheStorm/snd/maps")
val stuckSpotNavs =
    listOf(
            "the-harshest-harvest",
            "miner-dispute",
            "cloned-balance",
            "hemispheres",
            "floating-isles",
            "valley",
            "cors-path",
            "perfect-balance",
        )
        .map { shippedMaps.resolve("$it/nav.sndnav") }

// Shipped content and the actor-parity fixture, for the unit suite and the local simulations.
fun Test.rwfbotsFixtures() {
  dependsOn("prepareActorParity")
  // The nav artifacts are not in Git; snd/nav-manifest.json names them and this fetches them.
  dependsOn(":rwfmap:fetchRwfNavs")
  inputs
      .dir(layout.buildDirectory.dir("actor-parity"))
      .withPropertyName("actorParity")
      .withPathSensitivity(PathSensitivity.RELATIVE)
  inputs
      .dir(shippedPersonalities)
      .withPropertyName("shippedPersonalities")
      .withPathSensitivity(PathSensitivity.RELATIVE)
  inputs
      .file(shippedConfig)
      .withPropertyName("shippedConfig")
      .withPathSensitivity(PathSensitivity.RELATIVE)
  systemProperty("thestorm.rwfbots.personalities", shippedPersonalities.relativeTo(workingDir).path)
  inputs
      .file(trainingYardNav)
      .withPropertyName("trainingYardNav")
      .withPathSensitivity(PathSensitivity.RELATIVE)
  systemProperty("thestorm.rwfbots.config", shippedConfig.relativeTo(workingDir).path)
  systemProperty("thestorm.rwfbots.trainingYardNav", trainingYardNav.relativeTo(workingDir).path)
  inputs
      .files(stuckSpotNavs)
      .withPropertyName("stuckSpotNavs")
      .withPathSensitivity(PathSensitivity.RELATIVE)
  systemProperty("thestorm.rwfbots.shippedMaps", shippedMaps.relativeTo(workingDir).path)
  systemProperty(
      "thestorm.rwfbots.actorParity",
      layout.buildDirectory.dir("actor-parity").get().asFile.relativeTo(workingDir).path,
  )
}

tasks.test { rwfbotsFixtures() }

// The whole-match simulations tagged "simulation": extended-tier headless acceptance
// (`test:extended:jvm` locally and nightly `ci-extended-verify`); PR `test` excludes them.
tasks.register<Test>("simulationTest") {
  description = "Runs the headless whole-match bot simulations."
  group = "verification"
  testClassesDirs = sourceSets["test"].output.classesDirs
  classpath = sourceSets["test"].runtimeClasspath
  useJUnitPlatform { includeTags("simulation") }
  jvmArgs("--enable-native-access=ALL-UNNAMED")
  maxHeapSize = "512m"
  maxParallelForks = (Runtime.getRuntime().availableProcessors() / 2).coerceAtLeast(1)
  rwfbotsFixtures()
}

val prepareActorParity =
    tasks.register<Exec>("prepareActorParity") {
      val learning = rootProject.file("../tools/learning")
      val output = layout.buildDirectory.dir("actor-parity")
      inputs
          .files(
              fileTree(learning) {
                include(
                    "*.py",
                    "*.json",
                    "*.toml",
                    "*.lock",
                    "promotion/*.py",
                    "map_selection/*.py",
                    "maps/*.json",
                )
              },
          )
          .withPropertyName("pythonActorTools")
          .withPathSensitivity(PathSensitivity.RELATIVE)
      inputs
          .files(
              "src/main/resources/rwf-combat-v1.tsv",
              "src/main/resources/rwf-duel.json",
              "src/main/resources/rwf-actor-parity.json",
          )
          .withPropertyName("actorContracts")
          .withPathSensitivity(PathSensitivity.RELATIVE)
      outputs.dir(output)
      doFirst {
        val generated = output.get().asFile
        check(!generated.exists() || generated.deleteRecursively()) {
          "Could not clear generated actor parity fixture"
        }
      }
      environment("PYTHONUTF8", "1")
      environment("PYTHONIOENCODING", "utf-8")
      commandLine(
          "uv",
          "run",
          "--project",
          learning,
          "--locked",
          "python",
          learning.resolve("java_parity.py"),
          "--output",
          output.get().asFile,
      )
    }

tasks.register<JavaExec>("actorParity") {
  classpath = sourceSets.main.get().runtimeClasspath
  mainClass.set("com.shepherdjerred.thestorm.sndbots.adapter.inference.ActorParity")
  val directory = providers.gradleProperty("actorParityDirectory")
  val receipt = providers.gradleProperty("actorParityReceipt")
  doFirst {
    val samples = Path.of(directory.get())
    args(samples.resolve("onnx").toString(), samples.resolve("samples.json").toString())
    receipt.orNull?.let { args(it) }
  }
}

// Exclusive offline promotion; never enables ordinary-match inference or publishes the artifact.
tasks.register<JavaExec>("actorPromotion") {
  classpath = sourceSets.main.get().runtimeClasspath
  mainClass.set("com.shepherdjerred.thestorm.sndbots.adapter.inference.promotion.PromotionBundle")
  val directory = providers.gradleProperty("actorPromotionDirectory")
  val source = providers.gradleProperty("actorPromotionSource")
  doFirst { args(directory.get(), source.get()) }
}

// Original authored simulation regression data is generated explicitly, never used for training.
val simulationClasspath = sourceSets.test.get().runtimeClasspath
val simulationClasspathFile = layout.buildDirectory.file("simulation-classpath.json")
val simulationCaptureInputs =
    tasks.register("simulationCaptureInputs") {
      val runtimeFiles = simulationClasspath
      val outputFile = simulationClasspathFile
      dependsOn(tasks.named("testClasses"))
      inputs
          .files(simulationClasspath)
          .withPropertyName("simulationClasspath")
          .withPathSensitivity(PathSensitivity.RELATIVE)
      inputs.property(
          "simulationRuntimePaths",
          runtimeFiles.elements.map { locations ->
            locations.map { it.asFile.absolutePath }
          },
      )
      outputs.file(simulationClasspathFile)
      doLast {
        outputFile
            .get()
            .asFile
            .writeText(
                groovy.json.JsonOutput.toJson(runtimeFiles.files.map { it.absolutePath }) + "\n",
            )
      }
    }

tasks.register<JavaExec>("simulationCapture") {
  dependsOn(simulationCaptureInputs, ":rwfmap:fetchRwfNavs")
  classpath = simulationClasspath
  mainClass.set("com.shepherdjerred.thestorm.sndbots.sim.SimulationCapture")
  systemProperty("thestorm.rwfbots.trainingYardNav", trainingYardNav.absolutePath)
  val output = providers.gradleProperty("simulationCaptureFile")
  inputs.property("simulationCaptureFile", output)
  inputs
      .file(trainingYardNav)
      .withPropertyName("trainingYardNav")
      .withPathSensitivity(PathSensitivity.RELATIVE)
  outputs.file(output)
  outputs.upToDateWhen { false }
  doFirst { args(output.get()) }
}
