package expo.modules.incomingalert

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import androidx.core.app.NotificationManagerCompat
import java.net.HttpURLConnection
import java.net.URL

/** Reject from the popup without opening the app: dismiss it and tell the server. */
class IncomingAlertRejectReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val id = intent.getStringExtra(IncomingAlertModule.EXTRA_ID) ?: ""
    if (id.isNotEmpty()) NotificationManagerCompat.from(context).cancel(id, IncomingAlertModule.NOTIFICATION_ID)

    val url = intent.getStringExtra(IncomingAlertModule.EXTRA_REJECT_URL).orEmpty()
    if (!url.startsWith("https://") && !url.startsWith("http://")) return
    val method = intent.getStringExtra(IncomingAlertModule.EXTRA_REJECT_METHOD).orEmpty().ifEmpty { "POST" }
    val auth = intent.getStringExtra(IncomingAlertModule.EXTRA_AUTH).orEmpty()

    val result = goAsync()
    Thread {
      try {
        val conn = URL(url).openConnection() as HttpURLConnection
        conn.requestMethod = method
        conn.connectTimeout = 8000
        conn.readTimeout = 8000
        conn.doOutput = true
        conn.setRequestProperty("Content-Type", "application/json")
        if (auth.isNotEmpty()) conn.setRequestProperty("Authorization", auth)
        conn.outputStream.use { it.write("{}".toByteArray()) }
        conn.responseCode
        conn.disconnect()
      } catch (_: Exception) {
        // Best effort: an unanswered request times out on the server and moves on.
      } finally {
        result.finish()
      }
    }.start()
  }
}
