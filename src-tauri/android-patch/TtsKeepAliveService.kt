package __PACKAGE__

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.media.AudioManager
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat

/**
 * Foreground "media playback" service. It owns no audio decoder (WebView plays the audio).
 * Responsibilities:
 *  - Keep the process alive and hold a rolling PARTIAL_WAKE_LOCK *only while actively playing*.
 *  - Expose play/pause/prev/next/stop controls via BroadcastReceiver PendingIntents.
 *  - Pause automatically on headphone/Bluetooth unplug (ACTION_AUDIO_BECOMING_NOISY).
 *  - Clean up cleanly on swipe-away (onTaskRemoved) or notification dismissal (deleteIntent).
 *
 * Audio focus is owned exclusively by the WebView <audio> (Chromium AudioFocusDelegate / MediaSession).
 * This Service intentionally never requests or abandons audio focus, avoiding focus fights with Chromium
 * that otherwise pause playback immediately or fight every resume.
 */
class TtsKeepAliveService : Service() {
  private val mainHandler = Handler(Looper.getMainLooper())
  private var wakeLock: PowerManager.WakeLock? = null
  private var noisyRegistered: Boolean = false
  private var stopSelfDispatched: Boolean = false
  @Volatile private var serviceDestroyed: Boolean = false

  private val noisyReceiver = object : BroadcastReceiver() {
    override fun onReceive(context: Context?, intent: Intent?) {
      if (intent?.action == AudioManager.ACTION_AUDIO_BECOMING_NOISY && TtsState.lastPlaying) {
        TtsState.dispatch("pause")
      }
    }
  }

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onCreate() {
    super.onCreate()
    try {
      ContextCompat.registerReceiver(
        this,
        noisyReceiver,
        IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY),
        ContextCompat.RECEIVER_NOT_EXPORTED,
      )
      noisyRegistered = true
    } catch (_: Exception) {
    }
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    TtsState.startPending = false
    ensureChannel()

    val title = TtsState.lastTitle.ifBlank {
      intent?.getStringExtra(EXTRA_TITLE) ?: "Reader 听书"
    }
    val playing = if (TtsState.active) TtsState.lastPlaying else (intent?.getBooleanExtra(EXTRA_PLAYING, false) ?: false)

    // Always enter foreground first to satisfy Android 12–14+'s 5-second FGS contract before deciding to stop.
    val notification = buildNotification(title, playing)
    if (Build.VERSION.SDK_INT >= 29) {
      startForeground(NOTIF_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK)
    } else {
      startForeground(NOTIF_ID, notification)
    }

    if (TtsState.pendingStop || !TtsState.active) {
      TtsState.pendingStop = false
      stopGracefully()
      return START_NOT_STICKY
    }

