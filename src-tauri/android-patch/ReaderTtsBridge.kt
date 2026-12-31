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
  @Volatile var serviceStopping: Boolean = false
  @Volatile var startPending: Boolean = false
  @Volatile var pendingStop: Boolean = false
  @Volatile var lastTitle: String = "Reader 听书"
  @Volatile var lastPlaying: Boolean = false
  @Volatile var stateEpoch: Long = 0
    private set

  private val stateEpochCounter = java.util.concurrent.atomic.AtomicLong(0)
  private val cmdSeqCounter = java.util.concurrent.atomic.AtomicLong(0)
  @Volatile private var webViewRef: WeakReference<WebView>? = null
  @Volatile private var serviceRef: WeakReference<TtsKeepAliveService>? = null

  /** Advance the lifecycle generation so queued UI work from an older start/stop becomes a no-op. */
  fun advanceStateEpoch(): Long {
    val next = stateEpochCounter.incrementAndGet()
    stateEpoch = next
    return next
  }

  fun attach(webView: WebView) {
    webViewRef = WeakReference(webView)
  }

  fun attachService(service: TtsKeepAliveService) {
    serviceRef = WeakReference(service)
    isServiceRunning = true
    serviceStopping = false
  }

  fun detachService(service: TtsKeepAliveService) {
    val current = serviceRef?.get()
    if (current === service) {
      serviceRef = null
      isServiceRunning = false
      serviceStopping = false
    } else if (current == null) {
      serviceStopping = false
    }
  }

  /** Forward a notification button / noisy-receiver command safely to the JS TTS controller. */
  fun dispatch(cmd: String) {
    val wv = webViewRef?.get() ?: return
    val quoted = JSONObject.quote(cmd)
    val seq = cmdSeqCounter.incrementAndGet()
    wv.post {
      try {
        wv.evaluateJavascript(
          "(function(){try{if(window.__READER_TTS_COMMAND__){window.__READER_TTS_COMMAND__($quoted,$seq);}}catch(e){}})()",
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
      serviceStopping = true
      svc.stopGracefully()
      return
    }
    if (startPending) {
      // Service start is already queued with AMS; let onStartCommand call startForeground() first, then stopSelf().
      pendingStop = true
      return
    }
    serviceStopping = false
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
    val myEpoch = TtsState.advanceStateEpoch()

    activity.runOnUiThread {
      if (TtsState.stateEpoch != myEpoch || !TtsState.active) return@runOnUiThread
      // If the service is already alive and not stopping (e.g. chapter advance in background), just refresh it —
      // calling startForegroundService() from background throws ForegroundServiceStartNotAllowedException on API 31+.
      // When a stop has been issued but onDestroy() has not returned yet, fall through to startForegroundService()
      // so AMS cancels the pending stop (or recreates the service) instead of refreshing a dying instance.
      if (TtsState.isServiceRunning && !TtsState.serviceStopping) {
        TtsState.refreshNotification()
        return@runOnUiThread
      }
      if (TtsState.startPending && !TtsState.serviceStopping) {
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
    TtsState.active = false
    TtsState.lastPlaying = false
    val myEpoch = TtsState.advanceStateEpoch()
    activity.runOnUiThread {
      if (TtsState.stateEpoch == myEpoch) {
        TtsState.stopService(activity)
      }
    }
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
