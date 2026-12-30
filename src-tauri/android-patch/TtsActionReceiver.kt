package __PACKAGE__

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/**
 * Handles notification media buttons and swipe-dismiss via PendingIntent.getBroadcast().
 * Avoids BackgroundServiceStartNotAllowedException / ForegroundServiceDidNotStartInTimeException
 * on Android 8–14+ when clicking notification controls after backgrounding or process pressure.
 */
class TtsActionReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent?) {
    when (intent?.action) {
      TtsKeepAliveService.ACTION_CMD_PLAY -> TtsState.dispatch("play")
      TtsKeepAliveService.ACTION_CMD_PAUSE -> TtsState.dispatch("pause")
      TtsKeepAliveService.ACTION_CMD_NEXT -> TtsState.dispatch("next")
      TtsKeepAliveService.ACTION_CMD_PREV -> TtsState.dispatch("prev")
      TtsKeepAliveService.ACTION_CMD_STOP -> {
        TtsState.dispatch("stop")
        TtsState.stopService(context)
      }
    }
  }
}
