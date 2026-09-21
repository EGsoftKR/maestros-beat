package com.linkbeat.app

import android.content.Intent
import android.widget.ProgressBar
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
 * Update check: on launch, compares this build with the latest GitHub release. If a newer APK exists
 * the player is asked, the APK is downloaded into the cache and handed to the system installer.
 * Updates install over the existing app (same signing key), so the library and scores are kept.
 */
object Updater {
    private const val REPO = "yunch0315/linkbeat"
    private const val ASSET = "LINKBEAT.apk"

    private class Release(val tag: String, val url: String, val size: Long)

    fun check(activity: AppCompatActivity) {
        thread(name = "update-check") {
            // offline or rate-limited: just play
            val rel = runCatching { fetchLatest() }.getOrNull() ?: return@thread
            if (!isNewer(rel.tag, BuildConfig.VERSION_NAME)) return@thread
            Diag.log("update available ${rel.tag} (current v${BuildConfig.VERSION_NAME})")
            activity.runOnUiThread { if (alive(activity)) ask(activity, rel) }
        }
    }

    private fun alive(a: AppCompatActivity) = !a.isFinishing && !a.isDestroyed

    private fun fetchLatest(): Release? {
        val c = URL("https://api.github.com/repos/$REPO/releases/latest").openConnection() as HttpURLConnection
        try {
            c.connectTimeout = 8000
            c.readTimeout = 8000
            c.setRequestProperty("Accept", "application/vnd.github+json")
            c.setRequestProperty("User-Agent", "LINKBEAT/${BuildConfig.VERSION_NAME}")
            if (c.responseCode != 200) return null
            val json = JSONObject(c.inputStream.bufferedReader().use { it.readText() })
            val assets = json.getJSONArray("assets")
            for (i in 0 until assets.length()) {
                val a = assets.getJSONObject(i)
                if (a.getString("name") == ASSET) return Release(json.getString("tag_name"), a.getString("browser_download_url"), a.optLong("size"))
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

    private fun ask(activity: AppCompatActivity, rel: Release) {
        AlertDialog.Builder(activity)
            .setTitle("LINKBEAT 업데이트")
            .setMessage("새 버전 ${rel.tag}이(가) 있습니다. (현재 v${BuildConfig.VERSION_NAME})\n지금 다운로드할까요? 기록과 곡 목록은 그대로 유지됩니다.")
            .setPositiveButton("다운로드") { _, _ -> download(activity, rel) }
            .setNegativeButton("나중에", null)
            .show()
    }

    private fun download(activity: AppCompatActivity, rel: Release) {
        val bar = ProgressBar(activity, null, android.R.attr.progressBarStyleHorizontal).apply {
            max = 100
            val pad = (24 * resources.displayMetrics.density).toInt()
            setPadding(pad, pad, pad, 0)
        }
        val cancelled = AtomicBoolean(false)
        val dialog = AlertDialog.Builder(activity)
            .setTitle("업데이트 다운로드 중")
            .setView(bar)
            .setCancelable(false)
            .setNegativeButton("취소") { _, _ -> cancelled.set(true) }
            .show()

        thread(name = "update-download") {
            val dir = File(activity.cacheDir, "update").apply { deleteRecursively(); mkdirs() }
            val apk = File(dir, "LINKBEAT-${rel.tag}.apk")
            val result = runCatching {
                // GitHub redirects to its CDN; HttpURLConnection follows https → https redirects itself
                val c = URL(rel.url).openConnection() as HttpURLConnection
                try {
                    c.connectTimeout = 10000
                    c.readTimeout = 20000
                    c.setRequestProperty("User-Agent", "LINKBEAT/${BuildConfig.VERSION_NAME}")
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
                                if (pct != shown) { shown = pct; activity.runOnUiThread { bar.progress = pct } }
                            }
                        }
                    }
                    if (total > 0 && got != total) error("다운로드가 중간에 끊겼습니다")
                } finally {
                    c.disconnect()
                }
            }
            activity.runOnUiThread {
                if (!alive(activity)) return@runOnUiThread
                dialog.dismiss()
                when {
                    result.isSuccess -> install(activity, apk)
                    cancelled.get() -> apk.delete()
                    else -> {
                        apk.delete()
                        Diag.log("update download failed: ${result.exceptionOrNull()}")
                        AlertDialog.Builder(activity)
                            .setTitle("LINKBEAT 업데이트")
                            .setMessage("업데이트를 다운로드하지 못했습니다.\n${result.exceptionOrNull()?.message ?: ""}")
                            .setPositiveButton("확인", null)
                            .show()
                    }
                }
            }
        }
    }

    /** Hands the APK to the system installer; Android itself asks for the "install unknown apps" permission if needed. */
    private fun install(activity: AppCompatActivity, apk: File) {
        val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.files", apk)
        val intent = Intent(Intent.ACTION_VIEW)
            .setDataAndType(uri, "application/vnd.android.package-archive")
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
        runCatching { activity.startActivity(intent) }.onFailure { Diag.log("update install failed: $it") }
    }
}
