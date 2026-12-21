package com.maestrosbeats.app

import android.content.Context
import org.json.JSONObject
import java.io.File

/**
 * Native-side text (update dialogs, toasts, share sheet) in the same language as the game:
 * the language picked in the game's settings (save.json → settings.lang), otherwise the first
 * supported language in the device's language list, otherwise English — the same rule as
 * public/js/i18n.js. Korean is the source text and the lookup key.
 */
object L10n {
    private val supported = listOf("ko", "en", "ja", "zh-CN")

    fun lang(ctx: Context): String {
        val saved = runCatching {
            JSONObject(File(ctx.filesDir, "save.json").readText()).optJSONObject("settings")?.optString("lang").orEmpty()
        }.getOrDefault("")
        if (saved in supported) return saved
        val locales = ctx.resources.configuration.locales
        for (i in 0 until locales.size()) {
            when (locales[i].language) {
                "ko" -> return "ko"
                "ja" -> return "ja"
                "zh" -> return "zh-CN"
                "en" -> return "en"
            }
        }
        return "en"
    }

    /** [ko] may contain %s placeholders, filled from [args] in order. */
    fun t(ctx: Context, ko: String, vararg args: Any?): String {
        val text = when (lang(ctx)) {
            "en" -> EN[ko]
            "ja" -> JA[ko]
            "zh-CN" -> ZH[ko]
            else -> null
        } ?: ko
        return if (args.isEmpty()) text else runCatching { text.format(*args) }.getOrDefault(text)
    }

    private val EN = mapOf(
        "업데이트를 확인 중입니다…" to "Checking for updates…",
        "최신 버전 확인 중…" to "Checking for the latest version…",
        "업데이트 서버에 연결하지 못했습니다." to "Could not reach the update server.",
        "최신 버전입니다 (v%s)" to "You're up to date (v%s)",
        "새 버전 %s (현재 v%s) 자동 다운로드 중…\n완료되면 바로 설치 화면이 열립니다." to "Downloading new version %s (current v%s)…\nThe install screen opens as soon as it finishes.",
        "Maestro's Beats 자동 업데이트" to "Maestro's Beats auto-update",
        "나중에" to "Later",
        "새 버전 %s 다운로드 중… %s%% (%s / %s MB)" to "Downloading new version %s… %s%% (%s / %s MB)",
        "다운로드가 중간에 끊겼습니다" to "The download was interrupted",
        "Maestro's Beats 업데이트" to "Maestro's Beats update",
        "업데이트를 다운로드하지 못했습니다.\n%s" to "Could not download the update.\n%s",
        "다시 시도" to "Retry",
        "닫기" to "Close",
        "앱 설치 권한 필요" to "Install permission needed",
        "자동 업데이트를 설치하려면 '알 수 없는 앱 설치' 권한을 한 번만 허용해 주세요.\n허용 후 돌아오면 설치가 바로 시작됩니다." to "To install updates automatically, allow \"Install unknown apps\" once.\nThe install starts as soon as you come back.",
        "권한 설정 열기" to "Open settings",
        "취소" to "Cancel",
        "진단 로그 보내기" to "Send diagnostic log",
    )

    private val JA = mapOf(
        "업데이트를 확인 중입니다…" to "アップデートを確認しています…",
        "최신 버전 확인 중…" to "最新バージョンを確認中…",
        "업데이트 서버에 연결하지 못했습니다." to "アップデートサーバーに接続できませんでした。",
        "최신 버전입니다 (v%s)" to "最新バージョンです (v%s)",
        "새 버전 %s (현재 v%s) 자동 다운로드 중…\n완료되면 바로 설치 화면이 열립니다." to "新しいバージョン %s（現在 v%s）を自動ダウンロード中…\n完了するとすぐにインストール画面が開きます。",
        "Maestro's Beats 자동 업데이트" to "Maestro's Beats 自動アップデート",
        "나중에" to "あとで",
        "새 버전 %s 다운로드 중… %s%% (%s / %s MB)" to "新しいバージョン %s をダウンロード中… %s%% (%s / %s MB)",
        "다운로드가 중간에 끊겼습니다" to "ダウンロードが途中で切れました",
        "Maestro's Beats 업데이트" to "Maestro's Beats アップデート",
        "업데이트를 다운로드하지 못했습니다.\n%s" to "アップデートをダウンロードできませんでした。\n%s",
        "다시 시도" to "再試行",
        "닫기" to "閉じる",
        "앱 설치 권한 필요" to "アプリのインストール権限が必要です",
        "자동 업데이트를 설치하려면 '알 수 없는 앱 설치' 권한을 한 번만 허용해 주세요.\n허용 후 돌아오면 설치가 바로 시작됩니다." to "自動アップデートをインストールするには、「不明なアプリのインストール」を一度だけ許可してください。\n許可して戻るとすぐにインストールが始まります。",
        "권한 설정 열기" to "権限設定を開く",
        "취소" to "キャンセル",
        "진단 로그 보내기" to "診断ログを送信",
    )

    private val ZH = mapOf(
        "업데이트를 확인 중입니다…" to "正在检查更新…",
        "최신 버전 확인 중…" to "正在检查最新版本…",
        "업데이트 서버에 연결하지 못했습니다." to "无法连接到更新服务器。",
        "최신 버전입니다 (v%s)" to "已是最新版本 (v%s)",
        "새 버전 %s (현재 v%s) 자동 다운로드 중…\n완료되면 바로 설치 화면이 열립니다." to "正在自动下载新版本 %s（当前 v%s）…\n完成后会立即打开安装界面。",
        "Maestro's Beats 자동 업데이트" to "Maestro's Beats 自动更新",
        "나중에" to "稍后",
        "새 버전 %s 다운로드 중… %s%% (%s / %s MB)" to "正在下载新版本 %s… %s%% (%s / %s MB)",
        "다운로드가 중간에 끊겼습니다" to "下载中途中断",
        "Maestro's Beats 업데이트" to "Maestro's Beats 更新",
        "업데이트를 다운로드하지 못했습니다.\n%s" to "无法下载更新。\n%s",
        "다시 시도" to "重试",
        "닫기" to "关闭",
        "앱 설치 권한 필요" to "需要安装应用权限",
        "자동 업데이트를 설치하려면 '알 수 없는 앱 설치' 권한을 한 번만 허용해 주세요.\n허용 후 돌아오면 설치가 바로 시작됩니다." to "要自动安装更新，请允许一次“安装未知应用”权限。\n允许后返回即可立即开始安装。",
        "권한 설정 열기" to "打开权限设置",
        "취소" to "取消",
        "진단 로그 보내기" to "发送诊断日志",
    )
}
