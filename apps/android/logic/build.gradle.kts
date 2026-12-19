plugins {
    alias(libs.plugins.kotlin.jvm)
    alias(libs.plugins.kotlin.serialization)
}

// ------------------------------------------------------------
// Pure-logic module: contract models, hub client, outbox policy, boarding
// selection, estimate formatting. No Android APIs, so everything here is
// JVM-unit-testable (including a real-socket stub-hub integration test).
// Build with any JDK 17+ (no toolchain download); bytecode targets 17 so
// the Android app (minSdk 26) can consume it directly.
// ------------------------------------------------------------
kotlin {
    compilerOptions {
        jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17)
    }
}
java {
    sourceCompatibility = JavaVersion.VERSION_17
    targetCompatibility = JavaVersion.VERSION_17
}

dependencies {
    implementation(libs.kotlinx.serialization.json)
    implementation(libs.kotlinx.coroutines.core)
    testImplementation(libs.junit)
}

tasks.test {
    testLogging { events("passed", "failed", "skipped") }
}
