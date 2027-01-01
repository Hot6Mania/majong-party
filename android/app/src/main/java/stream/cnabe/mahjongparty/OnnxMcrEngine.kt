package stream.cnabe.mahjongparty

import ai.onnxruntime.OnnxTensor
import ai.onnxruntime.OrtEnvironment
import ai.onnxruntime.OrtSession
import android.util.Base64
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import org.json.JSONObject
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.FloatBuffer
import java.util.concurrent.ConcurrentHashMap
import kotlin.math.exp
import kotlin.math.ln
import kotlin.math.max

/**
 * Native Android ONNX Runtime (`onnxruntime-android`) MCR Inference Engine.
 *
 * Accelerates all 4 MCR model families (`resfused38`, `arthals60`, `mars_token`, `dealin_pc_v2`)
 * directly from `filesDir/models/` ONNX files (zero JS heap copy) using XNNPACK / ARM64 multi-thread CPU.
 */
object OnnxMcrEngine {

    private data class LoadedSlot(
        val session: OrtSession,
        val inputNames: List<String>,
        val outputNames: List<String>,
        val provider: String,
    )

    private val env: OrtEnvironment by lazy { OrtEnvironment.getEnvironment() }
    private val models = ConcurrentHashMap<String, List<LoadedSlot>>()

    @Volatile
    var lastProviderLabel: String = "Android ORT"
        private set

    fun decodeF32(b64: String): FloatArray {
        val raw = Base64.decode(b64, Base64.DEFAULT)
        require(raw.size % 4 == 0) { "Float32 바이트 길이가 올바르지 않습니다." }
        val buf = ByteBuffer.wrap(raw).order(ByteOrder.LITTLE_ENDIAN).asFloatBuffer()
        val out = FloatArray(buf.remaining())
        buf.get(out)
        return out
    }

    fun encodeF32(arr: FloatArray): String {
        val bb = ByteBuffer.allocate(arr.size * 4).order(ByteOrder.LITTLE_ENDIAN)
        bb.asFloatBuffer().put(arr)
        return Base64.encodeToString(bb.array(), Base64.NO_WRAP)
    }

    private fun extractFloatArray(tensor: OnnxTensor): FloatArray {
        val fb = tensor.floatBuffer
        val out = FloatArray(fb.remaining())
        fb.get(out)
        return out
    }

    private fun createSession(file: File, threads: Int): LoadedSlot {
        // Prefer XNNPACK (fastest & most consistent FP16/FP32 conv/matmul on ARM64 NEON),
        // falling back cleanly to multi-threaded CPU if XNNPACK rejects any op.
        try {
            val opts = OrtSession.SessionOptions().apply {
                setOptimizationLevel(OrtSession.SessionOptions.OptLevel.ALL_OPT)
                setIntraOpNumThreads(threads)
                addXnnpack(mapOf("intra_op_num_threads" to threads.toString()))
            }
            val session = env.createSession(file.absolutePath, opts)
            return LoadedSlot(
                session = session,
                inputNames = session.inputNames.toList(),
                outputNames = session.outputNames.toList(),
                provider = "XNNPACK ${threads}T",
            )
        } catch (_: Throwable) {
            // Fall through to standard multi-threaded CPU EP
        }

        val opts = OrtSession.SessionOptions().apply {
            setOptimizationLevel(OrtSession.SessionOptions.OptLevel.ALL_OPT)
            setIntraOpNumThreads(threads)
        }
        val session = env.createSession(file.absolutePath, opts)
        return LoadedSlot(
            session = session,
            inputNames = session.inputNames.toList(),
            outputNames = session.outputNames.toList(),
            provider = "ARM64 CPU ${threads}T",
        )
    }

    fun loadModel(modelsDir: File, modelKey: String, fileNames: List<String>, lowRam: Boolean): List<String> {
        models[modelKey]?.let { existing ->
            return existing.map { it.provider }
        }
        require(fileNames.isNotEmpty() && fileNames.size <= 8) { "모델 파일 목록이 올바르지 않습니다." }
        val threads = NativeInput.threadCount(Runtime.getRuntime().availableProcessors(), lowRam)
        val slots = ArrayList<LoadedSlot>(fileNames.size)
        for (name in fileNames) {
            require(NativeInput.validFileName(name) && name.endsWith(".onnx")) { "허용되지 않은 파일명: $name" }
            val f = File(modelsDir, name)
            require(f.isFile && f.canonicalPath.startsWith(modelsDir.canonicalPath + File.separator)) {
                "모델 파일을 찾을 수 없습니다: $name"
            }
            slots.add(createSession(f, threads))
        }
        models[modelKey] = slots
        val providers = slots.map { it.provider }
        if (providers.isNotEmpty()) lastProviderLabel = providers[0]
        return providers
    }

