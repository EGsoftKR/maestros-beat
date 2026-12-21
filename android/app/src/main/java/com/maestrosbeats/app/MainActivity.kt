package com.maestrosbeats.app

import android.annotation.SuppressLint
import android.content.Intent
import android.content.pm.ActivityInfo
import android.content.res.Configuration
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.RenderProcessGoneDetail
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import androidx.activity.addCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.webkit.WebViewAssetLoader
import androidx.webkit.WebViewClientCompat

/**
 * Maestro's Beats Android shell: runs the web game from APK assets on a secure https origin
 * (appassets.androidplatform.net), full screen, with NativeBridge replacing the local server.
 */
class MainActivity : AppCompatActivity() {

    private lateinit var web: WebView
    private lateinit var bridge: NativeBridge
    private var pageReady = false
    private var insetsJs = ""
    private var fileCallback: ValueCallback<Array<Uri>>? = null

    private val pickAudio = registerForActivityResult(ActivityResultContracts.GetContent()) { uri ->
        fileCallback?.onReceiveValue(uri?.let { arrayOf(it) })
        fileCallback = null
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        Diag.init(applicationContext)
        Diag.log("onCreate savedState=${savedInstanceState != null} action=${intent?.action} flags=0x${Integer.toHexString(intent?.flags ?: 0)} task=$taskId")
        WindowCompat.setDecorFitsSystemWindows(window, false)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        window.attributes = window.attributes.apply {
            layoutInDisplayCutoutMode = if (Build.VERSION.SDK_INT >= 30)
                WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS
            else WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
        }

        bridge = NativeBridge(this)
        if (applicationInfo.flags and android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE != 0) {
            WebView.setWebContentsDebuggingEnabled(true)
        }
        web = buildWeb()
        setContentView(web)
        hideSystemBars()
        preferHighRefreshRate()

        onBackPressedDispatcher.addCallback(this) {
            web.evaluateJavascript("window.__mbBack ? String(window.__mbBack()) : 'false'") { r ->
                if (r == null || !r.contains("true")) {
                    Diag.log("back at root → moveTaskToBack")
                    moveTaskToBack(true)
                }
            }
        }

        if (savedInstanceState == null) {
            web.loadUrl("https://$ORIGIN_HOST/assets/www/index.html")
            Updater.check(this)
        } else {
            web.restoreState(savedInstanceState)
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun buildWeb(): WebView {
        val w = WebView(this)
        w.setBackgroundColor(0xFF0A0710.toInt())
        w.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false)
        // Holding a lane for ~0.5 s is a "long press" to Android: prevent text selection & system buzz.
        w.isHapticFeedbackEnabled = false
        w.isLongClickable = false
        w.setOnLongClickListener { true }

        w.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            mediaPlaybackRequiresUserGesture = false
            allowFileAccess = false
            allowContentAccess = true
            textZoom = 100
            cacheMode = WebSettings.LOAD_DEFAULT
        }

        val assets = WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()

        w.webViewClient = object : WebViewClientCompat() {
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
                val resp = assets.shouldInterceptRequest(request.url) ?: return null
                val path = request.url.path?.lowercase() ?: ""
                val forcedMime = when {
                    path.endsWith(".js") || path.endsWith(".mjs") -> "text/javascript"
                    path.endsWith(".json") -> "application/json"
                    path.endsWith(".webmanifest") -> "application/manifest+json"
                    path.endsWith(".m4a") -> "audio/mp4"
                    path.endsWith(".opus") || path.endsWith(".ogg") -> "audio/ogg"
                    path.endsWith(".woff2") -> "font/woff2"
                    else -> null
                }
                if (forcedMime != null && (resp.mimeType.isNullOrBlank() || resp.mimeType == "text/plain" || resp.mimeType == "application/octet-stream")) {
                    resp.mimeType = forcedMime
                }
                return resp
            }

            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                if (request.url.host == ORIGIN_HOST) return false
                runCatching { startActivity(Intent(Intent.ACTION_VIEW, request.url)) }
                return true
            }

            override fun onPageFinished(view: WebView, url: String) {
                pageReady = true
                if (insetsJs.isNotEmpty()) view.evaluateJavascript(insetsJs, null)
            }

