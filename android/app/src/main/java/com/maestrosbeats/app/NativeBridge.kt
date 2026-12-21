package com.maestrosbeats.app

import android.content.Context
import android.net.Uri
import android.os.Build
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.webkit.JavascriptInterface
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.UUID

/**
 * Same API as server.py, answered on-device using app private storage (filesDir).
 */
class NativeBridge(private val activity: MainActivity) {

    private val ctx: Context = activity.applicationContext
    private val scoresFile = File(ctx.filesDir, "scores.json")
    private val saveFile = File(ctx.filesDir, "save.json")
    private val lock = Any()

    // ------------------------------------------------------------------ JS entry points

    @JavascriptInterface
    fun request(method: String, path: String, body: String): String {
        val (code, payload) = try {
            route(method.uppercase(), path, if (body.isBlank()) JSONObject() else JSONObject(body))
        } catch (e: IllegalArgumentException) {
            400 to JSONObject().put("error", e.message)
        } catch (e: Throwable) {
            500 to JSONObject().put("error", e.message ?: e.toString())
        }
        return JSONObject().put("status", code).put("body", payload).toString()
    }

    @JavascriptInterface
    fun setOrientation(mode: String) = activity.setPlayOrientation(mode)

    @JavascriptInterface
    fun checkUpdate() = Updater.check(activity, manual = true)

    // ------------------------------------------------------------------ diagnostics

    @JavascriptInterface
    fun buildInfo(): String = "v${BuildConfig.VERSION_NAME} · ${BuildConfig.BUILD_STAMP}"

    @JavascriptInterface
    fun diagLog(): String = Diag.read()

    @JavascriptInterface
    fun diagNote(msg: String) = Diag.log("web: " + msg.take(300))

    @JavascriptInterface
    fun copyText(text: String) {
        val cm = ctx.getSystemService(Context.CLIPBOARD_SERVICE) as android.content.ClipboardManager
        cm.setPrimaryClip(android.content.ClipData.newPlainText("Maestro's Beats", text))
    }

    @JavascriptInterface
    fun shareText(text: String) = activity.shareText(text)

    /** "high" while a song is being played, "normal" everywhere else. */
    @JavascriptInterface
    fun setFrameRate(mode: String) = activity.setHighRate(mode == "high")

    // ------------------------------------------------------------------ haptics

    private val hapticThread = java.util.concurrent.Executors.newSingleThreadExecutor { r -> Thread(r, "haptics").apply { isDaemon = true } }

    private val vibrator: Vibrator? by lazy {
        val v = if (Build.VERSION.SDK_INT >= 31)
            (ctx.getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as? VibratorManager)?.defaultVibrator
        else @Suppress("DEPRECATION") (ctx.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator)
        if (v?.hasVibrator() == true) v else null
    }

    @JavascriptInterface
    fun hasHaptics(): Boolean = vibrator != null

    /** Short tick on every key/tap. 1 = soft, 2 = medium, 3 = strong. */
    @JavascriptInterface
    fun haptic(strength: Int) {
        val v = vibrator ?: return
        // The page's main thread waits for this call to return, and a vibrate() is a round trip to
        // the system server: do it on our own thread so a tap never costs the game a frame.
        hapticThread.execute { runCatching {
            if (Build.VERSION.SDK_INT >= 29 && v.areAllPrimitivesSupported(VibrationEffect.Composition.PRIMITIVE_CLICK)) {
                val scale = when (strength) { 1 -> 0.35f; 3 -> 1.0f; else -> 0.65f }
                v.vibrate(
                    VibrationEffect.startComposition()
                        .addPrimitive(VibrationEffect.Composition.PRIMITIVE_CLICK, scale)
                        .compose()
                )
            } else {
                val ms = when (strength) { 1 -> 8L; 3 -> 22L; else -> 14L }
                val amp = when (strength) { 1 -> 90; 3 -> 255; else -> 170 }
                v.vibrate(VibrationEffect.createOneShot(ms, amp))
            }
        } }
    }

    // ------------------------------------------------------------------ routing

    private fun route(method: String, path: String, body: JSONObject): Pair<Int, Any> {
        val uri = Uri.parse("https://local$path")
        val p = uri.path ?: ""
        return when {
            method == "GET" && p == "/api/status" -> 200 to JSONObject()
                .put("ok", true).put("native", true).put("haptics", vibrator != null)
            method == "GET" && p == "/api/save" -> 200 to loadSave()
            method == "POST" && p == "/api/save" -> 200 to writeSave(body)
            method == "GET" && p == "/api/scores" -> 200 to JSONObject().put(
                "rows",
                songBoard(loadScores(), uri.getQueryParameter("song") ?: "", uri.getQueryParameter("level")?.toIntOrNull() ?: 0)
            )
            method == "POST" && p == "/api/scores" -> 200 to submitScore(body)
            method == "GET" && p == "/api/ranking" -> 200 to JSONObject().put("rows", overallRanking(loadScores()))
            else -> 404 to JSONObject().put("error", "not found")
        }
    }

    // ------------------------------------------------------------------ save.json

    private fun loadSave(): JSONObject = synchronized(lock) {
        runCatching { JSONObject(saveFile.readText()) }.getOrDefault(JSONObject())
    }