    private fun softmax235(logits: FloatArray, mask: FloatArray): FloatArray {
        var maxV = Float.NEGATIVE_INFINITY
        for (i in 0 until 235) {
            if (mask[i] > 0f && logits[i] > maxV) maxV = logits[i]
        }
        val out = FloatArray(235)
        var sum = 0.0
        for (i in 0 until 235) {
            if (mask[i] > 0f) {
                val e = exp(max(-60.0, (logits[i] - maxV).toDouble()))
                out[i] = e.toFloat()
                sum += e
            }
        }
        if (sum > 0.0) {
            val inv = (1.0 / sum).toFloat()
            for (i in 0 until 235) out[i] *= inv
        }
        return out
    }

    private fun runSlotResfused38(slot: LoadedSlot, obs: FloatArray, mask: FloatArray): FloatArray {
        val t0 = OnnxTensor.createTensor(env, FloatBuffer.wrap(obs), longArrayOf(1, 38, 4, 9))
        val t1 = if (slot.inputNames.size >= 2) {
            OnnxTensor.createTensor(env, FloatBuffer.wrap(mask), longArrayOf(1, 235))
        } else {
            null
        }
        try {
            val feeds = LinkedHashMap<String, OnnxTensor>(2)
            feeds[slot.inputNames[0]] = t0
            if (t1 != null) feeds[slot.inputNames[1]] = t1
            slot.session.run(feeds).use { res ->
                val raw = extractFloatArray(res[0] as OnnxTensor)
                val logits = FloatArray(235) { i -> if (mask[i] > 0f) raw[i] else -1e9f }
                return logits
            }
        } finally {
            t0.close()
            t1?.close()
        }
    }

    suspend fun inferResfused38(modelKey: String, obs: FloatArray, mask: FloatArray): FloatArray {
        require(obs.size == 38 * 4 * 9 && mask.size == 235) { "resfused38 입력 텐서 크기 오류" }
        val slots = models[modelKey] ?: error("로드되지 않은 모델: $modelKey")
        if (slots.size == 1) {
            return runSlotResfused38(slots[0], obs, mask)
        }
        val allLogits = coroutineScope {
            slots.map { slot ->
                async(Dispatchers.Default) { runSlotResfused38(slot, obs, mask) }
            }.awaitAll()
        }
        val meanProb = FloatArray(235)
        val invN = 1f / slots.size.toFloat()
        for (l in allLogits) {
            val p = softmax235(l, mask)
            for (i in 0 until 235) meanProb[i] += p[i] * invN
        }
        return FloatArray(235) { i ->
            if (mask[i] > 0f) ln(max(1e-12, meanProb[i].toDouble())).toFloat() else -1e9f
        }
    }

    fun inferArthals60(modelKey: String, obs: FloatArray, vec: FloatArray, mask: FloatArray): FloatArray {
        require(obs.size == 60 * 4 * 9 && vec.size == 117 && mask.size == 235) { "arthals60 입력 텐서 크기 오류" }
        val slot = models[modelKey]?.firstOrNull() ?: error("로드되지 않은 모델: $modelKey")
        val t0 = OnnxTensor.createTensor(env, FloatBuffer.wrap(obs), longArrayOf(1, 60, 4, 9))
        val t1 = OnnxTensor.createTensor(env, FloatBuffer.wrap(vec), longArrayOf(1, 117))
        val t2 = if (slot.inputNames.size >= 3) {
            OnnxTensor.createTensor(env, FloatBuffer.wrap(mask), longArrayOf(1, 235))
        } else {
            null
        }
        try {
            val feeds = LinkedHashMap<String, OnnxTensor>(3)
            feeds[slot.inputNames[0]] = t0
            feeds[slot.inputNames[1]] = t1
            if (t2 != null) feeds[slot.inputNames[2]] = t2
            slot.session.run(feeds).use { res ->
                val raw = extractFloatArray(res[0] as OnnxTensor)
                return FloatArray(235) { i -> if (mask[i] > 0f) raw[i] else -1e9f }
            }
        } finally {
            t0.close()
            t1.close()
            t2?.close()
        }
    }

    fun inferHzl96(modelKey: String, obs: FloatArray, vec: FloatArray, mask: FloatArray): FloatArray {
        require(obs.size == 96 * 4 * 9 && vec.size == 196 && mask.size == 235) { "hzl96 입력 텐서 크기 오류" }
        val slot = models[modelKey]?.firstOrNull() ?: error("로드되지 않은 모델: $modelKey")
        val t0 = OnnxTensor.createTensor(env, FloatBuffer.wrap(obs), longArrayOf(1, 96, 4, 9))
        val t1 = OnnxTensor.createTensor(env, FloatBuffer.wrap(vec), longArrayOf(1, 196))
        val t2 = if (slot.inputNames.size >= 3) {
            OnnxTensor.createTensor(env, FloatBuffer.wrap(mask), longArrayOf(1, 235))
        } else {
            null
        }
        try {
            val feeds = LinkedHashMap<String, OnnxTensor>(3)
            feeds[slot.inputNames[0]] = t0
            feeds[slot.inputNames[1]] = t1
            if (t2 != null) feeds[slot.inputNames[2]] = t2
            slot.session.run(feeds).use { res ->
                val raw = extractFloatArray(res[0] as OnnxTensor)
                return FloatArray(235) { i -> if (mask[i] > 0f) raw[i] else -1e9f }
            }
        } finally {
            t0.close()
            t1.close()
            t2?.close()
        }
    }

