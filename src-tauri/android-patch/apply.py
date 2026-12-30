#!/usr/bin/env python3
"""Add the background-listening (TTS) foreground service to the generated Tauri Android project.

Run AFTER `tauri android init` and AFTER the existing MainActivity patch step:
    python3 src-tauri/android-patch/apply.py
Idempotent: safe to run more than once.
"""
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
APP_DIR = ROOT.parent / "gen" / "android" / "app"
GEN = APP_DIR / "src" / "main"

PERMISSIONS = [
    "android.permission.FOREGROUND_SERVICE",
    "android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK",
    "android.permission.POST_NOTIFICATIONS",
    "android.permission.WAKE_LOCK",
]

# Flat monochrome white vector icon safe on all Android API 21–37 devices (never crashes on adaptive-icon checks).
STAT_ICON_XML = """<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="24dp"
    android:height="24dp"
    android:viewportWidth="24"
    android:viewportHeight="24">
    <path
        android:fillColor="#FFFFFFFF"
        android:pathData="M12,3a9,9 0 0,0 -9,9v7c0,1.1 0.9,2 2,2h4v-8H5v-1a7,7 0 0,1 14,0v1h-4v8h4c1.1,0 2,-0.9 2,-2v-7a9,9 0 0,0 -9,-9z" />
</vector>
"""


def find_main_activity() -> Path:
    matches = list((GEN / "java").rglob("MainActivity.kt"))
    if not matches:
        sys.exit(f"MainActivity.kt not found under {GEN / 'java'}")
    return matches[0]


def main() -> None:
    main_kt = find_main_activity()
    text = main_kt.read_text(encoding="utf-8")
    m = re.search(r"^package\s+([^\s]+)", text, re.MULTILINE)
    if not m:
        sys.exit(f"Missing package declaration in {main_kt}")
    pkg = m.group(1)

    # 1) copy Kotlin sources into the app package
    for name in ("ReaderTtsBridge.kt", "TtsKeepAliveService.kt", "TtsActionReceiver.kt"):
        src = (ROOT / name).read_text(encoding="utf-8").replace("__PACKAGE__", pkg)
        (main_kt.parent / name).write_text(src, encoding="utf-8")
        print(f"Wrote {main_kt.parent / name}")

    # 2) write monochrome notification small icon drawable
    drawable_dir = GEN / "res" / "drawable"
    drawable_dir.mkdir(parents=True, exist_ok=True)
    icon_file = drawable_dir / "ic_stat_tts.xml"
    icon_file.write_text(STAT_ICON_XML, encoding="utf-8")
    print(f"Wrote {icon_file}")

    # 3) manifest: permissions + foreground service + broadcast receiver
    manifest = GEN / "AndroidManifest.xml"
    mtxt = manifest.read_text(encoding="utf-8")
    for perm in PERMISSIONS:
        if f'"{perm}"' not in mtxt:
            mtxt = mtxt.replace(
                "<application",
                f'<uses-permission android:name="{perm}" />\n    <application',
                1,
            )
    if "TtsKeepAliveService" not in mtxt:
        service = (
            f'<service android:name="{pkg}.TtsKeepAliveService" '
            'android:exported="false" android:foregroundServiceType="mediaPlayback" />\n    '
        )
        assert "</application>" in mtxt, "Missing </application> in manifest"
        mtxt = mtxt.replace("</application>", service + "</application>", 1)
    if "TtsActionReceiver" not in mtxt:
        receiver = f'<receiver android:name="{pkg}.TtsActionReceiver" android:exported="false" />\n    '
        assert "</application>" in mtxt, "Missing </application> in manifest"
        mtxt = mtxt.replace("</application>", receiver + "</application>", 1)
    manifest.write_text(mtxt, encoding="utf-8")
    print("Patched AndroidManifest.xml for TTS service & receiver")

    # 4) R8 / ProGuard keep rules so @JavascriptInterface bridges survive release minification
    proguard = APP_DIR / "proguard-rules.pro"
    marker = "# Reader Android JS bridges"
    rules = f"""
{marker}
-keepattributes *Annotation*
-keepclassmembers class * {{
    @android.webkit.JavascriptInterface <methods>;
}}
-keep class {pkg}.ReaderTtsBridge {{ *; }}
-keep class {pkg}.MainActivity$ReaderAndroidBridge {{ *; }}
"""
    existing_pg = proguard.read_text(encoding="utf-8") if proguard.exists() else ""
    if marker not in existing_pg:
        proguard.write_text(existing_pg + rules, encoding="utf-8")
        print(f"Patched {proguard} with JS bridge R8 keep rules")
    else:
        print(f"{proguard} already contains JS bridge keep rules")

    # 5) MainActivity: register JS bridge, keep WebView alive while active (unless finishing),
    #    clean up on finish, and re-post notification when POST_NOTIFICATIONS is granted.
    if "ReaderTtsBridge" not in text:
        needle = 'webView.addJavascriptInterface(ReaderAndroidBridge(), "ReaderAndroid")'
        assert needle in text, "ReaderAndroid bridge registration not found; run the MainActivity patch first"
        text = text.replace(
            needle,
            needle + '\n      webView.addJavascriptInterface(ReaderTtsBridge(this, webView), "ReaderTts")',
            1,
        )
        keepalive = """
  // While background listening is active keep the WebView (and its <audio>/timers) running.
  override fun onPause() {
    super.onPause()
    if (TtsState.active && !isFinishing) {
      appWebView?.onResume()
      appWebView?.resumeTimers()
    }
  }

  override fun onStop() {
    super.onStop()
    if (TtsState.active && !isFinishing) {
      appWebView?.onResume()
      appWebView?.resumeTimers()
    }
  }

  override fun onDestroy() {
    if (isFinishing) {
      TtsState.stopAndDetach(this)
    }
    super.onDestroy()
  }

  override fun onRequestPermissionsResult(
    requestCode: Int,
    permissions: Array<out String>,
    grantResults: IntArray,
  ) {
    super.onRequestPermissionsResult(requestCode, permissions, grantResults)
    if (requestCode == ReaderTtsBridge.REQ_POST_NOTIFICATIONS && TtsState.active) {
      TtsState.refreshNotification()
    }
  }

"""
        marker_fn = "  override fun onWindowFocusChanged"
        assert marker_fn in text, "onWindowFocusChanged marker not found"
        text = text.replace(marker_fn, keepalive.lstrip("\n") + marker_fn, 1)
        main_kt.write_text(text, encoding="utf-8")
        print("Patched MainActivity.kt for TTS bridge & lifecycle")
    else:
        print("MainActivity.kt already patched")


if __name__ == "__main__":
    main()
