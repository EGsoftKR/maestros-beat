package com.linkbeat.app

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.widget.Toast
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import java.util.concurrent.atomic.AtomicInteger

/**
 * Downloads a shared link while the app is closed, so "Share → LINKBEAT" needs no further taps.
 * The finished track waits in Engine's pending queue and is turned into a chart the next time
 * the app is opened (tapping the notification opens it right away).
 */
class ExtractService : Service() {

    private val running = AtomicInteger(0)

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val url = intent?.getStringExtra(EXTRA_URL)
        Diag.init(applicationContext); Diag.log("ExtractService start")
        createChannel()
        startForegroundCompat(notification("음원을 가져오는 중", url ?: "", 0, true))
        if (url.isNullOrBlank()) { stopSelf(); return START_NOT_STICKY }

        running.incrementAndGet()
        Engine.initAsync(applicationContext)
        var lastShown = 0
        Engine.extract(
            applicationContext, url,
            onProgress = { p, stage ->
                val pct = (p * 100).toInt()
                if (pct >= lastShown + 5 || stage == "convert") {
                    lastShown = pct
                    notify(notification(if (stage == "convert") "음원 변환 중" else "음원을 가져오는 중 $pct%", url, pct, stage != "convert"))
                }
            },
            onDone = { job ->
                val ok = job.optString("status") == "done"
                val title = if (ok) "가져오기 완료 — 탭하면 채보를 만듭니다" else "가져오기 실패"
                val text = if (ok) job.optString("title") else job.optString("error")
                notify(notification(title, text, 100, false, done = true, success = ok))
                // notifications may be denied (the user can share before ever opening the app)
                if (!NotificationManagerCompat.from(this).areNotificationsEnabled()) {
                    Handler(Looper.getMainLooper()).post {
                        Toast.makeText(this, if (ok) "LINKBEAT: 가져오기 완료 — 앱을 열면 채보가 만들어집니다" else "LINKBEAT: $text", Toast.LENGTH_LONG).show()
                    }
                }
                if (running.decrementAndGet() <= 0) stopForegroundCompat()
            },
        )
        return START_NOT_STICKY
    }

    private fun createChannel() {
        if (Build.VERSION.SDK_INT < 26) return
        val ch = NotificationChannel(CHANNEL, "음원 가져오기", NotificationManager.IMPORTANCE_LOW).apply {
            description = "공유한 링크에서 음원을 내려받는 동안 표시됩니다"
            setShowBadge(false)
        }
        getSystemService(NotificationManager::class.java).createNotificationChannel(ch)
    }

    private fun notification(title: String, text: String, progress: Int, indeterminate: Boolean, done: Boolean = false, success: Boolean = true): Notification {
        val open = PendingIntent.getActivity(
            this, 0,
            Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        return NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_notify)
            .setContentTitle(title)
            .setContentText(text.take(120))
            .setStyle(NotificationCompat.BigTextStyle().bigText(text.take(240)))
            .setContentIntent(open)
            .setOngoing(!done)
            .setAutoCancel(done)
            .setOnlyAlertOnce(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .apply { if (!done) setProgress(100, progress, indeterminate) else if (!success) setSmallIcon(R.drawable.ic_notify) }
            .build()
    }

    private fun startForegroundCompat(n: Notification) {
        if (Build.VERSION.SDK_INT >= 34) startForeground(NOTIF_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
        else startForeground(NOTIF_ID, n)
    }

    private fun stopForegroundCompat() {
        if (Build.VERSION.SDK_INT >= 24) stopForeground(STOP_FOREGROUND_DETACH) else @Suppress("DEPRECATION") stopForeground(false)
        stopSelf()
    }

    private fun notify(n: Notification) {
        if (NotificationManagerCompat.from(this).areNotificationsEnabled()) {
            runCatching { NotificationManagerCompat.from(this).notify(NOTIF_ID, n) }
        }
    }

    companion object {
        private const val CHANNEL = "extract"
        private const val NOTIF_ID = 1001
        const val EXTRA_URL = "url"

        fun start(ctx: Context, url: String) {
            val i = Intent(ctx, ExtractService::class.java).putExtra(EXTRA_URL, url)
            if (Build.VERSION.SDK_INT >= 26) ctx.startForegroundService(i) else ctx.startService(i)
        }
    }
}
