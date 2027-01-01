package stream.cnabe.mahjongparty

import android.Manifest
import android.annotation.SuppressLint
import android.app.ActivityManager
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.pm.ActivityInfo
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.provider.MediaStore
import android.provider.Settings
import android.util.Base64
import android.view.ViewGroup
import android.webkit.JavascriptInterface
import android.webkit.RenderProcessGoneDetail
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.webkit.WebViewAssetLoader
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.lang.ref.WeakReference
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.concurrent.atomic.AtomicBoolean

class MainActivity : AppCompatActivity() {

    private lateinit var webView: WebView
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val mainHandler = Handler(Looper.getMainLooper())
    private var fileUploadCallback: ValueCallback<Array<Uri>>? = null

    @Volatile private var pageLoaded = false
    @Volatile private var isActivityVisible = true
    @Volatile private var activeUpdateCbId: String? = null
    @Volatile private var pendingAuthCallbackJson: String? = null
    private var lastImeVisible = false
    private var lastBackPressMs = 0L
    private val checkingInstall = AtomicBoolean()
    private var otaBootWatchdogRunnable: Runnable? = null
    private var installStallRunnable: Runnable? = null

    private fun isLowRam(): Boolean = try {
        (getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager)?.isLowRamDevice == true
    } catch (_: Throwable) {
        false
    }

    private fun internalOrigin(uri: Uri?): Boolean =
        uri != null && uri.scheme == "https" && uri.host == NativeInput.HOST && uri.port == -1

    private fun installCrashRecorder() {
        val prev = Thread.getDefaultUncaughtExceptionHandler()
        if (prev?.javaClass?.name?.contains("JakyeonCrashRecorder") == true) return
        val crashFile = File(filesDir, "last_crash.txt")
        Thread.setDefaultUncaughtExceptionHandler(object : Thread.UncaughtExceptionHandler {
            override fun uncaughtException(t: Thread, e: Throwable) {
                try {
                    val sw = java.io.StringWriter()
                    e.printStackTrace(java.io.PrintWriter(sw))
                    val text = "v${BuildConfig.VERSION_NAME} (${Build.VERSION.SDK_INT}) thread=${t.name}\n$sw"
                    crashFile.writeText(text.take(8192))
                } catch (_: Throwable) {
                }
                prev?.uncaughtException(t, e)
            }
        })
    }

    private fun scheduleOtaBootWatchdogIfNeeded() {
        otaBootWatchdogRunnable?.let { mainHandler.removeCallbacks(it) }
        otaBootWatchdogRunnable = null
        if (!BuildConfig.ENABLE_SELF_UPDATE || !WebBundleManager.isPendingBootConfirmation(applicationContext)) {
            return
        }
        val r = Runnable {
            if (!isDestroyed && WebBundleManager.rollbackUnhealthyBundle(applicationContext)) {
                Toast.makeText(
                    applicationContext,
                    "웹 업데이트 복구: 이전 안정 버전으로 되돌립니다.",
                    Toast.LENGTH_LONG,
                ).show()
                try { webView.clearCache(true) } catch (_: Throwable) {}
                webView.loadUrl("https://${NativeInput.HOST}/index.html")
            }
        }
        otaBootWatchdogRunnable = r
        mainHandler.postDelayed(r, 14_000L)
    }

    private fun cancelOtaBootWatchdog() {
        otaBootWatchdogRunnable?.let { mainHandler.removeCallbacks(it) }
        otaBootWatchdogRunnable = null
    }

    private fun scheduleInstallStallWatchdog(sessionId: Int, apkFile: File, attempt: Int) {
        cancelInstallStallWatchdog()
        val r = Runnable {
            if (SelfUpdater.activeInstallSessionId == sessionId && !SelfUpdater.activeInstallUserAborted) {
                if (attempt == 1 && apkFile.isFile) {
                    requestInstall(apkFile, null, attempt = 2)
                } else {
                    try {
                        SelfUpdater.launchInstaller(this@MainActivity, apkFile)
                    } catch (_: Throwable) {
                    }
                }
            }
        }
        installStallRunnable = r
        mainHandler.postDelayed(r, 18_000L)
    }

    private fun cancelInstallStallWatchdog() {
        installStallRunnable?.let { mainHandler.removeCallbacks(it) }
        installStallRunnable = null
    }

    private fun requestInstall(file: File?, callbackId: String? = null, attempt: Int = 1) {
        fun fail() {
            val msg = "설치 화면을 열지 못했습니다. 다시 시도해 주세요."
            if (callbackId != null) {
                emitJsCallback(callbackId, JSONObject().put("ok", false).put("error", msg))
            } else if (isActivityVisible) {
                runOnUiThread { Toast.makeText(this, msg, Toast.LENGTH_SHORT).show() }
            }
        }
        if (file == null || !checkingInstall.compareAndSet(false, true)) {
            fail()
            return
        }
        cancelInstallStallWatchdog()
        scope.launch {
            val checked = UpdateDownloadService.verifyReadyFile(file)
            if (!checked || UpdateDownloadService.getReadyApkFile() != file || isFinishing || isDestroyed) {
                runOnUiThread {
                    checkingInstall.set(false)
                    fail()
                    if (!isDestroyed) emitUpdateStateToJs()
                }
                return@launch
            }
            if (!isActivityVisible && attempt == 1) {
                runOnUiThread {
                    try {
                        UpdateDownloadService.ensurePendingInstallNotified(
                            applicationContext,
                            UpdateDownloadService.activeVersion,
                            file,
                        )
                        callbackId?.let { emitJsCallback(it, JSONObject().put("ok", true).put("launched", false)) }
                    } finally {
                        checkingInstall.set(false)
                        if (!isDestroyed) emitUpdateStateToJs()
                    }
                }
                return@launch
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !packageManager.canRequestPackageInstalls()) {
                runOnUiThread {
                    try {
                        UpdateDownloadService.pendingAutoInstall = true
                        Toast.makeText(
                            this@MainActivity,
                            "「알 수 없는 앱 설치」 권한을 허용한 뒤 돌아오면 바로 설치됩니다.",
                            Toast.LENGTH_LONG,
                        ).show()
                        val permIntent = Intent(
                            Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                            Uri.parse("package:$packageName"),
                        )
                        startActivity(permIntent)
                        callbackId?.let { emitJsCallback(it, JSONObject().put("ok", true).put("launched", false)) }
                    } catch (_: Throwable) {
                        fail()
                    } finally {
                        checkingInstall.set(false)
                        if (!isDestroyed) emitUpdateStateToJs()
                    }
                }
                return@launch
            }

            try { stopService(Intent(applicationContext, UpdateDownloadService::class.java)) } catch (_: Throwable) {}
            runOnUiThread {
                try {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                        webView.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_WAIVED, true)
                    }
                } catch (_: Throwable) {
                }
            }

