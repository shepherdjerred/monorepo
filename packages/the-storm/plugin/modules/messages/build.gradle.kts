plugins { id("storm.module-conventions") }

dependencies {
  compileOnly(libs.grim) { isTransitive = false }
  testImplementation(libs.grim) { isTransitive = false }
}

tasks.processResources {
  from(rootProject.file("../public-status.json"))
}

tasks.test {
  val owned = rootProject.file("../server/owned/plugins/TheStorm")
  inputs.file(owned.resolve("messages.yml")).withPathSensitivity(PathSensitivity.RELATIVE)
  inputs.file(owned.resolve("updates.json")).withPathSensitivity(PathSensitivity.RELATIVE)
  inputs.dir(owned.resolve("deaths")).withPathSensitivity(PathSensitivity.RELATIVE)
}
