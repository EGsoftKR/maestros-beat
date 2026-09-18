package com.linkbeat.app

import android.content.Context
import android.net.Uri
import com.yausername.ffmpeg.FFmpeg
import com.yausername.youtubedl_android.YoutubeDL
import com.yausername.youtubedl_android.YoutubeDLRequest
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors

/**
 * The extraction engine, independent of the UI: it is used both by the WebView bridge and by the
 * background service that handles "Share → LINKBEAT" while the app is closed.
 * Everything is written inside the app's private storage.
 */
object Engine {

    private val pool = Executors.newCachedThreadPool()
    private val jobs = ConcurrentHashMap<String, JSONObject>()
    private val pendingLock = Any()

    @Volatile var ready = false; private set
    @Volatile var initError: String? = null; private set
    @Volatile var version = ""; private set
    /** progress of the newest background job, for the notification and the UI badge */
    @Volatile var lastJobId: String? = null; private set

    fun mediaDir(ctx: Context) = File(ctx.filesDir, "media").apply { mkdirs() }
    private fun pendingFile(ctx: Context) = File(ctx.filesDir, "pending.json")

    fun init(ctx: Context) {
        if (ready || initError != null) return
        synchronized(this) {
            if (ready || initError != null) return
            try {
                YoutubeDL.getInstance().init(ctx)
                FFmpeg.getInstance().init(ctx)
                version = YoutubeDL.getInstance().versionName(ctx) ?: ""
                ready = true
            } catch (e: Throwable) {
                initError = e.message ?: e.toString()
            }
        }
    }

    fun initAsync(ctx: Context, then: (() -> Unit)? = null) {
        pool.execute {
            init(ctx)
            if (ready) autoUpdate(ctx)
            then?.invoke()
        }
    }

    fun job(id: String): JSONObject? = jobs[id]

    private fun newJob(): String {
        val id = UUID.randomUUID().toString().replace("-", "").take(10)
        jobs[id] = JSONObject().put("status", "running").put("progress", 0).put("stage", "start")
        lastJobId = id
        return id
    }

    private fun setJob(id: String, vararg kv: Pair<String, Any?>) {
        val j = jobs[id] ?: return
        synchronized(j) { kv.forEach { (k, v) -> j.put(k, v) } }
    }

    private fun waitReady(ctx: Context) {
        if (!ready && initError == null) init(ctx)
        initError?.let { throw IllegalStateException("추출 엔진 초기화 실패: $it") }
    }

