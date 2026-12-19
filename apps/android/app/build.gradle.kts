import java.io.File
import java.util.Properties

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.android)
    alias(libs.plugins.kotlin.compose)
    alias(libs.plugins.kotlin.serialization)
}

// ------------------------------------------------------------
// Release signing is intentionally NOT in the repo (no keystore, ever).
// Point TRASYI_KEYSTORE / TRASYI_KEYSTORE_PASSWORD / TRASYI_KEY_ALIAS /
// TRASYI_KEY_PASSWORD (env or apps/android/keystore.properties, gitignored)
// at the owner's keystore to produce a release build that upgrades the
// previous app (same package app.trasyi). Without them, debug builds work
// and release builds are unsigned.
// ------------------------------------------------------------
val keystoreProps = Properties().apply {
    val f = rootProject.file("keystore.properties")
    if (f.isFile) f.inputStream().use { load(it) }
}
fun signingValue(name: String): String? =
    System.getenv(name) ?: keystoreProps.getProperty(name)

android {
    namespace = "app.trasyi"
    compileSdk = 35
    buildToolsVersion = "35.0.0"

    defaultConfig {
        // ----------------------------------
        // preserved from the previous client
        // ----------------------------------
        applicationId = "app.trasyi"
        // --------------------------------------------------------
        // java.time, Keystore AES-GCM; previous client was also 26
        // --------------------------------------------------------
        minSdk = 26
        targetSdk = 35
        // --------------------------
        // previous client: 3 (1.1.1)
        // --------------------------
        versionCode = 4
        versionName = "2.0.0"
    }

    signingConfigs {
        create("release") {
            val store = signingValue("TRASYI_KEYSTORE")
            if (store != null) {
                storeFile = file(store)
                storePassword = signingValue("TRASYI_KEYSTORE_PASSWORD")
                keyAlias = signingValue("TRASYI_KEY_ALIAS")
                keyPassword = signingValue("TRASYI_KEY_PASSWORD")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            if (signingValue("TRASYI_KEYSTORE") != null) {
                signingConfig = signingConfigs.getByName("release")
            }
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
    buildFeatures { compose = true }
    packaging { resources.excludes += "/META-INF/{AL2.0,LGPL2.1}" }
}

dependencies {
    implementation(project(":logic"))
    implementation(platform(libs.androidx.compose.bom))
    implementation(libs.androidx.compose.ui)
    implementation(libs.androidx.compose.ui.graphics)
    implementation(libs.androidx.compose.material3)
    implementation(libs.androidx.activity.compose)
    implementation(libs.kotlinx.coroutines.android)
    implementation(libs.kotlinx.serialization.json)
}

// ------------------------------------------------------------
// Static line data: single source of truth is packages/contracts
// The generated asset is copied at build time from
// packages/contracts/dist/line-data.json (produced by `bun run
// generate:data`); it is not checked in under apps/android.
// ------------------------------------------------------------
val lineDataSource = rootProject.file("../../packages/contracts/dist/line-data.json")
val lineDataCanonical = rootProject.file("../../packages/contracts/data/line.json")
val sampleTimetableCanonical = rootProject.file("../../packages/contracts/data/sample-timetable.json")
val generatedAssets = layout.buildDirectory.dir("generated/lineData/assets")

val copyLineData = tasks.register<Copy>("copyLineData") {
    from(lineDataSource)
    into(generatedAssets)
    doFirst {
        check(lineDataSource.isFile) {
            "Missing ${lineDataSource.path}; run `bun run generate:data` at the repo root first."
        }
    }
}

// ------------------------------------------------------------
// Freshness: the distributable copy must match the canonical dataset.
// ------------------------------------------------------------
val checkLineData = tasks.register("checkLineData") {
    dependsOn(copyLineData)
    doLast {
        check(lineDataCanonical.isFile) { "Missing canonical dataset ${lineDataCanonical.path}" }
        // ------------------------------------------------------------
        // JsonSlurper yields BigDecimal for decimals, so raw equality is
        // type-sensitive; normalize numbers before comparing.
        // ------------------------------------------------------------
        fun normalize(value: Any?): Any? = when (value) {
            is Map<*, *> -> value.entries.associate { it.key.toString() to normalize(it.value) }
            is List<*> -> value.map { normalize(it) }
            is Number -> value.toDouble()
            else -> value
        }
        val canonical = normalize(groovy.json.JsonSlurper().parse(lineDataCanonical)) as Map<*, *>
        val sample = groovy.json.JsonSlurper().parse(sampleTimetableCanonical) as Map<*, *>
        val distributable = groovy.json.JsonSlurper().parse(lineDataSource) as Map<*, *>
        // ------------------------------------------------------------
        // Distributable = canonical line data + labeled synthetic sample
        // timetable (real timetable data is operator-supplied, never bundled).
        // ------------------------------------------------------------
        val expected = canonical + mapOf(
            "timetable" to normalize(sample["trains"]),
            "timetableMeta" to mapOf("sample" to true, "label" to sample["label"]),
        )
        check(expected == normalize(distributable)) {
            "packages/contracts/dist/line-data.json is stale; run `bun run generate:data`."
        }
        val stations = (distributable as Map<*, *>)["stations"] as List<*>
        check(stations.size >= 2) { "line-data.json has too few stations" }
        logger.lifecycle("line-data freshness ok (${stations.size} stations)")
    }
}

android.sourceSets.getByName("main").assets.srcDir(generatedAssets.get().asFile)
tasks.matching { it.name.startsWith("merge") && it.name.endsWith("Assets") }
    .configureEach { dependsOn(copyLineData) }
tasks.named("preBuild") { dependsOn(checkLineData) }
