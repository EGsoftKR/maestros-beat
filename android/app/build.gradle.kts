import java.time.LocalDateTime
import java.time.format.DateTimeFormatter
import java.util.Properties

val buildStamp: String = LocalDateTime.now().format(DateTimeFormatter.ofPattern("MM-dd HH:mm"))

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

val keyProps = Properties().apply {
    val f = rootProject.file("keystore/keystore.properties")
    if (f.exists()) f.inputStream().use { load(it) }
}

android {
    namespace = "com.linkbeat.app"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.linkbeat.app"
        minSdk = 28
        targetSdk = 35
        versionCode = 6
        versionName = "1.0.5"
        buildConfigField("String", "BUILD_STAMP", "\"$buildStamp\"")
        // Galaxy S24/S25/S26 and Z Fold 6/7/8 are all arm64
        ndk { abiFilters += listOf("arm64-v8a") }
    }

    signingConfigs {
        create("release") {
            storeFile = rootProject.file("keystore/linkbeat.jks")
            storePassword = keyProps.getProperty("storePassword")
            keyAlias = "linkbeat"
            keyPassword = keyProps.getProperty("keyPassword")
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = signingConfigs.getByName("release")
        }
        debug { signingConfig = signingConfigs.getByName("release") }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
    buildFeatures { buildConfig = true }

    // yt-dlp's python/ffmpeg/quickjs binaries are executed from the extracted native lib dir
    packaging { jniLibs { useLegacyPackaging = true } }

    sourceSets.getByName("main").assets.srcDir(layout.buildDirectory.dir("generated/www-assets"))
}

// The web game (../../public) is the single source; it is copied into the APK on every build.
val syncWeb by tasks.registering(Sync::class) {
    from(rootProject.file("../public"))
    into(layout.buildDirectory.dir("generated/www-assets/www"))
}
tasks.named("preBuild") { dependsOn(syncWeb) }

dependencies {
    implementation("io.github.junkfood02.youtubedl-android:library:0.18.1")
    implementation("io.github.junkfood02.youtubedl-android:ffmpeg:0.18.1")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.activity:activity-ktx:1.9.3")
    implementation("androidx.webkit:webkit:1.12.1")
}
