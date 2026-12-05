plugins { id("storm.module-conventions") }

dependencies {
  compileOnly(libs.grim) { isTransitive = false }
  testImplementation(libs.grim) { isTransitive = false }
}

tasks.processResources {
  from(rootProject.file("../public-status.json"))
}
