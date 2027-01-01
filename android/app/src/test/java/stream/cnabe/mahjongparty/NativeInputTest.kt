package stream.cnabe.mahjongparty

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.security.MessageDigest

class NativeInputTest {

    @Test
    fun assetPathAllowsValidAssetsAndBlocksTraversal() {
        assertEquals("/index.html", NativeInput.assetPath("/", true))
        assertEquals("/index.html", NativeInput.assetPath("/index.html", true))
        assertEquals("/index.html", NativeInput.assetPath("/play", true))
        assertEquals("/index.html", NativeInput.assetPath("/online", true))
        assertEquals("/index.html", NativeInput.assetPath("/online/room/ABCD12", true))
        assertEquals("/index.html", NativeInput.assetPath("/settings", true))
        assertEquals("/index.html", NativeInput.assetPath("/models", true))
        assertEquals("/index.html", NativeInput.assetPath("/history", true))
        assertEquals("/index.html", NativeInput.assetPath("/paipu/1700000000", true))
        assertEquals("/index.html", NativeInput.assetPath("/share/AbCd1234Ef", true))
        assertEquals("/index.html", NativeInput.assetPath("/yaku", true))
        assertNull(NativeInput.assetPath("/other", true))
        assertEquals("/assets/index-abc.js", NativeInput.assetPath("/assets/index-abc.js", false))
        assertNull(NativeInput.assetPath("/assets/../secret.txt", false))
        assertNull(NativeInput.assetPath("/index.html", false))
        assertNull(NativeInput.assetPath("//evil.com/a.js", false))
    }

    @Test
    fun validFileNameAndCallbackGuard() {
        assertTrue(NativeInput.validFileName("mars_transformer_ppo.fp16.onnx"))
        assertFalse(NativeInput.validFileName("../evil.onnx"))
        assertFalse(NativeInput.validFileName(".hidden.onnx"))
        assertTrue(NativeInput.validCallback("onnx_42"))
        assertTrue(NativeInput.validCallback("upd_1"))
        assertFalse(NativeInput.validCallback("bad_1"))
    }

    @Test
    fun matchesFileVerifiesExactSizeAndSha256() {
        val tmp = File.createTempFile("jakyeon-test-", ".bin")
        try {
            val data = "jakyeon-onnx-integrity-check".toByteArray()
            tmp.writeBytes(data)
            val digest = MessageDigest.getInstance("SHA-256")
                .digest(data)
                .joinToString("") { "%02x".format(it) }
            assertTrue(NativeInput.matchesFile(tmp, data.size.toLong(), digest))
            assertFalse(NativeInput.matchesFile(tmp, data.size.toLong() + 1, digest))
            assertFalse(NativeInput.matchesFile(tmp, data.size.toLong(), "0".repeat(64)))
        } finally {
            tmp.delete()
        }
    }
}