    stopSelfDispatched = false
    TtsState.attachService(this)
    syncPowerAndFocus(playing)
    return START_NOT_STICKY
  }

  /** Called directly from ReaderTtsBridge/MainActivity in-process (never calls startForegroundService). */
  fun refreshFromState(title: String, playing: Boolean) {
    mainHandler.post {
      if (serviceDestroyed) return@post
      if (!TtsState.active) {
        stopGracefully()
        return@post
      }
      ensureChannel()
      val nm = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
      try {
        nm?.notify(NOTIF_ID, buildNotification(title, playing))
      } catch (_: Exception) {
      }
      syncPowerAndFocus(playing)
    }
  }

  fun stopGracefully() {
    if (serviceDestroyed) return
    TtsState.serviceStopping = true
    mainHandler.post {
      if (serviceDestroyed) return@post
      // Abort only if stopSelf() has not already been sent to AMS for this instance.
      // Once stopSelf() is sent, serviceStopping stays true until onDestroy() or a fresh
      // startForegroundService()/onStartCommand re-attaches, so start() cannot take the
      // refresh-only fast path on a service that AMS is still going to destroy.
      if (TtsState.active && !stopSelfDispatched) {
        TtsState.serviceStopping = false
        return@post
      }
      releaseWakeLock()
      stopForegroundCompat()
      stopSelfDispatched = true
      stopSelf()
    }
  }

  override fun onTaskRemoved(rootIntent: Intent?) {
    TtsState.dispatch("stop")
    TtsState.active = false
    TtsState.lastPlaying = false
    releaseWakeLock()
    stopForegroundCompat()
    stopSelf()
    super.onTaskRemoved(rootIntent)
  }

  override fun onDestroy() {
    serviceDestroyed = true
    if (noisyRegistered) {
      try {
        unregisterReceiver(noisyReceiver)
      } catch (_: Exception) {
      }
      noisyRegistered = false
    }
    releaseWakeLock()
    TtsState.detachService(this)
    super.onDestroy()
    if (TtsState.active) {
      // AMS may destroy this instance after a newer session became active (e.g. a stale stopSelf()
      // whose onStartCommand ran before onDestroy). Relaunch FGS so playback is never left without
      // a foreground service / WakeLock.
      val intent = Intent(this, TtsKeepAliveService::class.java).apply {
        action = ACTION_START
        putExtra(EXTRA_TITLE, TtsState.lastTitle)
        putExtra(EXTRA_PLAYING, TtsState.lastPlaying)
      }
      TtsState.startPending = true
      try {
        ContextCompat.startForegroundService(this, intent)
      } catch (_: Exception) {
        TtsState.startPending = false
      }
    }
  }

  private fun syncPowerAndFocus(playing: Boolean) {
    if (playing) {
      acquireWakeLock()
    } else {
      // Never hold CPU wake lock while paused (prevents overnight battery drain).
      releaseWakeLock()
    }
  }

  private fun acquireWakeLock() {
    val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return
    val wl = wakeLock ?: pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "reader:tts").apply {
      setReferenceCounted(false)
      wakeLock = this
    }
    try {
      // Refresh rolling 60-minute window on every playing update/chapter change.
      wl.acquire(60 * 60 * 1000L)
    } catch (_: Exception) {
    }
  }

  private fun releaseWakeLock() {
    try {
      if (wakeLock?.isHeld == true) wakeLock?.release()
    } catch (_: Exception) {
    }
    wakeLock = null
  }

  private fun stopForegroundCompat() {
    try {
      if (Build.VERSION.SDK_INT >= 24) stopForeground(STOP_FOREGROUND_REMOVE)
      else @Suppress("DEPRECATION") stopForeground(true)
    } catch (_: Exception) {
    }
  }

  private fun ensureChannel() {
    if (Build.VERSION.SDK_INT < 26) return
    val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    if (nm.getNotificationChannel(CHANNEL_ID) == null) {
      val ch = NotificationChannel(CHANNEL_ID, "听书", NotificationManager.IMPORTANCE_LOW)
      ch.description = "后台朗读小说时显示的播放控制"
      ch.setShowBadge(false)
      nm.createNotificationChannel(ch)
    }
  }

  private fun broadcastPending(action: String, code: Int): PendingIntent {
    val i = Intent(this, TtsActionReceiver::class.java).setAction(action)
    return PendingIntent.getBroadcast(
      this,
      code,
      i,
      PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )
  }

  private fun buildNotification(title: String, playing: Boolean): Notification {
    val launch = packageManager.getLaunchIntentForPackage(packageName)
    val content = if (launch != null) {
      PendingIntent.getActivity(
        this,
        0,
        launch,
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
      )
    } else null

    val toggleIcon = if (playing) android.R.drawable.ic_media_pause else android.R.drawable.ic_media_play
    val toggleLabel = if (playing) "暂停" else "播放"
    val toggleAction = if (playing) ACTION_CMD_PAUSE else ACTION_CMD_PLAY

    return NotificationCompat.Builder(this, CHANNEL_ID)
      .setSmallIcon(R.drawable.ic_stat_tts)
      .setContentTitle(title)
      .setContentText(if (playing) "正在朗读" else "已暂停")
      .setContentIntent(content)
      .setDeleteIntent(broadcastPending(ACTION_CMD_STOP, 5))
      .setOngoing(playing)
      .setOnlyAlertOnce(true)
      .setSilent(true)
      .setCategory(NotificationCompat.CATEGORY_TRANSPORT)
      .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
      .addAction(android.R.drawable.ic_media_previous, "上一章", broadcastPending(ACTION_CMD_PREV, 1))
      .addAction(toggleIcon, toggleLabel, broadcastPending(toggleAction, 2))
      .addAction(android.R.drawable.ic_media_next, "下一章", broadcastPending(ACTION_CMD_NEXT, 3))
      .addAction(android.R.drawable.ic_menu_close_clear_cancel, "停止", broadcastPending(ACTION_CMD_STOP, 4))
      .build()
  }

  companion object {
    const val CHANNEL_ID = "reader_tts"
    const val NOTIF_ID = 7001
    const val ACTION_START = "reader.tts.START"
    const val ACTION_CMD_PLAY = "reader.tts.PLAY"
    const val ACTION_CMD_PAUSE = "reader.tts.PAUSE"
    const val ACTION_CMD_NEXT = "reader.tts.NEXT"
    const val ACTION_CMD_PREV = "reader.tts.PREV"
    const val ACTION_CMD_STOP = "reader.tts.STOP"
    const val EXTRA_TITLE = "title"
    const val EXTRA_PLAYING = "playing"
  }
}
