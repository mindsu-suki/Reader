package __PACKAGE__

import android.Manifest
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import org.json.JSONObject
import java.lang.ref.WeakReference

/** Shared state between the JS bridge, the foreground service, broadcast receiver, and MainActivity. */
object TtsState {
  @Volatile var active: Boolean = false
  @Volatile var isServiceRunning: Boolean = false
  @Volatile var startPending: Boolean = false
  @Volatile var pendingStop: Boolean = false
  @Volatile var lastTitle: String = "Reader 听书"
  @Volatile var lastPlaying: Boolean = false

  @Volatile private var webViewRef: WeakReference<WebView>? = null
  @Volatile private var serviceRef: WeakReference<TtsKeepAliveService>? = null

  fun attach(webView: WebView) {
    webViewRef = WeakReference(webView)
  }

  fun attachService(service: TtsKeepAliveService) {
    serviceRef = WeakReference(service)
    isServiceRunning = true
  }

  fun detachService(service: TtsKeepAliveService) {
    if (serviceRef?.get() === service) {
      serviceRef = null
    }
    isServiceRunning = false
  }

  /** Forward a notification / audio-focus / noisy-receiver command safely to the JS TTS controller. */
  fun dispatch(cmd: String) {
    val wv = webViewRef?.get() ?: return
    val quoted = JSONObject.quote(cmd)
    wv.post {
      try {
        wv.evaluateJavascript(
          "(function(){try{if(window.__READER_TTS_COMMAND__){window.__READER_TTS_COMMAND__($quoted);}}catch(e){}})()",
          null,
        )
      } catch (_: Throwable) {
        // WebView may already be destroyed
      }
    }
  }

  /** Update the running foreground notification + WakeLock directly without calling startForegroundService(). */
  fun refreshNotification() {
    serviceRef?.get()?.refreshFromState(lastTitle, lastPlaying)
  }

  /** Stop the foreground service safely without triggering ForegroundServiceDidNotStartInTimeException. */
  fun stopService(context: Context) {
    active = false
    lastPlaying = false
    val svc = serviceRef?.get()
    if (svc != null) {
      pendingStop = false
      svc.stopGracefully()
      return
    }
    if (startPending) {
      // Service start is already queued with AMS; let onStartCommand call startForeground() first, then stopSelf().
      pendingStop = true
      return
    }
    try {
      context.applicationContext.stopService(Intent(context.applicationContext, TtsKeepAliveService::class.java))
    } catch (_: Exception) {
    }
  }

  /** Called when MainActivity is finishing (e.g. double-back exit). */
  fun stopAndDetach(context: Context) {
    stopService(context)
    webViewRef = null
  }
}

/** Exposed to JS as `window.ReaderTts`. Kept from R8 stripping via proguard-rules.pro. */
class ReaderTtsBridge(private val activity: Activity, webView: WebView) {
  init {
    TtsState.attach(webView)
  }

  @JavascriptInterface
  fun start(title: String) {
    TtsState.active = true
    TtsState.pendingStop = false
    TtsState.lastTitle = title.ifBlank { "Reader 听书" }
    TtsState.lastPlaying = true

    activity.runOnUiThread {
      // If the service is already alive (e.g. chapter advance in background), just refresh it directly —
      // calling startForegroundService() from background throws ForegroundServiceStartNotAllowedException on API 31+.
      if (TtsState.isServiceRunning) {
        TtsState.refreshNotification()
        return@runOnUiThread
      }
      if (TtsState.startPending) {
        return@runOnUiThread
      }
      if (!activity.isFinishing && !activity.isDestroyed) {
        requestNotificationPermissionIfNeeded()
      }
      val intent = Intent(activity, TtsKeepAliveService::class.java).apply {
        action = TtsKeepAliveService.ACTION_START
        putExtra(TtsKeepAliveService.EXTRA_TITLE, TtsState.lastTitle)
        putExtra(TtsKeepAliveService.EXTRA_PLAYING, true)
      }
      TtsState.startPending = true
      try {
        ContextCompat.startForegroundService(activity, intent)
      } catch (_: Exception) {
        TtsState.startPending = false
      }
    }
  }

  @JavascriptInterface
  fun update(title: String, playing: Boolean) {
    if (!TtsState.active) return
    TtsState.lastTitle = title.ifBlank { "Reader 听书" }
    TtsState.lastPlaying = playing
    activity.runOnUiThread { TtsState.refreshNotification() }
  }

  @JavascriptInterface
  fun stop() {
    activity.runOnUiThread { TtsState.stopService(activity) }
  }

  private fun requestNotificationPermissionIfNeeded() {
    if (Build.VERSION.SDK_INT < 33) return
    val granted = ContextCompat.checkSelfPermission(
      activity,
      Manifest.permission.POST_NOTIFICATIONS,
    ) == PackageManager.PERMISSION_GRANTED
    if (!granted) {
      ActivityCompat.requestPermissions(
        activity,
        arrayOf(Manifest.permission.POST_NOTIFICATIONS),
        REQ_POST_NOTIFICATIONS,
      )
    }
  }

  companion object {
    const val REQ_POST_NOTIFICATIONS = 7001
  }
}