            val stagedSessionId = SelfUpdater.launchSessionInstaller(this@MainActivity, file, attempt)
            runOnUiThread {
                try {
                    if (isFinishing || isDestroyed) {
                        fail()
                    } else if (stagedSessionId >= 0) {
                        UpdateDownloadService.pendingAutoInstall = false
                        UpdateDownloadService.clearDoneNotification(this@MainActivity)
                        scheduleInstallStallWatchdog(stagedSessionId, file, attempt)
                        callbackId?.let { emitJsCallback(it, JSONObject().put("ok", true).put("launched", true)) }
                    } else {
                        SelfUpdater.markSelfUpdatePending(applicationContext)
                        SelfUpdater.launchInstaller(this@MainActivity, file)
                        UpdateDownloadService.pendingAutoInstall = false
                        UpdateDownloadService.clearDoneNotification(this@MainActivity)
                        callbackId?.let { emitJsCallback(it, JSONObject().put("ok", true).put("launched", true)) }
                    }
                } catch (_: Throwable) {
                    fail()
                } finally {
                    checkingInstall.set(false)
                    if (!isDestroyed) emitUpdateStateToJs()
                }
            }
        }
    }

    private val updateDownloadListener = object : UpdateDownloadService.Listener {
        override fun onProgress(version: String, pct: Int) {
            activeUpdateCbId?.let { cb ->
                emitJsProgress(cb, pct.toLong(), 100L, "업데이트 다운로드 중… $pct%")
            }
            emitUpdateStateToJs()
        }

        override fun onReady(version: String, apkFile: File) {
            val cb = activeUpdateCbId
            activeUpdateCbId = null
            if (cb != null) emitJsProgress(cb, 100L, 100L, "다운로드 완료")
            if (isActivityVisible) {
                requestInstall(apkFile, cb)
            } else {
                UpdateDownloadService.ensurePendingInstallNotified(applicationContext, version, apkFile)
                if (cb != null) emitJsCallback(cb, JSONObject().put("ok", true).put("launched", false))
            }
            emitUpdateStateToJs()
        }

        override fun onError(version: String, message: String) {
            val cb = activeUpdateCbId
            activeUpdateCbId = null
            if (cb != null) {
                emitJsCallback(cb, JSONObject().put("ok", false).put("error", message))
            }
            emitUpdateStateToJs()
        }
    }

    private val notifPermissionLauncher =
        registerForActivityResult(ActivityResultContracts.RequestPermission()) { _ -> }

    private fun ensureNotificationPermission() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            val granted = ContextCompat.checkSelfPermission(
                this,
                Manifest.permission.POST_NOTIFICATIONS,
            ) == PackageManager.PERMISSION_GRANTED
            if (!granted) {
                runOnUiThread {
                    try { notifPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS) } catch (_: Throwable) {}
                }
            }
        }
    }

    private val filePickerLauncher =
        registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
            val cb = fileUploadCallback
            fileUploadCallback = null
            if (cb == null) return@registerForActivityResult
            val uris = WebChromeClient.FileChooserParams.parseResult(result.resultCode, result.data)
            cb.onReceiveValue(uris)
        }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        activeActivityRef = WeakReference(this)
        isForegroundActivityActive = true
        installCrashRecorder()
        val rolledBack = if (BuildConfig.ENABLE_SELF_UPDATE) {
            WebBundleManager.prepareOnStartup(applicationContext)
        } else {
            false
        }
        if (rolledBack) {
            Toast.makeText(
                applicationContext,
                "업데이트 복구: 이전 안정 버전으로 되돌렸습니다.",
                Toast.LENGTH_LONG,
            ).show()
        }

        setupWebView()
        if (rolledBack) {
            try { webView.clearCache(true) } catch (_: Throwable) {}
        }
        UpdateDownloadService.isAppForeground = true
        UpdateDownloadService.listener = updateDownloadListener
        scheduleOtaBootWatchdogIfNeeded()
        webView.loadUrl("https://${NativeInput.HOST}/index.html")
        handleIncomingIntent(intent)

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (pageLoaded && internalOrigin(Uri.parse(webView.url.orEmpty()))) {
                    webView.evaluateJavascript(
                        "(function(){return typeof window.__jakyeonOnAndroidBack==='function'?window.__jakyeonOnAndroidBack():'none';})();",
                    ) { raw ->
                        val res = raw.orEmpty().trim('"')
                        when (res) {
                            "handled" -> Unit
                            "root" -> handleDoubleBackExit()
                            else -> {
                                if (webView.canGoBack()) webView.goBack()
                                else handleDoubleBackExit()
                            }
                        }
                    }
                } else if (webView.canGoBack()) {
                    webView.goBack()
                } else {
                    handleDoubleBackExit()
                }
            }
        })
    }

    private fun handleDoubleBackExit() {
        val now = System.currentTimeMillis()
        if (now - lastBackPressMs < 2000L) {
            finish()
        } else {
            lastBackPressMs = now
            Toast.makeText(this, "한 번 더 누르면 앱이 종료돼요.", Toast.LENGTH_SHORT).show()
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handleIncomingIntent(intent)
    }

    private fun handleIncomingIntent(intent: Intent?) {
        if (intent?.action == UpdateDownloadService.ACTION_INSTALL_UPDATE) {
            val ready = UpdateDownloadService.getReadyApkFile()
            if (ready != null) {
                requestInstall(ready, null)
            }
            return
        }
        if (intent?.action == Intent.ACTION_VIEW) {
            val uri = intent.data
            if (uri != null && uri.scheme == "jakyeon" && uri.host == "auth") {
                val payload = JSONObject()
                uri.getQueryParameter("token")?.takeIf { it.isNotBlank() }?.let { payload.put("token", it) }
                if (uri.getQueryParameter("linked") == "1") payload.put("linked", true)
                uri.getQueryParameter("error")?.takeIf { it.isNotBlank() }?.let { payload.put("error", it) }
                val rawPath = uri.getQueryParameter("path").orEmpty()
                payload.put("path", if (rawPath == "/settings") "/settings" else "/online")
                deliverAuthCallbackToJs(payload.toString())
            }
        }
    }

    private fun deliverAuthCallbackToJs(payloadJson: String) {
        pendingAuthCallbackJson = payloadJson
        webView.post {
            if (!isDestroyed && !isFinishing && pageLoaded && internalOrigin(Uri.parse(webView.url.orEmpty()))) {
                val pending = pendingAuthCallbackJson ?: return@post
                pendingAuthCallbackJson = null
                val js = "window.__jakyeonOnAuthCallback && window.__jakyeonOnAuthCallback(${JSONObject.quote(pending)});"
                webView.evaluateJavascript(js, null)
            }
        }
    }

    override fun onResume() {
        super.onResume()
        isActivityVisible = true
        isForegroundActivityActive = true
        UpdateDownloadService.isAppForeground = true
        InstallResultReceiver.clearCompleteNotification(applicationContext)
        applyImmersiveFullscreen()
        val pendingApk = UpdateDownloadService.consumePendingInstall(applicationContext)
        if (pendingApk != null) {
            requestInstall(pendingApk, null)
        }
    }

    override fun onPause() {
        isActivityVisible = false
        isForegroundActivityActive = false
        UpdateDownloadService.isAppForeground = false
        super.onPause()
    }

    override fun onDestroy() {
        cancelOtaBootWatchdog()
        cancelInstallStallWatchdog()
        UpdateDownloadService.listener = null
        scope.cancel()
        try {
            webView.removeJavascriptInterface("JakyeonAndroid")
            webView.destroy()
        } catch (_: Throwable) {
        }
        super.onDestroy()
    }

    private fun applyImmersiveFullscreen() {
        WindowCompat.setDecorFitsSystemWindows(window, false)
        val ctrl = WindowInsetsControllerCompat(window, window.decorView)
        ctrl.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        ctrl.hide(WindowInsetsCompat.Type.systemBars())
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun setupWebView() {
        webView = WebView(this)
        setContentView(webView)
        applyImmersiveFullscreen()

        ViewCompat.setOnApplyWindowInsetsListener(webView) { v, insets ->
            val imeVisible = insets.isVisible(WindowInsetsCompat.Type.ime())
            val imeBottom = if (imeVisible) insets.getInsets(WindowInsetsCompat.Type.ime()).bottom else 0
            if (v.paddingBottom != imeBottom) v.setPadding(0, 0, 0, imeBottom)
            if (lastImeVisible && !imeVisible) v.post { applyImmersiveFullscreen() }
            lastImeVisible = imeVisible
            insets
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            webView.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false)
        }

        val assetLoader = WebViewAssetLoader.Builder()
            .setDomain(NativeInput.HOST)
            .addPathHandler("/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()

        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            @Suppress("DEPRECATION")
            allowFileAccessFromFileURLs = false
            @Suppress("DEPRECATION")
            allowUniversalAccessFromFileURLs = false
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) safeBrowsingEnabled = true
            cacheMode = WebSettings.LOAD_DEFAULT
            mediaPlaybackRequiresUserGesture = false
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
        }

        fun blocked() = WebResourceResponse(
            "text/plain", "utf-8", 404, "Not Found", mapOf("Cache-Control" to "no-store"),
            ByteArrayInputStream(ByteArray(0)),
        )

        webView.webViewClient = object : WebViewClient() {
            override fun onPageStarted(view: WebView, url: String?, favicon: android.graphics.Bitmap?) {
                pageLoaded = false
                super.onPageStarted(view, url, favicon)
            }

            override fun onPageFinished(view: WebView, url: String?) {
                super.onPageFinished(view, url)
                pageLoaded = true
                emitUpdateStateToJs()
                pendingAuthCallbackJson?.let { deliverAuthCallbackToJs(it) }
            }

            override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                pageLoaded = false
                if (isFinishing || isDestroyed) return true
                runOnUiThread {
                    if (isFinishing || isDestroyed) return@runOnUiThread
                    try {
                        (view.parent as? ViewGroup)?.removeView(view)
                        view.removeJavascriptInterface("JakyeonAndroid")
                        view.destroy()
                    } catch (_: Throwable) {
                    }
                    try {
                        setupWebView()
                        webView.loadUrl("https://${NativeInput.HOST}/index.html")
                    } catch (_: Throwable) {
                    }
                }
                return true
            }

            override fun shouldInterceptRequest(
                view: WebView,
                request: WebResourceRequest,
            ): WebResourceResponse? {
                val url = request.url
                if (!request.isForMainFrame && (url.scheme == "blob" || url.scheme == "data")) {
                    return super.shouldInterceptRequest(view, request)
                }
                if (!internalOrigin(url)) {
                    if (request.isForMainFrame || url.host == NativeInput.HOST) return blocked()
                    return super.shouldInterceptRequest(view, request)
                }
                if (request.method != "GET") return blocked()
                val path = url.encodedPath ?: return blocked()
                if (path == "/api/model-proxy" && !request.isForMainFrame) {
                    val fileName = url.getQueryParameters("file").singleOrNull() ?: return blocked()
                    return handleNativeModelProxy(fileName)
                }
                val asset = NativeInput.assetPath(path, request.isForMainFrame) ?: return blocked()
                val otaFile = if (BuildConfig.ENABLE_SELF_UPDATE) {
                    WebBundleManager.resolveActiveFile(this@MainActivity, asset)
                } else {
                    null
                }
                val response = if (otaFile != null) {
                    try {
                        WebResourceResponse(
                            WebBundleManager.mimeTypeForAsset(asset),
                            "utf-8",
                            FileInputStream(otaFile),
                        )
                    } catch (_: Throwable) {
                        null
                    }
                } else {
                    null
                } ?: run {
                    val mapped = Uri.Builder().scheme("https").authority(NativeInput.HOST)
                        .path("/www$asset").build()
                    assetLoader.shouldInterceptRequest(mapped)
                } ?: return blocked()

                if (response.data == null) return blocked()
                val headers = response.responseHeaders.orEmpty().toMutableMap()
                headers["X-Content-Type-Options"] = "nosniff"
                headers["Cache-Control"] = "no-store"
                if (asset.endsWith(".mjs") || asset.endsWith(".js")) response.mimeType = "text/javascript"
                if (asset.endsWith(".wasm")) response.mimeType = "application/wasm"
                if (request.isForMainFrame) {
                    headers["Content-Security-Policy"] =
                        "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; " +
                            "script-src-attr 'none'; style-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net; " +
                            "font-src 'self' data: https://cdn.jsdelivr.net; worker-src 'self' blob:; " +
                            "connect-src 'self' https: wss: http://127.0.0.1:* http://localhost:* ws://127.0.0.1:* ws://localhost:* blob: data:; " +
                            "img-src 'self' data: blob:; media-src 'self' data: blob:; " +
                            "object-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'; frame-ancestors 'none'"
                }
                response.responseHeaders = headers
                return response
            }

            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val url = request.url
                if (!request.isForMainFrame) return true
                if (internalOrigin(url)) return NativeInput.assetPath(url.encodedPath.orEmpty(), true) == null
                if (url.host == NativeInput.HOST) return true
                if (url.scheme == "https" || url.scheme == "http") {
                    try {
                        startActivity(Intent(Intent.ACTION_VIEW, url).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                    } catch (_: Throwable) {
                    }
                }
                return true
            }
        }

        webView.webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(
                webView: WebView?,
                filePathCallback: ValueCallback<Array<Uri>>?,
                fileChooserParams: FileChooserParams?,
            ): Boolean {
                fileUploadCallback?.onReceiveValue(null)
                fileUploadCallback = filePathCallback
                return try {
                    val i = fileChooserParams?.createIntent() ?: Intent(Intent.ACTION_GET_CONTENT).apply {
                        type = "*/*"
                        addCategory(Intent.CATEGORY_OPENABLE)
                    }
                    filePickerLauncher.launch(i)
                    true
                } catch (_: Throwable) {
                    fileUploadCallback = null
                    false
                }
            }
        }

        webView.addJavascriptInterface(JakyeonBridge(), "JakyeonAndroid")
    }

    private fun handleNativeModelProxy(fileName: String): WebResourceResponse {
        if (fileName !in NativeInput.ALLOWED_MODEL_FILES) {
            return WebResourceResponse(
                "application/json", "utf-8", 404, "Not Found",
                mapOf("Cache-Control" to "no-store"),
                ByteArrayInputStream("""{"ok":false,"error":"Unknown model file"}""".toByteArray()),
            )
        }
        var conn: HttpURLConnection? = null
        return try {
            var currentUrl = "https://github.com/Hot6Mania/majong-party/releases/download/models-v1/$fileName"
            for (hop in 0 until 6) {
                val u = URL(currentUrl)
                if (!SelfUpdater.trustedDownload(u)) throw SecurityException("Untrusted host: ${u.host}")
                val c = (u.openConnection() as HttpURLConnection).apply {
                    instanceFollowRedirects = false
                    connectTimeout = 20_000
                    readTimeout = 120_000
                    setRequestProperty("User-Agent", "majong-party-android/${BuildConfig.VERSION_NAME}")
                    setRequestProperty("Accept", "application/octet-stream,*/*")
                }
                conn = c
                val code = c.responseCode
                if (code in 300..399) {
                    val loc = c.getHeaderField("Location")
                    c.disconnect()
                    if (loc.isNullOrBlank()) throw IllegalStateException("Empty redirect")
                    currentUrl = URL(u, loc).toString()
                    continue
                }
                break
            }
            val finalConn = conn ?: throw IllegalStateException("Too many redirects")
            val code = finalConn.responseCode
            if (code != 200 || finalConn.contentLengthLong > NativeInput.MAX_MODEL) {
                finalConn.disconnect()
                return WebResourceResponse(
                    "application/json", "utf-8", 502, "Bad Gateway",
                    mapOf("Cache-Control" to "no-store"),
                    ByteArrayInputStream("""{"ok":false,"error":"Upstream HTTP $code"}""".toByteArray()),
                )
            }
            val headers = mutableMapOf(
                "Cache-Control" to "public, max-age=86400",
                "Access-Control-Allow-Origin" to "https://${NativeInput.HOST}",
            )
            finalConn.getHeaderField("Content-Length")?.takeIf { it.isNotBlank() }?.let {
                headers["Content-Length"] = it
            }
            WebResourceResponse(
                "application/octet-stream",
                null,
                200,
                "OK",
                headers,
                ModelStream(finalConn.inputStream, NativeInput.MAX_MODEL) { finalConn.disconnect() },
            )
        } catch (_: Throwable) {
            conn?.disconnect()
            WebResourceResponse(
                "application/json", "utf-8", 502, "Bad Gateway",
                mapOf("Cache-Control" to "no-store"),
                ByteArrayInputStream("""{"ok":false,"error":"Model download failed"}""".toByteArray()),
            )
        }
    }

    private fun modelsDir(): File = File(filesDir, "models").apply { mkdirs() }

    private fun modelFile(fileName: String): File {
        require(NativeInput.validFileName(fileName)) { "Invalid fileName" }
        val dir = modelsDir()
        val f = File(dir, fileName)
        require(f.canonicalPath.startsWith(dir.canonicalPath + File.separator)) { "Invalid path" }
        return f
    }

    private fun emitJsCallback(callbackId: String, payload: JSONObject) {
        val js = "window.__jakyeonNativeResolve && window.__jakyeonNativeResolve(${JSONObject.quote(callbackId)}, ${JSONObject.quote(payload.toString())});"
        webView.post {
            if (!isDestroyed && !isFinishing && internalOrigin(Uri.parse(webView.url.orEmpty()))) {
                webView.evaluateJavascript(js, null)
            }
        }
    }

    private fun emitJsProgress(callbackId: String, completed: Long, total: Long, detail: String) {
        val obj = JSONObject()
            .put("completed", completed)
            .put("total", total)
            .put("detail", detail)
        val js = "window.__jakyeonNativeProgress && window.__jakyeonNativeProgress(${JSONObject.quote(callbackId)}, ${JSONObject.quote(obj.toString())});"
        webView.post {
            if (!isDestroyed && !isFinishing && internalOrigin(Uri.parse(webView.url.orEmpty()))) {
                webView.evaluateJavascript(js, null)
            }
        }
    }

    private fun emitUpdateStateToJs() {
        val stateJson = WebBundleManager.getOtaStateJson() ?: UpdateDownloadService.getStateJson()
        val js = "window.__jakyeonNativeUpdateState && window.__jakyeonNativeUpdateState(${JSONObject.quote(stateJson)});"
        webView.post {
            if (!isDestroyed && !isFinishing && internalOrigin(Uri.parse(webView.url.orEmpty()))) {
                webView.evaluateJavascript(js, null)
            }
        }
    }

    inner class JakyeonBridge {

        @JavascriptInterface
        fun getAppInfo(): String {
            return JSONObject()
                .put(
                    "versionName",
                    if (BuildConfig.ENABLE_SELF_UPDATE) {
                        WebBundleManager.effectiveVersion(applicationContext)
                    } else {
                        BuildConfig.VERSION_NAME
                    },
                )
                .put("baseVersionName", BuildConfig.VERSION_NAME)
                .put("versionCode", BuildConfig.VERSION_CODE)
                .put("nativeRev", BuildConfig.NATIVE_REV)
                .put("otaActive", BuildConfig.ENABLE_SELF_UPDATE && WebBundleManager.isOtaActive(applicationContext))
                .put("storeBuild", !BuildConfig.ENABLE_SELF_UPDATE)
                .put("selfUpdateEnabled", BuildConfig.ENABLE_SELF_UPDATE)
                .put("nativeOnnx", true)
                .put("providerLabel", OnnxMcrEngine.lastProviderLabel)
                .put("logicalCores", Runtime.getRuntime().availableProcessors())
                .toString()
        }

        @JavascriptInterface
        fun setPlayFullscreen(enabled: Boolean) {
            runOnUiThread {
                if (enabled) applyImmersiveFullscreen()
            }
        }

        @JavascriptInterface
        fun setOrientationMode(mode: String) {
            runOnUiThread {
                requestedOrientation = when (mode.lowercase()) {
                    "landscape" -> ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
                    "portrait" -> ActivityInfo.SCREEN_ORIENTATION_SENSOR_PORTRAIT
                    else -> ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
                }
            }
        }

        @JavascriptInterface
        fun saveDownloadFile(filename: String, content: String): String {
            return try {
                val rawName = filename.trim().ifEmpty { "jakyeon-${System.currentTimeMillis()}.jsonl" }
                val safeName = rawName.replace(Regex("[^A-Za-z0-9._-]"), "_").trimStart('.').take(120)
                val bytes = content.toByteArray(Charsets.UTF_8)
                if (bytes.size > 16 * 1024 * 1024) {
                    return JSONObject().put("ok", false).put("error", "파일 크기가 너무 큽니다 (최대 16MB)").toString()
                }
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    val mime = if (safeName.endsWith(".json", true)) "application/json" else "application/x-ndjson"
                    val values = ContentValues().apply {
                        put(MediaStore.Downloads.DISPLAY_NAME, safeName)
                        put(MediaStore.Downloads.MIME_TYPE, mime)
                        put(MediaStore.Downloads.RELATIVE_PATH, "${Environment.DIRECTORY_DOWNLOADS}/jakyeon")
                        put(MediaStore.Downloads.IS_PENDING, 1)
                    }
                    val uri = contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
                        ?: return JSONObject().put("ok", false).put("error", "파일 생성 실패").toString()
                    try {
                        contentResolver.openOutputStream(uri)?.use { it.write(bytes); it.flush() }
                            ?: throw IllegalStateException("출력 스트림 열기 실패")
                        values.clear()
                        values.put(MediaStore.Downloads.IS_PENDING, 0)
                        contentResolver.update(uri, values, null, null)
                    } catch (e: Throwable) {
                        try { contentResolver.delete(uri, null, null) } catch (_: Throwable) {}
                        throw e
                    }
                    JSONObject().put("ok", true).put("location", "Downloads/jakyeon/$safeName").toString()
                } else {
                    val dir = getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS) ?: filesDir
                    dir.mkdirs()
                    val out = File(dir, safeName)
                    out.writeBytes(bytes)
                    JSONObject().put("ok", true).put("location", out.absolutePath).toString()
                }
            } catch (e: Throwable) {
                JSONObject().put("ok", false).put("error", e.message ?: "파일 저장 실패").toString()
            }
        }

        // ---- Native Model Disk Vault ----

        @JavascriptInterface
        fun listNativeModels(): String {
            val arr = JSONArray()
            modelsDir().listFiles()?.forEach { f ->
                if (f.isFile && f.name.endsWith(".onnx")) {
                    arr.put(
                        JSONObject()
                            .put("fileName", f.name)
                            .put("sizeBytes", f.length())
                            .put("modifiedAt", f.lastModified()),
                    )
                }
            }
            return arr.toString()
        }

        @JavascriptInterface
        fun hasNativeModel(fileName: String): Boolean {
            return try {
                modelFile(fileName).isFile
            } catch (_: Throwable) {
                false
            }
        }

        @JavascriptInterface
        fun verifyNativeModel(fileName: String, expectedSize: Long, expectedSha256: String): Boolean {
            return try {
                NativeInput.matchesFile(modelFile(fileName), expectedSize, expectedSha256)
            } catch (_: Throwable) {
                false
            }
        }

        @JavascriptInterface
        fun writeModelChunk(fileName: String, base64Chunk: String, append: Boolean): Boolean {
            return try {
                val f = modelFile(fileName)
                val raw = Base64.decode(base64Chunk, Base64.DEFAULT)
                val before = if (append && f.exists()) f.length() else 0L
                if (!NativeInput.canWrite(before, raw.size)) return false
                FileOutputStream(f, append).use { out ->
                    out.write(raw)
                    out.flush()
                }
                true
            } catch (_: Throwable) {
                false
            }
        }

        @JavascriptInterface
        fun deleteNativeModel(fileName: String): Boolean {
            return try {
                OnnxMcrEngine.unloadModel(fileName)
                modelFile(fileName).delete()
            } catch (_: Throwable) {
                false
            }
        }

        @JavascriptInterface
        fun downloadOfficialModel(callbackId: String, fileName: String) {
            if (!NativeInput.validCallback(callbackId) || fileName !in NativeInput.ALLOWED_MODEL_FILES) {
                emitJsCallback(callbackId, JSONObject().put("ok", false).put("error", "허용되지 않은 모델입니다."))
                return
            }
            scope.launch {
                var conn: HttpURLConnection? = null
                val finalFile = modelFile(fileName)
                val partFile = File(modelsDir(), "$fileName.part")
                try {
                    if (partFile.exists()) partFile.delete()
                    var currentUrl = "https://github.com/Hot6Mania/majong-party/releases/download/models-v1/$fileName"
                    for (hop in 0 until 6) {
                        val u = URL(currentUrl)
                        if (!SelfUpdater.trustedDownload(u)) throw SecurityException("Untrusted host: ${u.host}")
                        val c = (u.openConnection() as HttpURLConnection).apply {
                            instanceFollowRedirects = false
                            connectTimeout = 20_000
                            readTimeout = 120_000
                            setRequestProperty("User-Agent", "majong-party-android/${BuildConfig.VERSION_NAME}")
                            setRequestProperty("Accept", "application/octet-stream,*/*")
                        }
                        conn = c
                        val code = c.responseCode
                        if (code in 300..399) {
                            val loc = c.getHeaderField("Location") ?: throw IllegalStateException("Redirect missing")
                            c.disconnect()
                            currentUrl = URL(u, loc).toString()
                            continue
                        }
                        if (code != 200) throw IllegalStateException("다운로드 실패 (HTTP $code)")
                        break
                    }
                    val finalConn = conn ?: throw IllegalStateException("리다이렉트 초과")
                    val total = finalConn.contentLengthLong
                    if (total > NativeInput.MAX_MODEL) throw SecurityException("모델 용량 초과")

                    val sha = MessageDigest.getInstance("SHA-256")
                    var loaded = 0L
                    var lastEmit = 0L
                    finalConn.inputStream.use { input ->
                        FileOutputStream(partFile).use { out ->
                            val buf = ByteArray(65536)
                            while (true) {
                                val n = input.read(buf)
                                if (n <= 0) break
                                loaded += n
                                if (loaded > NativeInput.MAX_MODEL) throw SecurityException("모델 용량 초과")
                                out.write(buf, 0, n)
                                sha.update(buf, 0, n)
                                if (loaded - lastEmit >= 256 * 1024 || (total > 0 && loaded >= total)) {
                                    lastEmit = loaded
                                    emitJsProgress(callbackId, loaded, maxOf(total, loaded), fileName)
                                }
                            }
                            out.flush()
                        }
                    }
                    if (total > 0 && loaded != total) throw IllegalStateException("다운로드가 중단되었습니다.")
                    if (finalFile.exists()) finalFile.delete()
                    if (!partFile.renameTo(finalFile)) throw IllegalStateException("모델 저장 실패")
                    val hex = sha.digest().joinToString("") { "%02x".format(it) }
                    emitJsProgress(callbackId, loaded, loaded, fileName)
                    emitJsCallback(
                        callbackId,
                        JSONObject()
                            .put("ok", true)
                            .put("fileName", fileName)
                            .put("sizeBytes", loaded)
                            .put("sha256", hex),
                    )
                } catch (t: Throwable) {
                    try { partFile.delete() } catch (_: Throwable) {}
                    emitJsCallback(callbackId, JSONObject().put("ok", false).put("error", t.message ?: "모델 다운로드 실패"))
                } finally {
                    conn?.disconnect()
                }
            }
        }

        // ---- Native ONNX Runtime Inference ----

        @JavascriptInterface
        fun loadOnnxModel(callbackId: String, modelKey: String, fileNamesJson: String) {
            if (!NativeInput.validCallback(callbackId)) return
            scope.launch {
                try {
                    val arr = JSONArray(fileNamesJson)
                    val names = (0 until arr.length()).map { arr.getString(it) }
                    val providers = OnnxMcrEngine.loadModel(modelsDir(), modelKey, names, isLowRam())
                    val pArr = JSONArray()
                    for (p in providers) pArr.put(p)
                    emitJsCallback(callbackId, JSONObject().put("ok", true).put("providers", pArr))
                } catch (t: Throwable) {
                    emitJsCallback(callbackId, JSONObject().put("ok", false).put("error", t.message ?: "ONNX 로드 실패"))
                }
            }
        }

        @JavascriptInterface
        fun inferResfused38(callbackId: String, modelKey: String, obsB64: String, maskB64: String) {
            if (!NativeInput.validCallback(callbackId)) return
            scope.launch {
                try {
                    val logits = OnnxMcrEngine.inferResfused38(
                        modelKey,
                        OnnxMcrEngine.decodeF32(obsB64),
                        OnnxMcrEngine.decodeF32(maskB64),
                    )
                    emitJsCallback(callbackId, JSONObject().put("ok", true).put("logitsB64", OnnxMcrEngine.encodeF32(logits)))
                } catch (t: Throwable) {
                    emitJsCallback(callbackId, JSONObject().put("ok", false).put("error", t.message ?: "추론 실패"))
                }
            }
        }

        @JavascriptInterface
        fun inferArthals60(callbackId: String, modelKey: String, obsB64: String, vecB64: String, maskB64: String) {
            if (!NativeInput.validCallback(callbackId)) return
            scope.launch {
                try {
                    val logits = OnnxMcrEngine.inferArthals60(
                        modelKey,
                        OnnxMcrEngine.decodeF32(obsB64),
                        OnnxMcrEngine.decodeF32(vecB64),
                        OnnxMcrEngine.decodeF32(maskB64),
                    )
                    emitJsCallback(callbackId, JSONObject().put("ok", true).put("logitsB64", OnnxMcrEngine.encodeF32(logits)))
                } catch (t: Throwable) {
                    emitJsCallback(callbackId, JSONObject().put("ok", false).put("error", t.message ?: "추론 실패"))
                }
            }
        }

        @JavascriptInterface
        fun inferHzl96(callbackId: String, modelKey: String, obsB64: String, vecB64: String, maskB64: String) {
            if (!NativeInput.validCallback(callbackId)) return
            scope.launch {
                try {
                    val logits = OnnxMcrEngine.inferHzl96(
                        modelKey,
                        OnnxMcrEngine.decodeF32(obsB64),
                        OnnxMcrEngine.decodeF32(vecB64),
                        OnnxMcrEngine.decodeF32(maskB64),
                    )
                    emitJsCallback(callbackId, JSONObject().put("ok", true).put("logitsB64", OnnxMcrEngine.encodeF32(logits)))
                } catch (t: Throwable) {
                    emitJsCallback(callbackId, JSONObject().put("ok", false).put("error", t.message ?: "추론 실패"))
                }
            }
        }

        @JavascriptInterface
        fun inferMarsToken(
            callbackId: String,
            modelKey: String,
            featuresB64: String,
            featureMaskB64: String,
            actionsB64: String,
            actionMaskB64: String,
            actionTokenMaskB64: String,
            numActions: Int,
        ) {
            if (!NativeInput.validCallback(callbackId)) return
            scope.launch {
                try {
                    val out = OnnxMcrEngine.inferMarsToken(
                        modelKey,
                        OnnxMcrEngine.decodeF32(featuresB64),
                        OnnxMcrEngine.decodeF32(featureMaskB64),
                        OnnxMcrEngine.decodeF32(actionsB64),
                        OnnxMcrEngine.decodeF32(actionMaskB64),
                        OnnxMcrEngine.decodeF32(actionTokenMaskB64),
                        numActions,
                    )
                    emitJsCallback(callbackId, out)
                } catch (t: Throwable) {
                    emitJsCallback(callbackId, JSONObject().put("ok", false).put("error", t.message ?: "추론 실패"))
                }
            }
        }

        @JavascriptInterface
        fun inferDealInBatch(callbackId: String, modelKey: String, obsBatchB64: String, batchSize: Int) {
            if (!NativeInput.validCallback(callbackId)) return
            scope.launch {
                try {
                    val probs = OnnxMcrEngine.inferDealInBatch(
                        modelKey,
                        OnnxMcrEngine.decodeF32(obsBatchB64),
                        batchSize,
                    )
                    emitJsCallback(callbackId, JSONObject().put("ok", true).put("probsB64", OnnxMcrEngine.encodeF32(probs)))
                } catch (t: Throwable) {
                    emitJsCallback(callbackId, JSONObject().put("ok", false).put("error", t.message ?: "방총 추론 실패"))
                }
            }
        }

        @JavascriptInterface
        fun unloadOnnxModel(modelKey: String) {
            OnnxMcrEngine.unloadModel(modelKey)
        }

        // ---- Self-Updater & Web OTA (paipu-review exact contract) ----

        @JavascriptInterface
        fun checkForUpdate(callbackId: String) {
            if (!BuildConfig.ENABLE_SELF_UPDATE || !NativeInput.validCallback(callbackId)) {
                emitJsCallback(callbackId, JSONObject().put("ok", false).put("error", "업데이트 비활성화"))
                return
            }
            scope.launch {
                try {
                    val info = SelfUpdater.checkLatest(applicationContext)
                    emitJsCallback(
                        callbackId,
                        JSONObject()
                            .put("ok", true)
                            .put("currentVersion", info.currentVersion)
                            .put("latestVersion", info.latestVersion)
                            .put("hasUpdate", info.hasUpdate)
                            .put("apkUrl", info.apkUrl)
                            .put("updateKind", info.updateKind)
                            .put("otaUrl", info.otaUrl)
                            .put("releaseNotes", info.releaseNotes)
                            .put("releases", SelfUpdater.releasesToJsonArray(info.releases)),
                    )
                } catch (t: Throwable) {
                    emitJsCallback(callbackId, JSONObject().put("ok", false).put("error", t.message ?: "업데이트 확인 실패"))
                }
            }
        }

        @JavascriptInterface
        fun downloadAndInstallUpdate(callbackId: String, apkUrl: String, version: String) {
            if (!BuildConfig.ENABLE_SELF_UPDATE || !NativeInput.validCallback(callbackId)) {
                emitJsCallback(callbackId, JSONObject().put("ok", false).put("error", "업데이트 비활성화"))
                return
            }
            ensureNotificationPermission()
            activeUpdateCbId = callbackId
            UpdateDownloadService.start(applicationContext, apkUrl, version)
        }

        @JavascriptInterface
        fun downloadAndApplyOtaUpdate(callbackId: String, otaUrl: String, version: String) {
            if (!BuildConfig.ENABLE_SELF_UPDATE || !NativeInput.validCallback(callbackId)) {
                emitJsCallback(callbackId, JSONObject().put("ok", false).put("error", "웹 업데이트 비활성화"))
                return
            }
            scope.launch {
                try {
                    WebBundleManager.downloadAndActivate(
                        ctx = applicationContext,
                        otaUrl = otaUrl,
                        version = version,
                        onProgress = { pct -> emitJsProgress(callbackId, pct.toLong(), 100L, "웹 업데이트 준비 중… $pct%") },
                        onStateChanged = { emitUpdateStateToJs() },
                    )
                    emitJsCallback(callbackId, JSONObject().put("ok", true).put("applied", true))
                    runOnUiThread {
                        if (!isDestroyed && !isFinishing) {
                            scheduleOtaBootWatchdogIfNeeded()
                            try { webView.clearCache(true) } catch (_: Throwable) {}
                            webView.loadUrl("https://${NativeInput.HOST}/index.html")
                        }
                    }
                } catch (t: Throwable) {
                    emitJsCallback(callbackId, JSONObject().put("ok", false).put("error", t.message ?: "웹 업데이트 실패"))
                }
            }
        }

        @JavascriptInterface
        fun markWebBootHealthy() {
            if (!BuildConfig.ENABLE_SELF_UPDATE) return
            cancelOtaBootWatchdog()
            WebBundleManager.markBootHealthy(applicationContext)
        }

        @JavascriptInterface
        fun getUpdateDownloadState(): String {
            return WebBundleManager.getOtaStateJson() ?: UpdateDownloadService.getStateJson()
        }

        @JavascriptInterface
        fun launchPendingUpdateInstall(callbackId: String) {
            if (!BuildConfig.ENABLE_SELF_UPDATE || !NativeInput.validCallback(callbackId)) {
                emitJsCallback(callbackId, JSONObject().put("ok", false).put("error", "업데이트 비활성화"))
                return
            }
            val ready = UpdateDownloadService.getReadyApkFile()
            if (ready == null) {
                emitJsCallback(callbackId, JSONObject().put("ok", false).put("error", "준비된 설치 파일이 없습니다."))
                return
            }
            requestInstall(ready, callbackId)
        }
    }

    companion object {
        @Volatile
        var isForegroundActivityActive: Boolean = false

        @Volatile
        private var activeActivityRef: WeakReference<MainActivity>? = null

        fun launchSystemInstallerFromActivity(confirmIntent: Intent, sessionId: Int): Boolean {
            val act = activeActivityRef?.get() ?: return false
            if (act.isFinishing || act.isDestroyed || !act.isActivityVisible) return false
            act.runOnUiThread {
                try {
                    act.startActivity(confirmIntent)
                } catch (_: Throwable) {
                    SelfUpdater.clearActiveInstallTracking()
                }
            }
            return true
        }

        fun triggerAutoRetryInstall(apkFile: File): Boolean {
            val act = activeActivityRef?.get() ?: return false
            if (act.isFinishing || act.isDestroyed || !act.isActivityVisible) return false
            act.requestInstall(apkFile, null, attempt = 2)
            return true
        }
    }
}
