plugins { id("storm.jooq-conventions") }

val libs = the<VersionCatalogsExtension>().named("libs")

dependencies {
  implementation(libs.findLibrary("canvas-paper").get()) {
    // Paper provides Adventure and the annotation API.
    exclude(group = "net.kyori")
    exclude(group = "org.jspecify")
  }
}

tasks.processTestResources {
  from(rootProject.file("../contracts/storm-account-login-vector.json")) { into("contracts") }
}

// Bake the zip and its descriptor together. Only the descriptor goes into TheStorm.jar.
val stormMenuPack =
    tasks.register<JavaExec>("stormMenuPack") {
      val output = layout.buildDirectory.dir("storm-pack")
      val notice =
          layout.projectDirectory.file("src/main/resources/META-INF/licenses/Canvas-MIT.txt")
      val canvasVersion = libs.findVersion("canvas").get().requiredVersion
      dependsOn(tasks.compileJava)
      classpath(sourceSets.main.get().output.classesDirs, configurations.compileClasspath)
      mainClass.set("com.shepherdjerred.thestorm.settings.adapter.art.StormMenuPack")
      systemProperty("java.awt.headless", "true")
      systemProperty("user.timezone", "UTC")
      args(output.get().asFile.absolutePath, canvasVersion, notice.asFile.absolutePath)
      inputs.file(notice)
      inputs.property("canvasVersion", canvasVersion)
      outputs.dir(output)
    }

tasks.processResources {
  from(stormMenuPack) {
    include("storm-menu.json")
    into("META-INF")
  }
}