    /**
     * Downloads the audio of [url]. [onProgress] reports 0..1 and a stage label.
     * The finished track is appended to pending.json so the UI can pick it up whenever it opens.
     */
    fun extract(
        ctx: Context,
        url: String,
        onProgress: ((Float, String) -> Unit)? = null,
        onDone: ((JSONObject) -> Unit)? = null,
    ): String {
        require(Regex("^https?://", RegexOption.IGNORE_CASE).containsMatchIn(url) && url.length <= 2000) { "http(s) 링크를 입력하세요" }
        val id = newJob()
        pool.execute {
            try {
                waitReady(ctx)
                val dir = mediaDir(ctx)
                val req = YoutubeDLRequest(url).apply {
                    addOption("--no-playlist")
                    addOption("--no-mtime")
                    addOption("--newline")
                    addOption("--progress")
                    addOption("--no-simulate")
                    addOption("--max-filesize", "150M")
                    addOption("--match-filter", "!is_live & duration<?1500")
                    addOption("-f", "bestaudio/best")
                    addOption("-x")
                    addOption("--audio-format", "mp3")
                    addOption("--audio-quality", "2")
                    addOption("-o", "${dir.absolutePath}/yt_%(id)s.%(ext)s")
                    addOption("--print", "after_move:LBDONE\t%(title)s\t%(filepath)s")
                }
                val res = YoutubeDL.getInstance().execute(req, id) { progress, _, line ->
                    when {
                        line.contains("[ExtractAudio]") -> { setJob(id, "stage" to "convert", "progress" to 1.0); onProgress?.invoke(1f, "convert") }
                        progress > 0 -> {
                            val p = (progress / 100f).coerceIn(0f, 1f)
                            setJob(id, "stage" to "download", "progress" to p.toDouble())
                            onProgress?.invoke(p, "download")
                        }
                    }
                }
                val done = res.out.lines().lastOrNull { it.startsWith("LBDONE\t") }
                    ?: throw IllegalStateException(res.err.lines().lastOrNull { it.contains("ERROR") } ?: "추출 결과를 찾지 못했습니다")
                val parts = done.split('\t', limit = 3)
                val entry = JSONObject()
                    .put("file", "/media/" + Uri.encode(File(parts[2]).name))
                    .put("title", parts[1])
                    .put("source", url)
                addPending(ctx, entry)
                setJob(id, "status" to "done", "progress" to 1.0, "stage" to "done",
                    "file" to entry.getString("file"), "title" to entry.getString("title"), "source" to url)
                onDone?.invoke(jobs[id]!!)
            } catch (e: Throwable) {
                var msg = e.message ?: e.toString()
                if (msg.contains("does not pass filter")) msg = "라이브 스트림이거나 25분을 넘는 영상은 지원하지 않습니다."
                msg.lines().lastOrNull { it.contains("ERROR") }?.let { msg = it }
                setJob(id, "status" to "error", "error" to msg.take(400))
                onDone?.invoke(jobs[id]!!)
            }
        }
        return id
    }

    fun update(ctx: Context): String {
        val id = newJob()
        pool.execute {
            try {
                waitReady(ctx)
                val st = YoutubeDL.getInstance().updateYoutubeDL(ctx, YoutubeDL.UpdateChannel.STABLE)
                version = YoutubeDL.getInstance().versionName(ctx) ?: version
                prefs(ctx).edit().putLong("lastUpdate", System.currentTimeMillis()).apply()
                setJob(id, "status" to "done", "progress" to 1.0,
                    "title" to if (st == YoutubeDL.UpdateStatus.DONE) "추출 엔진을 $version 으로 업데이트했습니다" else "추출 엔진이 이미 최신입니다 ($version)")
            } catch (e: Throwable) {
                setJob(id, "status" to "error", "error" to (e.message ?: e.toString()).take(300))
            }
        }
        return id
    }

    private fun prefs(ctx: Context) = ctx.getSharedPreferences("engine", Context.MODE_PRIVATE)

    /** YouTube changes often: refresh yt-dlp in the background at most every 3 days. */
    private fun autoUpdate(ctx: Context) {
        if (System.currentTimeMillis() - prefs(ctx).getLong("lastUpdate", 0) < 3L * 24 * 3600 * 1000) return
        runCatching {
            YoutubeDL.getInstance().updateYoutubeDL(ctx, YoutubeDL.UpdateChannel.STABLE)
            version = YoutubeDL.getInstance().versionName(ctx) ?: version
            prefs(ctx).edit().putLong("lastUpdate", System.currentTimeMillis()).apply()
        }
    }

    // ------------------------------------------------------------------ pending queue

    private fun addPending(ctx: Context, entry: JSONObject) = synchronized(pendingLock) {
        val f = pendingFile(ctx)
        val arr = runCatching { JSONArray(f.readText()) }.getOrDefault(JSONArray())
        arr.put(entry)
        f.writeText(arr.toString())
    }

    /** Tracks downloaded in the background, handed to the UI (and cleared) when it asks. */
    fun takePending(ctx: Context): JSONArray = synchronized(pendingLock) {
        val f = pendingFile(ctx)
        val arr = runCatching { JSONArray(f.readText()) }.getOrDefault(JSONArray())
        f.delete()
        arr
    }

    fun hasPending(ctx: Context) = pendingFile(ctx).exists()
}
