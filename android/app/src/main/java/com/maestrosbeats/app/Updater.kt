package com.maestrosbeats.app

import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.FileProvider
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.concurrent.thread

/**
 * Automatic in-app updater against GitHub Releases (EGsoftKR/maestros-beat).
 * - Checks on launch and whenever the app returns to foreground (throttled to 60 s).
 * - Automatically downloads newer APKs with a live progress dialog and hands off to Android's installer.
 * - Handles Android 8+ "Install unknown apps" permission cleanly and resumes install on return.
 */
object Updater {
    private const val REPO = "EGsoftKR/maestros-beat"
    private const val THROTTLE_MS = 60_000L

    private val busy = AtomicBoolean(false)
    @Volatile private var lastCheckMs = 0L
    @Volatile private var dismissedTag: String? = null
    @Volatile private var pendingApk: File? = null

    private class Release(val tag: String, val url: String, val size: Long)

    /** Called from MainActivity.onResume() to resume a pending install or periodically check for updates. */
    fun onResume(activity: AppCompatActivity) {
        val apk = pendingApk
        if (apk != null && apk.exists()) {
            if (canInstall(activity)) {
                pendingApk = null
                installNow(activity, apk)
                return
            }
        }
        check(activity, manual = false)
    }

    fun check(activity: AppCompatActivity, manual: Boolean = false) {
        val now = System.currentTimeMillis()
        if (!manual && now - lastCheckMs < THROTTLE_MS) return
        if (!busy.compareAndSet(false, true)) {
            if (manual) activity.runOnUiThread {
                Toast.makeText(activity, L10n.t(activity, "업데이트를 확인 중입니다…"), Toast.LENGTH_SHORT).show()
            }
            return
        }
        lastCheckMs = now
        if (manual) {
            dismissedTag = null
            activity.runOnUiThread {
                Toast.makeText(activity, L10n.t(activity, "최신 버전 확인 중…"), Toast.LENGTH_SHORT).show()
            }
        }
        thread(name = "update-check") {
            val rel = runCatching { fetchLatest() }.getOrNull()
            if (rel == null) {
                busy.set(false)
                if (manual) activity.runOnUiThread {
                    if (alive(activity)) Toast.makeText(activity, L10n.t(activity, "업데이트 서버에 연결하지 못했습니다."), Toast.LENGTH_SHORT).show()
                }
                return@thread
            }
            if (!isNewer(rel.tag, BuildConfig.VERSION_NAME)) {
                busy.set(false)
                if (manual) activity.runOnUiThread {
                    if (alive(activity)) Toast.makeText(activity, L10n.t(activity, "최신 버전입니다 (v%s)", BuildConfig.VERSION_NAME), Toast.LENGTH_SHORT).show()
                }
                return@thread
            }
            if (!manual && dismissedTag == rel.tag) {
                busy.set(false)
                return@thread
            }
            Diag.log("update available ${rel.tag} (current v${BuildConfig.VERSION_NAME}) → auto-downloading")
            activity.runOnUiThread {
                if (alive(activity)) download(activity, rel)
                else busy.set(false)
            }
        }
    }

    private fun alive(a: AppCompatActivity) = !a.isFinishing && !a.isDestroyed

