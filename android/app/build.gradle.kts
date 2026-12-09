import java.time.LocalDateTime
import java.time.format.DateTimeFormatter
import java.util.Properties

val buildStamp: String = LocalDateTime.now().format(DateTimeFormatter.ofPattern("MM-dd HH:mm"))

val appVersionName: String = run {
    val pkg = rootProject.file("../package.json").readText()
    Regex(""""version"\s*:\s*"([^"]+)"""").find(pkg)?.groupValues?.get(1) ?: "1.0.4"
}
val appVersionCode: Int = run {
    val parts = appVersionName.split('.').map { it.takeWhile(Char::isDigit).toIntOrNull() ?: 0 }
    parts.getOrElse(0) { 1 } * 10000 + parts.getOrElse(1) { 0 } * 100 + parts.getOrElse(2) { 0 }
}

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

val keyProps = Properties().apply {
    val f = rootProject.file("keystore/maestrosbeats.properties")
    if (f.exists()) f.inputStream().use { load(it) }
}

android {
    namespace = "com.maestrosbeats.app"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.maestrosbeats.app"
        minSdk = 28
        targetSdk = 35
        versionCode = appVersionCode
        versionName = appVersionName
        buildConfigField("String", "BUILD_STAMP", "\"$buildStamp\"")
    }

    signingConfigs {
        create("release") {
            storeFile = rootProject.file("keystore/maestrosbeats.jks")
            storePassword = keyProps.getProperty("storePassword")
            keyAlias = "maestrosbeats"
            keyPassword = keyProps.getProperty("keyPassword")
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = signingConfigs.getByName("release")
        }
        debug {
            signingConfig = signingConfigs.getByName("release")
        }
    }

    androidResources {
        noCompress += listOf("m4a", "mp3", "ogg", "opus", "woff2", "jpg", "png")
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
    buildFeatures { buildConfig = true }

    sourceSets.getByName("main").assets.srcDir(layout.buildDirectory.dir("generated/www-assets"))
}

// The web game (../public) is the single source; it is copied into the APK on every build.
val syncWeb by tasks.registering(Sync::class) {
    from(rootProject.file("../public")) {
        exclude("**/.DS_Store")
    }
    into(layout.buildDirectory.dir("generated/www-assets/www"))
}
tasks.named("preBuild") { dependsOn(syncWeb) }

dependencies {
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.activity:activity-ktx:1.9.3")
    implementation("androidx.webkit:webkit:1.12.1")
}
