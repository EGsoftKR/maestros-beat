#!/bin/bash
# Resume-from-Recents matrix against the RELEASE apk on a running emulator.
#   test/resume-matrix.sh [apk]
cd "$(dirname "$0")/.."
export ANDROID_USER_HOME=$PWD/android/.toolchain/android-user
ADB=android/.toolchain/sdk/platform-tools/adb
APK=${1:-dist/LINKBEAT.apk}
PKG=com.linkbeat.app
OUT=${OUT:-/tmp/linkbeat-resume}; mkdir -p "$OUT"

top()   { $ADB shell dumpsys activity activities | grep -m1 topResumedActivity | grep -o 'com[^ }]*' ; }
pid()   { $ADB shell pidof $PKG | tr -d '\r'; }
launch(){ $ADB shell am force-stop $PKG; $ADB shell am start -n $PKG/.MainActivity >/dev/null; sleep 7; }
home()  { $ADB shell input keyevent KEYCODE_HOME; sleep 2; }
recents_tap() { $ADB shell input keyevent KEYCODE_APP_SWITCH; sleep 2.5; $ADB shell input tap 540 1100; sleep 6; }
verdict() { # name
  local t p f
  t=$(top); p=$(pid); f=$($ADB logcat -d | grep -cE "FATAL EXCEPTION|killing application")
  $ADB exec-out screencap -p > "$OUT/$1.png"
  if [[ "$t" == *MainActivity* && -n "$p" && "$f" == "0" ]]; then echo "  PASS  $1  (top=$t pid=$p)"; else echo "  FAIL  $1  (top=$t pid=$p fatal=$f)"; $ADB logcat -d | grep -E "FATAL|AndroidRuntime|killing application|has died" | tail -5; FAILED=1; fi
}

$ADB root >/dev/null 2>&1; sleep 2
echo "device: Android $($ADB shell getprop ro.build.version.release | tr -d '\r') (API $($ADB shell getprop ro.build.version.sdk | tr -d '\r'))"
$ADB install -r "$APK" | tail -1
$ADB shell pm grant $PKG android.permission.POST_NOTIFICATIONS 2>/dev/null
FAILED=0

echo "A. home → recents"
launch; home; $ADB logcat -c; recents_tap; verdict A-home

echo "B. back (activity finished) → recents"
launch; $ADB shell input keyevent KEYCODE_BACK; sleep 2; $ADB logcat -c; recents_tap; verdict B-back

echo "C. process killed in background → recents"
launch; home; $ADB shell am kill $PKG; sleep 2; echo "   pid after kill: '$(pid)'"; $ADB logcat -c; recents_tap; verdict C-process-death

echo "D. renderer killed in background → recents"
launch; home; R=$($ADB shell ps -A -o PID,NAME | grep sandboxed_process | awk '{print $1}' | tail -1); $ADB logcat -c; $ADB shell kill -9 $R; sleep 3; recents_tap; verdict D-renderer-death

echo "E. critical memory trim in background → recents"
launch; home; $ADB shell am send-trim-memory $PKG COMPLETE 2>/dev/null; sleep 2; $ADB logcat -c; recents_tap; verdict E-trim-memory

echo "F. share → background download, then open from recents"
launch; home
$ADB shell am start -a android.intent.action.SEND -t text/plain --es android.intent.extra.TEXT "https://www.youtube.com/watch?v=x8jAY2CoOBg" -n $PKG/.ShareActivity >/dev/null; sleep 25
$ADB logcat -c; recents_tap; verdict F-after-share

echo "G. 30 s in background with the freezer → recents"
launch; home; sleep 30; $ADB logcat -c; recents_tap; verdict G-long-background

[[ $FAILED == 0 ]] && echo "ALL PASS" || echo "SOME FAILED"
echo "screenshots: $OUT"
