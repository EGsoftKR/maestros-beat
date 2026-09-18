package com.linkbeat.app

import android.app.ActivityManager
import android.app.ApplicationExitInfo
import android.content.Context
import android.os.Build
import java.io.File
import java.io.PrintWriter
import java.io.StringWriter
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * On-device diagnostics (no adb needed): lifecycle events, crashes and — most useful — the reason
 * the OS gives for the previous process death. Kept in the app's private storage, capped in size,
 * shown in Settings so the player can copy/share it.
 */
object Diag {
    private const val MAX_LINES = 300
    private val fmt = SimpleDateFormat("MM-dd HH:mm:ss", Locale.US)
    private var file: File? = null
    private val lock = Any()

    fun init(ctx: Context) {
        if (file != null) return
        file = File(ctx.filesDir, "diag.log")
        val previous = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { t, e ->
            val sw = StringWriter()
            e.printStackTrace(PrintWriter(sw))
            log("CRASH in ${t.name}: " + sw.toString().lineSequence().take(12).joinToString(" | "))
            previous?.uncaughtException(t, e)
        }
        log("── process start · v${BuildConfig.VERSION_NAME} (${BuildConfig.BUILD_STAMP}) · ${Build.MANUFACTURER} ${Build.MODEL} · Android ${Build.VERSION.RELEASE}")
        logExitReasons(ctx)
    }

    /** Why did the OS end our previous processes? (API 30+) */
    private fun logExitReasons(ctx: Context) {
        if (Build.VERSION.SDK_INT < 30) return
        runCatching {
            val am = ctx.getSystemService(ActivityManager::class.java)
            val seen = ctx.getSharedPreferences("diag", Context.MODE_PRIVATE)
            val last = seen.getLong("lastExitTs", 0)
            val infos = am.getHistoricalProcessExitReasons(ctx.packageName, 0, 5).filter { it.timestamp > last }
            for (i in infos.sortedBy { it.timestamp }) {
                log("previous exit @${fmt.format(Date(i.timestamp))} proc=${i.processName.substringAfter(ctx.packageName).ifEmpty { "main" }} " +
                    "reason=${reasonName(i.reason)} importance=${i.importance} status=${i.status} desc=${i.description ?: "-"}")
            }
            infos.maxOfOrNull { it.timestamp }?.let { seen.edit().putLong("lastExitTs", it).apply() }
        }
    }

    private fun reasonName(r: Int) = when (r) {
        ApplicationExitInfo.REASON_ANR -> "ANR"
        ApplicationExitInfo.REASON_CRASH -> "CRASH"
        ApplicationExitInfo.REASON_CRASH_NATIVE -> "CRASH_NATIVE"
        ApplicationExitInfo.REASON_DEPENDENCY_DIED -> "DEPENDENCY_DIED"
        ApplicationExitInfo.REASON_EXCESSIVE_RESOURCE_USAGE -> "EXCESSIVE_RESOURCE_USAGE"
        ApplicationExitInfo.REASON_EXIT_SELF -> "EXIT_SELF"
        ApplicationExitInfo.REASON_INITIALIZATION_FAILURE -> "INITIALIZATION_FAILURE"
        ApplicationExitInfo.REASON_LOW_MEMORY -> "LOW_MEMORY"
        ApplicationExitInfo.REASON_OTHER -> "OTHER"
        ApplicationExitInfo.REASON_PERMISSION_CHANGE -> "PERMISSION_CHANGE"
        ApplicationExitInfo.REASON_SIGNALED -> "SIGNALED"
        ApplicationExitInfo.REASON_USER_REQUESTED -> "USER_REQUESTED"
        ApplicationExitInfo.REASON_USER_STOPPED -> "USER_STOPPED"
        12 -> "FREEZER"
        13 -> "PACKAGE_STATE_CHANGE"
        14 -> "PACKAGE_UPDATED"
        else -> "REASON_$r"
    }

    fun log(msg: String) {
        val f = file ?: return
        synchronized(lock) {
            runCatching {
                f.appendText("${fmt.format(Date())}  $msg\n")
                if (f.length() > 64_000) f.writeText(f.readLines().takeLast(MAX_LINES).joinToString("\n") + "\n")
            }
        }
    }

    fun read(): String = synchronized(lock) { runCatching { file?.readLines()?.takeLast(MAX_LINES)?.joinToString("\n") }.getOrNull() ?: "" }
}
