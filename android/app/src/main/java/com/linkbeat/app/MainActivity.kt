package com.linkbeat.app

import android.annotation.SuppressLint
import android.content.Intent
import android.content.pm.ActivityInfo
import android.net.Uri
import android.os.Build
import android.os.Bundle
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
import org.json.JSONObject

/**
 * LINKBEAT shell: the web game runs from the APK's assets on a secure https origin
 * (appassets.androidplatform.net), full screen, with the native bridge replacing the local server.
 */
class MainActivity : AppCompatActivity() {

    private lateinit var web: WebView
    private lateinit var bridge: NativeBridge
    private var pageReady = false
    private var pendingShare: String? = null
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
        // only in debug builds — leaving this on in a release APK looks like tampering to scanners
        if (applicationInfo.flags and android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE != 0) {
            WebView.setWebContentsDebuggingEnabled(true)
        }
        web = buildWeb()
        setContentView(web)
        hideSystemBars()

        onBackPressedDispatcher.addCallback(this) {
            web.evaluateJavascript("window.__lbBack ? String(window.__lbBack()) : 'false'") { r ->
                // Leave like the Home button does instead of finish(): the task stays alive in Recents,
                // so coming back is a plain resume rather than a cold re-creation from a finished task.
                if (r == null || !r.contains("true")) { Diag.log("back at root → moveTaskToBack"); moveTaskToBack(true) }
            }
        }

        askNotificationPermission()
        handleIntent(intent)
        if (savedInstanceState == null) web.loadUrl("https://$ORIGIN_HOST/assets/www/index.html")
        else web.restoreState(savedInstanceState)
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun buildWeb(): WebView {
        val w = WebView(this)
        w.setBackgroundColor(0xFF07060D.toInt())
        // Keep the renderer at high priority even while the app is in the background: by default it is
        // waived when not visible, and Samsung's memory manager then kills it within minutes.
        w.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false)
        // Holding a lane for ~0.5 s is a "long press" to Android: WebView would start text selection and
        // fire the system LONG_PRESS haptic — felt as a second, unwanted buzz during hold notes.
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
            textZoom = 100 // system font scaling would break the game layout
            cacheMode = WebSettings.LOAD_DEFAULT
        }

        val assets = WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this))
            .addPathHandler("/media/", WebViewAssetLoader.InternalStoragePathHandler(this, bridge.mediaDir))
            .build()

        w.webViewClient = object : WebViewClientCompat() {
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
                assets.shouldInterceptRequest(request.url)

            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                if (request.url.host == ORIGIN_HOST) return false
                runCatching { startActivity(Intent(Intent.ACTION_VIEW, request.url)) }
                return true
            }

            override fun onPageFinished(view: WebView, url: String) {
                pageReady = true
                if (insetsJs.isNotEmpty()) view.evaluateJavascript(insetsJs, null)
                pendingShare?.let { deliverShare(it) }
                view.evaluateJavascript("window.__lbCheckPending && window.__lbCheckPending()", null)
            }

            /**
             * The OS may kill the (separate) renderer process to reclaim memory while we are in the
             * background. Unhandled, WebView kills the whole app and the Recents card becomes a dead
             * entry ("앱을 열지 못했어요"). Handle it: throw the dead WebView away and rebuild the page.
             */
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

        w.addJavascriptInterface(bridge, "LinkbeatNative")

        // punch-hole / cutout insets → CSS variables (--n-left etc.), so HUD and lanes avoid the camera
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
        // the library lives in IndexedDB, so the page can reopen the song the player was on
        web.loadUrl("https://$ORIGIN_HOST/assets/www/index.html?restored=1")
    }

    /** the background service needs this to show download progress */
    private val notifPermission = registerForActivityResult(ActivityResultContracts.RequestPermission()) { }

    private fun askNotificationPermission() {
        if (Build.VERSION.SDK_INT < 33) return
        if (checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) != android.content.pm.PackageManager.PERMISSION_GRANTED) {
            runCatching { notifPermission.launch(android.Manifest.permission.POST_NOTIFICATIONS) }
        }
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        web.saveState(outState)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        Diag.log("onNewIntent action=${intent.action} flags=0x${Integer.toHexString(intent.flags)}")
        askNotificationPermission()
        handleIntent(intent)
    }

    private fun handleIntent(intent: Intent?) {
        if (intent?.action != Intent.ACTION_SEND) return
        val text = intent.getStringExtra(Intent.EXTRA_TEXT) ?: return
        val url = Regex("https?://\\S+").find(text)?.value ?: return
        if (pageReady) deliverShare(url) else pendingShare = url
    }

    private fun deliverShare(url: String) {
        pendingShare = null
        web.evaluateJavascript("window.__lbShared && window.__lbShared(${JSONObject.quote(url)})", null)
    }

    fun shareText(text: String) = runOnUiThread {
        runCatching {
            startActivity(Intent.createChooser(Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, text), "진단 로그 보내기"))
        }
    }

    /** Called from JS: phones lock to landscape while a 5K/7K song plays; Fold inner screens stay free. */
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

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) hideSystemBars()
    }

    override fun onStart() { super.onStart(); Diag.log("onStart") }
    override fun onStop() { super.onStop(); Diag.log("onStop finishing=$isFinishing") }
    override fun onRestart() { super.onRestart(); Diag.log("onRestart") }
    override fun onTrimMemory(level: Int) { super.onTrimMemory(level); Diag.log("onTrimMemory level=$level") }

    override fun onPause() {
        Diag.log("onPause")
        web.onPause() // page becomes hidden → the game auto-pauses
        super.onPause()
    }

    override fun onResume() {
        super.onResume()
        Diag.log("onResume")
        web.onResume()
        hideSystemBars()
        if (pageReady) web.evaluateJavascript("window.__lbCheckPending && window.__lbCheckPending()", null)
    }

    override fun onDestroy() {
        Diag.log("onDestroy finishing=$isFinishing changingConfig=$isChangingConfigurations")
        bridge.shutdown()
        web.destroy()
        super.onDestroy()
    }

    companion object {
        const val ORIGIN_HOST = "appassets.androidplatform.net"
    }
}
