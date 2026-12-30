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
import android.media.AudioAttributes
import android.media.AudioFocusRequest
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
 *  - Pause automatically on headphone/Bluetooth unplug (ACTION_AUDIO_BECOMING_NOISY) and phone calls / audio focus loss.
 *  - Clean up cleanly on swipe-away (onTaskRemoved) or notification dismissal (deleteIntent).
 */
class TtsKeepAliveService : Service() {
  private val mainHandler = Handler(Looper.getMainLooper())
  private var wakeLock: PowerManager.WakeLock? = null
  private var audioManager: AudioManager? = null
  private var focusRequest: AudioFocusRequest? = null
  private var hasAudioFocus: Boolean = false
  private var pausedByTransientFocus: Boolean = false
  private var noisyRegistered: Boolean = false

  private val noisyReceiver = object : BroadcastReceiver() {
    override fun onReceive(context: Context?, intent: Intent?) {
      if (intent?.action == AudioManager.ACTION_AUDIO_BECOMING_NOISY && TtsState.lastPlaying) {
        pausedByTransientFocus = false
        TtsState.dispatch("pause")
      }
    }
  }

  private val focusListener = AudioManager.OnAudioFocusChangeListener { change ->
    when (change) {
      AudioManager.AUDIOFOCUS_LOSS -> {
        hasAudioFocus = false
        pausedByTransientFocus = false
        if (TtsState.lastPlaying) TtsState.dispatch("pause")
      }
      AudioManager.AUDIOFOCUS_LOSS_TRANSIENT,
      AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK -> {
        if (TtsState.lastPlaying) {
          pausedByTransientFocus = true
          TtsState.dispatch("pause")
        }
      }
      AudioManager.AUDIOFOCUS_GAIN -> {
        hasAudioFocus = true
        if (pausedByTransientFocus && TtsState.active) {
          pausedByTransientFocus = false
          TtsState.dispatch("play")
        }
      }
    }
  }

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onCreate() {
    super.onCreate()
    audioManager = getSystemService(Context.AUDIO_SERVICE) as? AudioManager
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

    TtsState.attachService(this)
    syncPowerAndFocus(playing)
    return START_NOT_STICKY
  }

  /** Called directly from ReaderTtsBridge/MainActivity in-process (never calls startForegroundService). */
  fun refreshFromState(title: String, playing: Boolean) {
    mainHandler.post {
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
    mainHandler.post {
      abandonAudioFocus()
      releaseWakeLock()
      stopForegroundCompat()
      stopSelf()
    }
  }

  override fun onTaskRemoved(rootIntent: Intent?) {
    TtsState.dispatch("stop")
    TtsState.active = false
    TtsState.lastPlaying = false
    abandonAudioFocus()
    releaseWakeLock()
    stopForegroundCompat()
    stopSelf()
    super.onTaskRemoved(rootIntent)
  }

  override fun onDestroy() {
    if (noisyRegistered) {
      try {
        unregisterReceiver(noisyReceiver)
      } catch (_: Exception) {
      }
      noisyRegistered = false
    }
    abandonAudioFocus()
    releaseWakeLock()
    TtsState.detachService(this)
    super.onDestroy()
  }

  private fun syncPowerAndFocus(playing: Boolean) {
    if (playing) {
      pausedByTransientFocus = false
      acquireWakeLock()
      requestAudioFocus()
    } else {
      // Never hold CPU wake lock while paused (prevents overnight battery drain).
      releaseWakeLock()
      if (!pausedByTransientFocus) {
        abandonAudioFocus()
      }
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

  private fun requestAudioFocus() {
    if (hasAudioFocus) return
    val am = audioManager ?: return
    val granted = if (Build.VERSION.SDK_INT >= 26) {
      val req = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
        .setAudioAttributes(
          AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_MEDIA)
            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
            .build(),
        )
        .setOnAudioFocusChangeListener(focusListener, mainHandler)
        .build()
      focusRequest = req
      am.requestAudioFocus(req) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED
    } else {
      @Suppress("DEPRECATION")
      am.requestAudioFocus(
        focusListener,
        AudioManager.STREAM_MUSIC,
        AudioManager.AUDIOFOCUS_GAIN,
      ) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED
    }
    hasAudioFocus = granted
  }

  private fun abandonAudioFocus() {
    val am = audioManager ?: return
    try {
      if (Build.VERSION.SDK_INT >= 26) {
        focusRequest?.let { am.abandonAudioFocusRequest(it) }
      } else {
        @Suppress("DEPRECATION")
        am.abandonAudioFocus(focusListener)
      }
    } catch (_: Exception) {
    }
    focusRequest = null
    hasAudioFocus = false
    pausedByTransientFocus = false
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
