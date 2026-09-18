package com.linkbeat.app

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import android.widget.Toast

/**
 * Invisible target for "Share → LINKBEAT": hands the link to the background service and closes
 * immediately, so the user stays in YouTube (or wherever they shared from).
 */
class ShareActivity : Activity() {

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        Diag.init(applicationContext); Diag.log("ShareActivity received share")
        val url = extractUrl(intent)
        if (url == null) {
            Toast.makeText(this, "링크를 찾지 못했습니다", Toast.LENGTH_SHORT).show()
        } else {
            ExtractService.start(applicationContext, url)
            Toast.makeText(this, "LINKBEAT: 백그라운드에서 음원을 가져옵니다", Toast.LENGTH_SHORT).show()
        }
        finish()
        overridePendingTransition(0, 0)
    }

    private fun extractUrl(intent: Intent?): String? {
        if (intent == null) return null
        val text = listOfNotNull(
            intent.getStringExtra(Intent.EXTRA_TEXT),
            intent.dataString,
            intent.getStringExtra(Intent.EXTRA_SUBJECT),
        ).joinToString(" ")
        return Regex("https?://\\S+").find(text)?.value
    }
}
