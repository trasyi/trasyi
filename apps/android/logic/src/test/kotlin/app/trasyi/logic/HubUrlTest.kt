package app.trasyi.logic

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class HubUrlTest {
    @Test fun httpsAcceptedAndNormalized() {
        val r = validateHubUrl(" https://hub.example.com:8443/trasyi/ ", allowCleartextLocal = false)
        assertEquals(HubUrlResult.Ok("https://hub.example.com:8443/trasyi", false), r)
    }

    @Test fun httpPublicRejectedEvenWithToggle() {
        assertTrue(validateHubUrl("http://hub.example.com", true) is HubUrlResult.Invalid)
        assertTrue(validateHubUrl("http://8.8.8.8:8080", true) is HubUrlResult.Invalid)
    }

    @Test fun httpLocalNeedsToggle() {
        assertTrue(validateHubUrl("http://127.0.0.1:8787", false) is HubUrlResult.Invalid)
        assertEquals(
            HubUrlResult.Ok("http://127.0.0.1:8787", true),
            validateHubUrl("http://127.0.0.1:8787", true),
        )
        assertTrue(validateHubUrl("http://localhost:8787", true) is HubUrlResult.Ok)
        assertTrue(validateHubUrl("http://10.0.2.2:8787", true) is HubUrlResult.Ok)
        // ------------------------------------------------------------
        // Private-network hubs must use HTTPS; cleartext stays on-device.
        // ------------------------------------------------------------
        assertTrue(validateHubUrl("http://192.168.1.10:8787", true) is HubUrlResult.Invalid)
        assertTrue(validateHubUrl("http://myhost.local:8787", true) is HubUrlResult.Invalid)
        assertTrue(validateHubUrl("http://" + "100.64" + ".1.2:8787", true) is HubUrlResult.Invalid)
    }

    @Test fun junkRejected() {
        assertTrue(validateHubUrl("", true) is HubUrlResult.Invalid)
        assertTrue(validateHubUrl("hub.example.com", true) is HubUrlResult.Invalid)
        assertTrue(validateHubUrl("ftp://hub.example.com", true) is HubUrlResult.Invalid)
        assertTrue(validateHubUrl("https://user:pass@hub.example.com", true) is HubUrlResult.Invalid)
        assertTrue(validateHubUrl("https://hub.example.com/?x=1", true) is HubUrlResult.Invalid)
    }
}