    private fun canInstall(a: AppCompatActivity): Boolean =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) a.packageManager.canRequestPackageInstalls() else true

    private fun fetchLatest(): Release? {
        val c = URL("https://api.github.com/repos/$REPO/releases/latest").openConnection() as HttpURLConnection
        try {
            c.connectTimeout = 8000
            c.readTimeout = 8000
            c.useCaches = false
            c.setRequestProperty("Accept", "application/vnd.github+json")
            c.setRequestProperty("Cache-Control", "no-cache")
            c.setRequestProperty("User-Agent", "MaestrosBeats/${BuildConfig.VERSION_NAME}")
            if (c.responseCode != 200) return null
            val json = JSONObject(c.inputStream.bufferedReader().use { it.readText() })
            val assets = json.getJSONArray("assets")
            for (i in 0 until assets.length()) {
                val a = assets.getJSONObject(i)
                if (a.getString("name").endsWith(".apk", ignoreCase = true)) {
                    return Release(json.getString("tag_name"), a.getString("browser_download_url"), a.optLong("size"))
                }
            }
            return null
        } finally {
            c.disconnect()
        }
    }

    private fun parse(v: String) = v.trim().removePrefix("v").removePrefix("V").split('.').map { it.takeWhile(Char::isDigit).toIntOrNull() ?: 0 }

    private fun isNewer(latest: String, current: String): Boolean {
        val a = parse(latest)
        val b = parse(current)
        for (i in 0 until maxOf(a.size, b.size)) {
            val x = a.getOrElse(i) { 0 }
            val y = b.getOrElse(i) { 0 }
            if (x != y) return x > y
        }
        return false
    }

    private fun download(activity: AppCompatActivity, rel: Release) {
        val pad = (24 * activity.resources.displayMetrics.density).toInt()
        val label = TextView(activity).apply {
            text = L10n.t(activity, "새 버전 %s (현재 v%s) 자동 다운로드 중…\n완료되면 바로 설치 화면이 열립니다.", rel.tag, BuildConfig.VERSION_NAME)
            setPadding(pad, pad / 2, pad, pad / 2)
        }
        val bar = ProgressBar(activity, null, android.R.attr.progressBarStyleHorizontal).apply {
            max = 100
            setPadding(pad, 0, pad, 0)
        }
        val box = LinearLayout(activity).apply {
            orientation = LinearLayout.VERTICAL
            addView(label)
            addView(bar)
        }
        val cancelled = AtomicBoolean(false)
        val dialog = AlertDialog.Builder(activity)
            .setTitle(L10n.t(activity, "Maestro's Beats 자동 업데이트"))
            .setView(box)
            .setCancelable(false)
            .setNegativeButton(L10n.t(activity, "나중에")) { _, _ ->
                cancelled.set(true)
                dismissedTag = rel.tag
            }
            .show()

        thread(name = "update-download") {
            val dir = File(activity.cacheDir, "update").apply { deleteRecursively(); mkdirs() }
            val apk = File(dir, "MaestrosBeats-${rel.tag}.apk")
            val result = runCatching {
                val c = URL(rel.url).openConnection() as HttpURLConnection
                try {
                    c.connectTimeout = 10000
                    c.readTimeout = 30000
                    c.setRequestProperty("User-Agent", "MaestrosBeats/${BuildConfig.VERSION_NAME}")
                    if (c.responseCode != 200) error("HTTP ${c.responseCode}")
                    val total = c.contentLengthLong.takeIf { it > 0 } ?: rel.size
                    var got = 0L
                    var shown = -1
                    c.inputStream.use { input ->
                        apk.outputStream().use { out ->
                            val buf = ByteArray(64 * 1024)
                            while (true) {
                                if (cancelled.get()) error("cancelled")
                                val n = input.read(buf)
                                if (n < 0) break
                                out.write(buf, 0, n)
                                got += n
                                val pct = if (total > 0) (got * 100 / total).toInt() else 0
                                if (pct != shown) {
                                    shown = pct
                                    val mbGot = got / (1024 * 1024)
                                    val mbTot = total / (1024 * 1024)
                                    activity.runOnUiThread {
                                        bar.progress = pct
                                        label.text = L10n.t(activity, "새 버전 %s 다운로드 중… %s%% (%s / %s MB)", rel.tag, pct, mbGot, mbTot)
                                    }
                                }
                            }
                        }
                    }
                    if (total > 0 && got != total) error(L10n.t(activity, "다운로드가 중간에 끊겼습니다"))
                } finally {
                    c.disconnect()
                }
            }
            busy.set(false)
            activity.runOnUiThread {
                if (!alive(activity)) return@runOnUiThread
                runCatching { dialog.dismiss() }
                when {
                    result.isSuccess -> startInstall(activity, apk)
                    cancelled.get() -> apk.delete()
                    else -> {
                        apk.delete()
                        Diag.log("update download failed: ${result.exceptionOrNull()}")
                        AlertDialog.Builder(activity)
                            .setTitle(L10n.t(activity, "Maestro's Beats 업데이트"))
                            .setMessage(L10n.t(activity, "업데이트를 다운로드하지 못했습니다.\n%s", result.exceptionOrNull()?.message ?: ""))
                            .setPositiveButton(L10n.t(activity, "다시 시도")) { _, _ -> check(activity, manual = true) }
                            .setNegativeButton(L10n.t(activity, "닫기"), null)
                            .show()
                    }
                }
            }
        }
    }

    private fun startInstall(activity: AppCompatActivity, apk: File) {
        if (!canInstall(activity) && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            pendingApk = apk
            AlertDialog.Builder(activity)
                .setTitle(L10n.t(activity, "앱 설치 권한 필요"))
                .setMessage(L10n.t(activity, "자동 업데이트를 설치하려면 '알 수 없는 앱 설치' 권한을 한 번만 허용해 주세요.\n허용 후 돌아오면 설치가 바로 시작됩니다."))
                .setPositiveButton(L10n.t(activity, "권한 설정 열기")) { _, _ ->
                    val intent = Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${activity.packageName}"))
                    runCatching { activity.startActivity(intent) }
                }
                .setNegativeButton(L10n.t(activity, "취소")) { _, _ -> pendingApk = null }
                .show()
            return
        }
        installNow(activity, apk)
    }

    private fun installNow(activity: AppCompatActivity, apk: File) {
        val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.files", apk)
        val intent = Intent(Intent.ACTION_VIEW)
            .setDataAndType(uri, "application/vnd.android.package-archive")
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
        runCatching { activity.startActivity(intent) }.onFailure { Diag.log("update install failed: $it") }
    }
}
