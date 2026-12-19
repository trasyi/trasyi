package app.trasyi

import android.content.Context
import android.content.SharedPreferences
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import app.trasyi.logic.ContractJson
import app.trasyi.logic.IssuedSession
import app.trasyi.logic.OutboxEntry
import app.trasyi.logic.OutboxKind
import app.trasyi.logic.SessionStore
import kotlinx.serialization.encodeToString
import java.security.KeyStore
import java.util.UUID
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

// ------------------------------------------------------------
// Non-secret settings. No default hub URL: the owner configures it.
// ------------------------------------------------------------
class Prefs(context: Context) {
    private val prefs: SharedPreferences =
        context.getSharedPreferences("trasyi-settings", Context.MODE_PRIVATE)

    var hubUrl: String
        get() = prefs.getString(KEY_HUB_URL, "") ?: ""
        set(value) = prefs.edit().putString(KEY_HUB_URL, value).apply()

    var allowCleartextLocal: Boolean
        get() = prefs.getBoolean(KEY_CLEARTEXT, false)
        set(value) = prefs.edit().putBoolean(KEY_CLEARTEXT, value).apply()

    var deviceName: String
        get() = prefs.getString(KEY_DEVICE_NAME, "") ?: ""
        set(value) = prefs.edit().putString(KEY_DEVICE_NAME, value).apply()

    var fromStation: String
        get() = prefs.getString(KEY_FROM, "") ?: ""
        set(value) = prefs.edit().putString(KEY_FROM, value).apply()

    var toStation: String
        get() = prefs.getString(KEY_TO, "") ?: ""
        set(value) = prefs.edit().putString(KEY_TO, value).apply()

    // ------------------------------------------------------------
    // Random per-install id for idempotency keys (not a device identifier).
    // ------------------------------------------------------------
    val clientId: String
        get() {
            val existing = prefs.getString(KEY_CLIENT_ID, null)
            if (existing != null) return existing
            val created = UUID.randomUUID().toString()
            prefs.edit().putString(KEY_CLIENT_ID, created).apply()
            return created
        }

    private companion object {
        const val KEY_HUB_URL = "hub_url"
        const val KEY_CLEARTEXT = "allow_cleartext_local"
        const val KEY_DEVICE_NAME = "device_name"
        const val KEY_FROM = "from_station"
        const val KEY_TO = "to_station"
        const val KEY_CLIENT_ID = "client_id"
    }
}

// ------------------------------------------------------------
// Session tokens encrypted at rest with an Android Keystore AES-256-GCM
// key (the previous client stored them in plain SharedPreferences).
// Saves are synchronous (commit) so a rotated refresh pair is durable
// before it is used — reusing an old refresh token revokes the family.
// ------------------------------------------------------------
class EncryptedSessionStore(context: Context) : SessionStore {
    private val prefs: SharedPreferences =
        context.getSharedPreferences("trasyi-session", Context.MODE_PRIVATE)

    @Synchronized
    override fun load(): IssuedSession? {
        val ivB64 = prefs.getString(KEY_IV, null) ?: return null
        val ctB64 = prefs.getString(KEY_CT, null) ?: return null
        return try {
            val cipher = Cipher.getInstance(TRANSFORM)
            cipher.init(
                Cipher.DECRYPT_MODE, key(),
                GCMParameterSpec(GCM_TAG_BITS, Base64.decode(ivB64, Base64.NO_WRAP)),
            )
            val plain = cipher.doFinal(Base64.decode(ctB64, Base64.NO_WRAP))
            ContractJson.decodeFromString(IssuedSession.serializer(), plain.toString(Charsets.UTF_8))
        } catch (e: Exception) {
            // -----------------------------------------------------------
            // Key invalidated (lock-screen change etc.): session is gone,
            // the user logs in again. Never fall back to plaintext.
            // -----------------------------------------------------------
            clear()
            null
        }
    }

    @Synchronized
    override fun save(session: IssuedSession) {
        val cipher = Cipher.getInstance(TRANSFORM)
        cipher.init(Cipher.ENCRYPT_MODE, key())
        val ct = cipher.doFinal(ContractJson.encodeToString(session).toByteArray(Charsets.UTF_8))
        prefs.edit()
            .putString(KEY_IV, Base64.encodeToString(cipher.iv, Base64.NO_WRAP))
            .putString(KEY_CT, Base64.encodeToString(ct, Base64.NO_WRAP))
            .commit()
    }

    @Synchronized
    override fun clear() {
        prefs.edit().remove(KEY_IV).remove(KEY_CT).commit()
    }

    private fun key(): SecretKey {
        val keyStore = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (keyStore.getEntry(KEY_ALIAS, null) as? KeyStore.SecretKeyEntry)?.let { return it.secretKey }
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        generator.init(
            KeyGenParameterSpec.Builder(
                KEY_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
            )
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build(),
        )
        return generator.generateKey()
    }

    private companion object {
        const val KEY_ALIAS = "trasyi-session-key"
        const val KEY_IV = "iv"
        const val KEY_CT = "ct"
        const val TRANSFORM = "AES/GCM/NoPadding"
        const val GCM_TAG_BITS = 128
    }
}
