package expo.modules.incomingalert

import android.app.Activity
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import org.json.JSONObject

/**
 * Incoming request popup for the driver / delivery apps while they are closed.
 *
 * show() posts an incoming-call style notification on an existing ringing channel:
 *  - phone locked: the full-screen intent opens the app over the lock screen;
 *  - phone unlocked: a heads-up card with Accept / Reject that stays until handled;
 *  - the channel's sound loops (FLAG_INSISTENT) until it is answered or times out.
 * Accept opens the app with the action attached (JS reads it with getLaunchAction / onAction).
 * Reject never opens the app: IncomingAlertRejectReceiver posts the reject request itself.
 */
class IncomingAlertModule : Module() {
  private val context: Context
    get() = appContext.reactContext ?: throw IllegalStateException("No React context")

  override fun definition() = ModuleDefinition {
    Name("IncomingAlert")
    Events("onAction")

    Function("show") { options: Map<String, Any?> ->
      show(context, options)
    }

    Function("cancel") { id: String ->
      NotificationManagerCompat.from(context).cancel(id, NOTIFICATION_ID)
    }

    Function("cancelAll") {
      cancelAll(context)
    }

    Function("getLaunchAction") {
      val pending = pendingAction
      pendingAction = null
      if (pending != null) return@Function pending
      val activity = appContext.currentActivity ?: return@Function null
      val action = readAction(activity.intent)
      if (action != null) clearIntent(activity.intent)
      action
    }

    // After Accept / Reject is handled: stop showing the app over the lock screen.
    Function("releaseLockScreen") {
      appContext.currentActivity?.let { setLockScreen(it, false) }
    }

    Function("canUseFullScreenIntent") {
      if (Build.VERSION.SDK_INT < 34) return@Function true
      (context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager).canUseFullScreenIntent()
    }

    Function("openFullScreenIntentSettings") {
      val intent = if (Build.VERSION.SDK_INT >= 34) {
        Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT, Uri.parse("package:${context.packageName}"))
      } else {
        Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
      }
      startSettings(intent)
    }

    Function("isIgnoringBatteryOptimizations") {
      val pm = context.getSystemService(Context.POWER_SERVICE) as PowerManager
      pm.isIgnoringBatteryOptimizations(context.packageName)
    }