    private fun writeSave(p: JSONObject): JSONObject {
        val key = p.optString("key")
        require(key == "settings" || key == "bests") { "잘못된 저장 항목" }
        synchronized(lock) {
            val db = loadSave()
            db.put(key, p.opt("value"))
            val tmp = File(saveFile.path + ".tmp")
            tmp.writeText(db.toString())
            tmp.renameTo(saveFile)
        }
        return JSONObject().put("ok", true)
    }

    // ------------------------------------------------------------------ scores.json

    private fun loadScores(): JSONArray = synchronized(lock) {
        runCatching { JSONObject(scoresFile.readText()).getJSONArray("entries") }.getOrDefault(JSONArray())
    }

    private fun saveScores(entries: JSONArray) = synchronized(lock) {
        val tmp = File(scoresFile.path + ".tmp")
        tmp.writeText(JSONObject().put("entries", entries).toString())
        tmp.renameTo(scoresFile)
    }

    private fun submitScore(p: JSONObject): JSONObject {
        val name = p.optString("name").trim().take(16)
        require(name.isNotEmpty()) { "이름을 입력하세요" }
        val score = p.optInt("score", -1)
        require(score in 0..1_000_000) { "잘못된 점수" }
        val level = p.optInt("level")
        require(level in LEVEL_WEIGHT) { "잘못된 레벨" }
        val song = p.optString("song").filter { it in '0'..'9' || it in 'a'..'f' }.take(64)
        require(song.isNotEmpty()) { "잘못된 곡 ID" }
        val counts = p.optJSONObject("counts") ?: JSONObject()
        val entry = JSONObject()
            .put("id", UUID.randomUUID().toString().replace("-", "").take(12))
            .put("song", song).put("songTitle", p.optString("songTitle").take(120))
            .put("level", level).put("name", name).put("score", score)
            .put("acc", Math.round(p.optDouble("acc", 0.0) * 100) / 100.0)
            .put("maxCombo", p.optInt("maxCombo")).put("grade", p.optString("grade").take(3))
            .put("fc", p.optBoolean("fc"))
            .put("counts", JSONObject().apply { listOf("perfect", "great", "good", "miss").forEach { put(it, counts.optInt(it)) } })
            .put("custom", p.optBoolean("custom", false))
            .put("time", System.currentTimeMillis() / 1000)
        val board = synchronized(lock) {
            val all = loadScores()
            all.put(entry)
            saveScores(all)
            songBoard(all, song, level)
        }
        var rank: Int? = null
        var best: JSONObject? = null
        for (i in 0 until board.length()) {
            val r = board.getJSONObject(i)
            if (r.getString("name") == name) { rank = i + 1; best = r; break }
        }
        return JSONObject().put("ok", true).put("rank", rank).put("total", board.length())
            .put("personalBest", best?.getString("id") == entry.getString("id")).put("rows", board)
    }

    private fun songBoard(all: JSONArray, song: String, level: Int, limit: Int = 50): JSONArray {
        val best = LinkedHashMap<String, JSONObject>()
        for (i in 0 until all.length()) {
            val e = all.getJSONObject(i)
            if (e.optString("song") != song || e.optInt("level") != level) continue
            val cur = best[e.getString("name")]
            if (cur == null || e.getInt("score") > cur.getInt("score") ||
                (e.getInt("score") == cur.getInt("score") && e.getDouble("acc") > cur.getDouble("acc"))
            ) best[e.getString("name")] = e
        }
        val rows = best.values.sortedWith(compareBy<JSONObject>({ -it.getInt("score") }, { -it.getDouble("acc") }, { it.getLong("time") }))
        return JSONArray(rows.take(limit))
    }

    // level ids: 1 = 3 keys, 4 = 4 keys (added later, hence the id), 2 = 5 keys, 3 = 7 keys
    private val LEVEL_WEIGHT = mapOf(1 to 1.0, 4 to 1.125, 2 to 1.25, 3 to 1.5)

    private fun overallRanking(all: JSONArray, limit: Int = 100): JSONArray {
        val best = HashMap<Triple<String, String, Int>, JSONObject>()
        val plays = HashMap<String, Int>()
        for (i in 0 until all.length()) {
            val e = all.getJSONObject(i)
            val name = e.getString("name")
            plays[name] = (plays[name] ?: 0) + 1
            val k = Triple(name, e.getString("song"), e.getInt("level"))
            if (best[k]?.getInt("score")?.let { it < e.getInt("score") } != false) best[k] = e
        }
        data class P(var total: Long = 0, var charts: Int = 0, var fc: Int = 0, var acc: Double = 0.0)
        val players = HashMap<String, P>()
        for ((k, e) in best) {
            val p = players.getOrPut(k.first) { P() }
            p.total += (e.getInt("score") * (LEVEL_WEIGHT[k.third] ?: 1.0)).toLong()
            p.charts++
            p.acc += e.getDouble("acc")
            if (e.optBoolean("fc")) p.fc++
        }
        val rows = players.map { (name, p) ->
            JSONObject().put("name", name).put("total", p.total).put("charts", p.charts).put("fc", p.fc)
                .put("avgAcc", Math.round(p.acc / p.charts * 100) / 100.0).put("plays", plays[name] ?: 0)
        }.sortedWith(compareBy({ -it.getLong("total") }, { -it.getDouble("avgAcc") }))
        return JSONArray(rows.take(limit))
    }
}
