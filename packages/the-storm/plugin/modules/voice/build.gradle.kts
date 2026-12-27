plugins { id("storm.jooq-conventions") }

val libs = the<VersionCatalogsExtension>().named("libs")

dependencies {
  implementation(project(":towns"))
  implementation(project(":arena"))
  implementation(project(":snd"))
  compileOnly(libs.findLibrary("voicechat-api").get())
  testImplementation(libs.findLibrary("voicechat-api").get())
}