    fun inferMarsToken(
        modelKey: String,
        features: FloatArray,
        featureMask: FloatArray,
        actions: FloatArray,
        actionMask: FloatArray,
        actionTokenMask: FloatArray,
        numActions: Int,
    ): JSONObject {
        require(
            numActions > 0 &&
                features.size == 256 * 12 &&
                featureMask.size == 256 &&
                actions.size == numActions * 4 * 12 &&
                actionMask.size == numActions &&
                actionTokenMask.size == numActions * 4,
        ) { "mars_token 입력 텐서 크기 오류" }
        val slot = models[modelKey]?.firstOrNull() ?: error("로드되지 않은 모델: $modelKey")
        val names = slot.inputNames
        fun resolveName(key: String, idx: Int): String? =
            if (key in names) key else names.getOrNull(idx)

        val tFeat = OnnxTensor.createTensor(env, FloatBuffer.wrap(features), longArrayOf(1, 256, 12))
        val tAct = OnnxTensor.createTensor(env, FloatBuffer.wrap(actions), longArrayOf(1, numActions.toLong(), 4, 12))
        val tActMask = OnnxTensor.createTensor(env, FloatBuffer.wrap(actionMask), longArrayOf(1, numActions.toLong()))
        val tFeatMask = OnnxTensor.createTensor(env, FloatBuffer.wrap(featureMask), longArrayOf(1, 256))
        val tTokMask = OnnxTensor.createTensor(env, FloatBuffer.wrap(actionTokenMask), longArrayOf(1, numActions.toLong(), 4))

        try {
            val feeds = LinkedHashMap<String, OnnxTensor>(5)
            resolveName("features", 0)?.let { feeds[it] = tFeat }
            resolveName("actions", 1)?.let { feeds[it] = tAct }
            resolveName("action_mask", 2)?.let { feeds[it] = tActMask }
            resolveName("feature_mask", 3)?.let { feeds[it] = tFeatMask }
            resolveName("action_token_mask", 4)?.let { feeds[it] = tTokMask }

            slot.session.run(feeds).use { res ->
                fun getOpt(key: String): FloatArray? {
                    val opt = res.get(key)
                    if (!opt.isPresent) return null
                    val tensor = opt.get() as? OnnxTensor ?: return null
                    return extractFloatArray(tensor)
                }
                val rawLogits = getOpt("logits") ?: extractFloatArray(res[0] as OnnxTensor)
                val logits = rawLogits.copyOf(numActions)
                val out = JSONObject()
                    .put("ok", true)
                    .put("logitsB64", encodeF32(logits))
                getOpt("value")?.let { out.put("valueB64", encodeF32(it)) }
                getOpt("outcome")?.let { out.put("outcomeB64", encodeF32(it)) }
                getOpt("fan_logits")?.let { out.put("fanLogitsB64", encodeF32(it)) }
                getOpt("action_outcome")?.let { out.put("actionOutcomeB64", encodeF32(it)) }
                getOpt("action_fan_logits")?.let { out.put("actionFanLogitsB64", encodeF32(it)) }
                return out
            }
        } finally {
            tFeat.close()
            tAct.close()
            tActMask.close()
            tFeatMask.close()
            tTokMask.close()
        }
    }

    fun inferDealInBatch(modelKey: String, obsBatch: FloatArray, batchSize: Int): FloatArray {
        require(batchSize > 0 && obsBatch.size == batchSize * 39 * 4 * 9) { "dealin_pc_v2 입력 텐서 크기 오류" }
        val slot = models[modelKey]?.firstOrNull() ?: error("로드되지 않은 모델: $modelKey")
        val t0 = OnnxTensor.createTensor(env, FloatBuffer.wrap(obsBatch), longArrayOf(batchSize.toLong(), 39, 4, 9))
        try {
            slot.session.run(mapOf(slot.inputNames[0] to t0)).use { res ->
                val raw = extractFloatArray(res[0] as OnnxTensor)
                return raw.copyOf(batchSize)
            }
        } finally {
            t0.close()
        }
    }

    fun unloadModel(modelKey: String) {
        val removed = models.remove(modelKey) ?: return
        for (slot in removed) {
            try { slot.session.close() } catch (_: Throwable) {}
        }
    }
}