            override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                Diag.log("renderer gone didCrash=${detail.didCrash()} → rebuilding WebView")
                recoverWeb(view)
                return true
            }
        }

        w.webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
                fileCallback?.onReceiveValue(null)
                fileCallback = callback
                pickAudio.launch("audio/*")
                return true
            }
        }

        w.addJavascriptInterface(bridge, "MaestroNative")

        // Punch-hole / cutout insets → CSS variables (--n-left etc.), so HUD and lanes avoid the camera
        ViewCompat.setOnApplyWindowInsetsListener(w) { v, insets ->
            val i = insets.getInsets(WindowInsetsCompat.Type.displayCutout() or WindowInsetsCompat.Type.systemBars())
            val d = resources.displayMetrics.density
            insetsJs = "(()=>{const s=document.documentElement.style;" +
                "s.setProperty('--n-top','${i.top / d}px');s.setProperty('--n-right','${i.right / d}px');" +
                "s.setProperty('--n-bottom','${i.bottom / d}px');s.setProperty('--n-left','${i.left / d}px');" +
                "window.dispatchEvent(new Event('resize'))})()"
            if (pageReady) (v as WebView).evaluateJavascript(insetsJs, null)
            insets
        }
        return w
    }

    private fun recoverWeb(dead: WebView) {
        pageReady = false
        (dead.parent as? ViewGroup)?.removeView(dead)
        runCatching { dead.destroy() }
        if (isFinishing || isDestroyed) return
        web = buildWeb()
        setContentView(web)
        requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_FULL_USER
        web.loadUrl("https://$ORIGIN_HOST/assets/www/index.html")
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        web.saveState(outState)
    }

    fun shareText(text: String) = runOnUiThread {
        runCatching {
            startActivity(Intent.createChooser(Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, text), L10n.t(this, "진단 로그 보내기")))
        }
    }

    /** Called from JS: phones lock to landscape while a 5K/7K song plays; wide screens stay free. */
    fun setPlayOrientation(mode: String) = runOnUiThread {
        requestedOrientation = if (mode == "landscape") ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
        else ActivityInfo.SCREEN_ORIENTATION_FULL_USER
    }

    private fun hideSystemBars() {
        WindowInsetsControllerCompat(window, window.decorView).apply {
            hide(WindowInsetsCompat.Type.systemBars())
            systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        }
    }

    /**
     * Ask for the panel's highest refresh rate in every way the platform offers. Choosing the display
     * mode alone is not enough: the system keeps a separate *render* rate (60 Hz by default on many
     * devices and for apps it does not know), and the view toolkit on Android 15+ votes each view's
     * rate by how it looks like it is moving — a WebView playing a canvas game looks idle to it.
     */
    private fun preferHighRefreshRate() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return
        runCatching {
            val d = display ?: return
            val cur = d.mode
            val best = d.supportedModes
                .filter { it.physicalWidth == cur.physicalWidth && it.physicalHeight == cur.physicalHeight }
                .maxByOrNull { it.refreshRate } ?: return
            // Only the note highway needs every refresh the panel has. Menus and story dialogue leave the
            // choice to the system (it still goes fast while a finger is scrolling), because holding a
            // phone at 120 Hz for a whole session is what makes it warm.
            val modeId = if (highRate) best.modeId else 0
            val rate = if (highRate) best.refreshRate else 0f
            val a = window.attributes
            if (a.preferredDisplayModeId != modeId || a.preferredRefreshRate != rate) {
                window.attributes = a.apply {
                    preferredDisplayModeId = modeId
                    preferredRefreshRate = rate
                }
                Diag.log(if (highRate) "display mode → ${best.physicalWidth}x${best.physicalHeight}@${best.refreshRate}Hz (was ${cur.refreshRate}Hz)" else "display mode → system default")
            }
            if (Build.VERSION.SDK_INT >= 35) {
                window.isFrameRatePowerSavingsBalanced = !highRate
                if (::web.isInitialized) web.requestedFrameRate = if (highRate) best.refreshRate else View.REQUESTED_FRAME_RATE_CATEGORY_DEFAULT
            }
        }.onFailure { Diag.log("refresh rate request failed: $it") }
    }

    private var highRate = false

    /** Called by the page when a song starts (true) and when it ends or is left (false). */
    fun setHighRate(on: Boolean) = runOnUiThread {
        if (highRate != on) { highRate = on; preferHighRefreshRate() }
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        preferHighRefreshRate()
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) {
            hideSystemBars()
            preferHighRefreshRate()
        }
    }

    override fun onStart() { super.onStart(); Diag.log("onStart") }
    override fun onStop() {
        Diag.log("onStop finishing=$isFinishing")
        web.evaluateJavascript("window.__mbPauseAudio && window.__mbPauseAudio()", null)
        web.pauseTimers()
        super.onStop()
    }
    override fun onRestart() { super.onRestart(); Diag.log("onRestart") }
    override fun onTrimMemory(level: Int) { super.onTrimMemory(level); Diag.log("onTrimMemory level=$level") }

    override fun onPause() {
        Diag.log("onPause")
        web.evaluateJavascript("window.__mbPauseAudio && window.__mbPauseAudio()", null)
        web.onPause()
        web.pauseTimers()
        super.onPause()
    }

    override fun onResume() {
        super.onResume()
        Diag.log("onResume")
        web.resumeTimers()
        web.onResume()
        web.evaluateJavascript("window.__mbResumeAudio && window.__mbResumeAudio()", null)
        hideSystemBars()
        preferHighRefreshRate()
        Updater.onResume(this)
    }

    override fun onDestroy() {
        Diag.log("onDestroy finishing=$isFinishing changingConfig=$isChangingConfigurations")
        web.destroy()
        super.onDestroy()
    }

    companion object {
        const val ORIGIN_HOST = "appassets.androidplatform.net"
    }
}