    Function("openBatteryOptimizationSettings") {
      startSettings(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))
    }

    OnNewIntent { intent ->
      val action = readAction(intent) ?: return@OnNewIntent
      clearIntent(intent)
      appContext.currentActivity?.let { prepareActivity(it, action) }
      sendEvent("onAction", action)
    }

    OnActivityEntersForeground {
      val activity = appContext.currentActivity ?: return@OnActivityEntersForeground
      val action = readAction(activity.intent)
      if (action != null) {
        prepareActivity(activity, action)
      } else if (!lockScreenHeld) {
        // A normal launch: never show the app over the lock screen.
        setLockScreen(activity, false)
      }
    }
  }

  private fun prepareActivity(activity: Activity, action: Map<String, Any?>) {
    val id = action["id"] as? String
    if (!id.isNullOrEmpty()) NotificationManagerCompat.from(activity).cancel(id, NOTIFICATION_ID)
    // Opened from the full-screen intent on a locked phone: show over the lock screen until released.
    setLockScreen(activity, true)
  }

  private fun setLockScreen(activity: Activity, on: Boolean) {
    lockScreenHeld = on
    activity.runOnUiThread {
      if (Build.VERSION.SDK_INT >= 27) {
        activity.setShowWhenLocked(on)
        activity.setTurnScreenOn(on)
      }
    }
  }

  private fun startSettings(intent: Intent) {
    intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    try {
      context.startActivity(intent)
    } catch (_: Exception) {
      context.startActivity(
        Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:${context.packageName}"))
          .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      )
    }
  }

  companion object {
    const val NOTIFICATION_ID = 4711
    const val EXTRA_ACTION = "incomingAlertAction"
    const val EXTRA_ID = "incomingAlertId"
    const val EXTRA_DATA = "incomingAlertData"
    const val EXTRA_REJECT_URL = "incomingAlertRejectUrl"
    const val EXTRA_REJECT_METHOD = "incomingAlertRejectMethod"
    const val EXTRA_AUTH = "incomingAlertAuth"

    @Volatile var pendingAction: Map<String, Any?>? = null
    @Volatile var lockScreenHeld = false

    /** Only this module's popups, never the app's other notifications. */
    fun cancelAll(context: Context) {
      val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      manager.activeNotifications
        .filter { it.id == NOTIFICATION_ID }
        .forEach { manager.cancel(it.tag, NOTIFICATION_ID) }
    }

    private fun smallIcon(context: Context): Int {
      // expo-notifications' monochrome icon when the app has one, else the launcher icon.
      val res = context.resources.getIdentifier("notification_icon", "drawable", context.packageName)
      return if (res != 0) res else context.applicationInfo.icon
    }

    private fun readAction(intent: Intent?): Map<String, Any?>? {
      val action = intent?.getStringExtra(EXTRA_ACTION) ?: return null
      val data = mutableMapOf<String, Any?>()
      intent.getStringExtra(EXTRA_DATA)?.let { raw ->
        try {
          val json = JSONObject(raw)
          json.keys().forEach { key -> data[key] = json.optString(key) }
        } catch (_: Exception) {}
      }
      return mapOf("action" to action, "id" to (intent.getStringExtra(EXTRA_ID) ?: ""), "data" to data)
    }

    private fun clearIntent(intent: Intent) {
      intent.removeExtra(EXTRA_ACTION)
      intent.removeExtra(EXTRA_ID)
      intent.removeExtra(EXTRA_DATA)
    }

    private fun str(options: Map<String, Any?>, key: String, fallback: String = "") =
      (options[key] as? String)?.takeIf { it.isNotEmpty() } ?: fallback

    fun show(context: Context, options: Map<String, Any?>) {
      val id = str(options, "id", System.currentTimeMillis().toString())
      val channelId = str(options, "channelId", "default")
      val title = str(options, "title", "New request")
      val text = str(options, "text")
      val details = str(options, "details", text)
      val timeoutMs = ((options["timeoutMs"] as? Number)?.toLong() ?: 30000L).coerceIn(5000L, 180000L)
      @Suppress("UNCHECKED_CAST")
      val data = (options["data"] as? Map<String, Any?>) ?: emptyMap()
      val dataJson = JSONObject(data.mapValues { it.value?.toString() ?: "" }).toString()
      val requestCode = id.hashCode()

      fun launchIntent(action: String): PendingIntent? {
        val launch = context.packageManager.getLaunchIntentForPackage(context.packageName) ?: return null
        launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
        launch.putExtra(EXTRA_ACTION, action)
        launch.putExtra(EXTRA_ID, id)
        launch.putExtra(EXTRA_DATA, dataJson)
        return PendingIntent.getActivity(
          context,
          requestCode + action.hashCode(),
          launch,
          PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
      }

      val reject = Intent(context, IncomingAlertRejectReceiver::class.java)
        .putExtra(EXTRA_ID, id)
        .putExtra(EXTRA_REJECT_URL, str(options, "rejectUrl"))
        .putExtra(EXTRA_REJECT_METHOD, str(options, "rejectMethod", "POST"))
        .putExtra(EXTRA_AUTH, str(options, "authorization"))
      val rejectIntent = PendingIntent.getBroadcast(
        context,
        requestCode,
        reject,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
      )

      val openIntent = launchIntent("open")
      val builder = NotificationCompat.Builder(context, channelId)
        .setSmallIcon(smallIcon(context))
        .setContentTitle(title)
        .setContentText(text)
        .setStyle(NotificationCompat.BigTextStyle().bigText(details))
        .setCategory(NotificationCompat.CATEGORY_CALL)
        .setPriority(NotificationCompat.PRIORITY_MAX)
        .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
        .setOngoing(true)
        .setAutoCancel(false)
        .setOnlyAlertOnce(false)
        .setTimeoutAfter(timeoutMs)
        .setContentIntent(openIntent)
        .addAction(0, str(options, "rejectLabel", "Reject"), rejectIntent)
        .addAction(0, str(options, "acceptLabel", "Accept"), launchIntent("accept"))

      if (openIntent != null) builder.setFullScreenIntent(openIntent, true)

      val notification = builder.build()
      // Ring until answered or timed out, like an incoming call.
      notification.flags = notification.flags or android.app.Notification.FLAG_INSISTENT

      try {
        NotificationManagerCompat.from(context).notify(id, NOTIFICATION_ID, notification)
      } catch (_: SecurityException) {
        // Notifications are not allowed: nothing to show.
      }
    }
  }
}
