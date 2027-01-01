package stream.cnabe.mahjongparty

import java.io.File
import java.io.FilterInputStream
import java.io.IOException
import java.io.InputStream
import java.security.MessageDigest

internal object NativeInput {
    const val HOST = "appassets.androidplatform.net"
    const val MAX_MODEL = 256L * 1024 * 1024
    const val MAX_CHUNK = 512 * 1024

    val ALLOWED_MODEL_FILES = setOf(
        "kdens_s0.fp16.onnx",
        "kdens_s1.fp16.onnx",
        "kdens_s2.fp16.onnx",
        "aug_s0.fp16.onnx",
        "kd10_s8.fp16.onnx",
        "rl_l7b.fp16.onnx",
        "hzl_rlv6_m250.fp16.onnx",
        "fieldclone.fp16.onnx",
        "arthals_resnet20.fp16.onnx",
        "mars_transformer_bc.fp16.onnx",
        "mars_transformer_ppo.fp16.onnx",
        "dealin_pc_v2.fp16.onnx",
    )

    private val modelFileName = Regex("[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}")
    private val callback = Regex("(?:onnx|mdl|upd|inst)_[0-9]{1,16}")
    private val filePath = Regex("/[A-Za-z0-9_./-]+")
    private val routes = setOf("", "/index.html", "/play", "/online", "/models", "/history", "/paipu", "/viewer", "/yaku", "/studio", "/settings", "/account")
    private val paipuRoute = Regex("/paipu/[A-Za-z0-9._-]{1,128}")
    private val shareRoute = Regex("/share/[A-Za-z0-9_-]{4,32}")
    private val onlineSubRoute = Regex("/online/(?:room|paipu)/[A-Za-z0-9._-]{1,128}")

    fun validCallback(id: String): Boolean = callback.matches(id)
    fun validFileName(name: String): Boolean = modelFileName.matches(name) && !name.contains("..") && !name.startsWith('.')
    fun canWrite(before: Long, bytes: Int): Boolean = bytes in 1..MAX_CHUNK && before in 0L..(MAX_MODEL - bytes)

    fun threadCount(cores: Int, lowRam: Boolean): Int =
        if (lowRam) 1 else minOf(4, maxOf(1, cores / 2))

    // Accept only unescaped ASCII paths emitted by Vite. Never decode a path twice.
    fun assetPath(path: String, mainFrame: Boolean): String? {
        if (path.length > 1024 || !path.startsWith('/') || path.contains("//")) return null
        if (mainFrame) {
            val trimmed = path.removeSuffix("/")
            return if (trimmed in routes || paipuRoute.matches(trimmed) || shareRoute.matches(trimmed) || onlineSubRoute.matches(trimmed)) "/index.html" else null
        }
        if (
            !filePath.matches(path) ||
            path.endsWith('/') ||
            path.endsWith(".html", ignoreCase = true) ||
            path.split('/').any { it == "." || it == ".." }
        ) {
            return null
        }
        return path
    }

    fun matchesFile(file: File, size: Long, digest: String): Boolean {
        if (!file.isFile || size !in 1..MAX_MODEL || digest.length != 64 || file.length() != size) return false
        val sha = MessageDigest.getInstance("SHA-256")
        file.inputStream().use { input ->
            val buf = ByteArray(65536)
            var total = 0L
            while (true) {
                val n = input.read(buf)
                if (n < 0) break
                total += n
                if (total > size) return false
                sha.update(buf, 0, n)
            }
            if (total != size) return false
        }
        return sha.digest().joinToString("") { "%02x".format(it) } == digest.lowercase()
    }
}

internal class ModelStream(
    input: InputStream,
    private val limit: Long,
    private val disconnect: () -> Unit,
) : FilterInputStream(input) {
    private var total = 0L
    private fun count(n: Int) {
        if (n > 0) total += n
        if (total > limit) {
            close()
            throw IOException("Model size limit exceeded")
        }
    }

    override fun read(): Int = super.read().also { if (it >= 0) count(1) }
    override fun read(buffer: ByteArray, off: Int, len: Int): Int =
        super.read(buffer, off, len).also { count(it) }

    override fun skip(n: Long) = 0L
    override fun close() {
        try {
            super.close()
        } finally {
            disconnect()
        }
    }
}
