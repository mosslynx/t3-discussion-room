package expo.modules.t3agentnotifications

import android.app.NotificationChannel
import android.app.Notification
import android.app.AlarmManager
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import android.content.pm.ServiceInfo
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.ProcessLifecycleOwner
import com.google.firebase.messaging.RemoteMessage
import expo.modules.notifications.service.ExpoFirebaseMessagingService
import java.security.MessageDigest

class AgentMessagingService : ExpoFirebaseMessagingService() {
  override fun onMessageReceived(remoteMessage: RemoteMessage) {
    if (remoteMessage.data["t3_kind"] == "agent_activity") {
      AgentNotifications.receive(this, remoteMessage.data)
    } else {
      super.onMessageReceived(remoteMessage)
    }
  }
}

class AgentActivityDismissReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    if (intent.getBooleanExtra(AgentNotifications.EXTRA_LOCAL, false)) {
      AgentNotifications.dismissLocal(context)
    } else {
      AgentNotifications.dismiss(context)
    }
  }
}

class AgentActivityExpiryReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    if (intent.getBooleanExtra(AgentNotifications.EXTRA_LOCAL, false)) {
      AgentNotifications.expireLocal(context)
    } else {
      AgentNotifications.expire(context)
    }
  }
}

/**
 * Keeps the local WebSocket process alive while an active local agent card is promoted.
 * All NotificationManager and Service mutations for LOCAL_ACTIVITY_ID are serialized onto
 * the main thread so startup, updates, detachment, and cancellation cannot race each other.
 */
class AgentActivityKeepAliveService : Service() {
  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val intentGen = intent?.getLongExtra(EXTRA_START_GEN, 0L) ?: 0L
    val fgNotification: Notification?
    synchronized(LOCK) {
      fgNotification = targetNotification ?: lastNotification
    }
    if (fgNotification == null) {
      synchronized(LOCK) {
        if (intentGen == 0L || intentGen >= pendingStartGeneration) pendingStartGeneration = 0L
      }
      stopSelf(startId)
      return START_NOT_STICKY
    }

    val enteredForeground = try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
        startForeground(
          AgentNotifications.LOCAL_ACTIVITY_ID,
          fgNotification,
          ServiceInfo.FOREGROUND_SERVICE_TYPE_REMOTE_MESSAGING
        )
      } else {
        startForeground(AgentNotifications.LOCAL_ACTIVITY_ID, fgNotification)
      }
      true
    } catch (error: Exception) {
      Log.w(TAG, "Failed to promote local agent keep-alive service to foreground", error)
      false
    }

    val active: Boolean
    val removeOnStop: Boolean
    val latestNotification: Notification?
    synchronized(LOCK) {
      if (intentGen == 0L || intentGen >= pendingStartGeneration) pendingStartGeneration = 0L
      active = desiredActive
      removeOnStop = desiredRemoveOnStop
      latestNotification = targetNotification
      if (enteredForeground && active) {
        instance = this
      } else {
        if (instance === this) instance = null
        if (!active && removeOnStop && pendingStartGeneration == 0L) {
          lastNotification = null
        }
      }
    }

    val manager = getSystemService(NotificationManager::class.java)
    if (!enteredForeground) {
      if (active && latestNotification != null) {
        manager.notify(AgentNotifications.LOCAL_ACTIVITY_ID, latestNotification)
      } else if (!active && !removeOnStop && latestNotification != null) {
        manager.notify(AgentNotifications.LOCAL_ACTIVITY_ID, latestNotification)
      } else if (!active && removeOnStop) {
        manager.cancel(AgentNotifications.LOCAL_ACTIVITY_ID)
      }
      stopSelf(startId)
      return START_NOT_STICKY
    }

    if (!active) {
      try {
        val mode = if (removeOnStop) STOP_FOREGROUND_REMOVE else STOP_FOREGROUND_DETACH
        stopForeground(mode)
      } catch (_: Exception) {
        // Ignore if foreground state was already torn down.
      }
      stopSelf(startId)
      if (removeOnStop) {
        manager.cancel(AgentNotifications.LOCAL_ACTIVITY_ID)
      } else if (latestNotification != null) {
        manager.notify(AgentNotifications.LOCAL_ACTIVITY_ID, latestNotification)
      }
    } else if (latestNotification != null && latestNotification !== fgNotification) {
      manager.notify(AgentNotifications.LOCAL_ACTIVITY_ID, latestNotification)
    }
    return START_NOT_STICKY
  }

  override fun onTimeout(startId: Int, fgsType: Int) {
    synchronized(LOCK) {
      if (instance === this) instance = null
    }
    try {
      stopForeground(STOP_FOREGROUND_DETACH)
    } catch (_: Exception) {
      // Ignore if foreground promotion was already released.
    }
    stopSelf(startId)
  }

  override fun onDestroy() {
    synchronized(LOCK) {
      if (instance === this) instance = null
    }
    super.onDestroy()
  }

  companion object {
    private const val TAG = "T3AgentKeepAlive"
    internal const val EXTRA_START_GEN = "t3_start_gen"
    private val LOCK = Any()
    private val mainHandler = Handler(Looper.getMainLooper())
    private var generation: Long = 0L
    private var pendingStartGeneration: Long = 0L
    private var targetNotification: Notification? = null
    private var lastNotification: Notification? = null
    private var desiredActive: Boolean = false
    private var desiredForeground: Boolean = false
    private var desiredRemoveOnStop: Boolean = false
    private var instance: AgentActivityKeepAliveService? = null

    fun startOrUpdate(context: Context, notification: Notification, foreground: Boolean) {
      synchronized(LOCK) {
        generation += 1L
        targetNotification = notification
        lastNotification = notification
        desiredActive = true
        desiredForeground = foreground
        desiredRemoveOnStop = false
      }
      scheduleReconcile(context.applicationContext)
    }

    fun showDetached(context: Context, notification: Notification) {
      synchronized(LOCK) {
        generation += 1L
        targetNotification = notification
        lastNotification = notification
        desiredActive = false
        desiredForeground = false
        desiredRemoveOnStop = false
      }
      scheduleReconcile(context.applicationContext)
    }

    fun cancel(context: Context) {
      synchronized(LOCK) {
        generation += 1L
        targetNotification = null
        if (pendingStartGeneration == 0L) lastNotification = null
        desiredActive = false
        desiredForeground = false
        desiredRemoveOnStop = true
      }
      scheduleReconcile(context.applicationContext)
    }

    internal fun resetForTest() {
      synchronized(LOCK) {
        generation = 0L
        pendingStartGeneration = 0L
        targetNotification = null
        lastNotification = null
        desiredActive = false
        desiredForeground = false
        desiredRemoveOnStop = false
        instance = null
      }
    }

    private fun scheduleReconcile(appContext: Context) {
      if (Looper.myLooper() == Looper.getMainLooper()) {
        reconcileOnMain(appContext)
      } else {
        mainHandler.post { reconcileOnMain(appContext) }
      }
    }

    private fun reconcileOnMain(appContext: Context) {
      val manager = appContext.getSystemService(NotificationManager::class.java)
      val active: Boolean
      val foreground: Boolean
      val removeOnStop: Boolean
      val notif: Notification?
      val runningService: AgentActivityKeepAliveService?
      val startGenToLaunch: Long
      synchronized(LOCK) {
        active = desiredActive
        foreground = desiredForeground
        removeOnStop = desiredRemoveOnStop
        notif = targetNotification
        runningService = instance
        if (active && notif != null && runningService == null &&
          pendingStartGeneration == 0L && foreground
        ) {
          pendingStartGeneration = generation
          startGenToLaunch = generation
        } else {
          startGenToLaunch = 0L
        }
        if (!active && runningService != null) {
          instance = null
        }
        if (!active && removeOnStop && pendingStartGeneration == 0L) {
          lastNotification = null
        }
      }

      if (active && notif != null) {
        // Post immediately so the notification is visible without waiting for service bind,
        // and promote the same notification id via startForeground when foregrounded.
        manager.notify(AgentNotifications.LOCAL_ACTIVITY_ID, notif)
        if (startGenToLaunch != 0L) {
          try {
            val intent = Intent(appContext, AgentActivityKeepAliveService::class.java)
              .putExtra(EXTRA_START_GEN, startGenToLaunch)
            ContextCompat.startForegroundService(appContext, intent)
          } catch (error: Exception) {
            Log.w(TAG, "Failed to start local agent keep-alive foreground service", error)
            synchronized(LOCK) {
              if (pendingStartGeneration == startGenToLaunch) pendingStartGeneration = 0L
            }
          }
        }
      } else {
        if (runningService != null) {
          try {
            val mode = if (removeOnStop) STOP_FOREGROUND_REMOVE else STOP_FOREGROUND_DETACH
            runningService.stopForeground(mode)
          } catch (_: Exception) {
            // Ignore if foreground promotion was already released.
          }
          runningService.stopSelf()
        }
        if (removeOnStop) {
          manager.cancel(AgentNotifications.LOCAL_ACTIVITY_ID)
        } else if (notif != null) {
          manager.notify(AgentNotifications.LOCAL_ACTIVITY_ID, notif)
        }
      }
    }
  }
}

/** Handles data pushes natively so delivery does not depend on a running JS bridge. */
object AgentNotifications {
  private data class AlertNamespace(
    val alertTag: String,
    val threadTagPrefix: String,
    val summaryTagPrefix: String,
    val groupPrefix: String,
    val requestSeedPrefix: String
  )

  internal const val EXTRA_LOCAL = "t3_local"
  internal const val LOCAL_ACTIVITY_ID = 73002
  private const val STORE = "t3-agent-notifications"
  private const val LOCAL_STORE = "t3-local-agent-notifications"
  private const val ACTIVITY_CHANNEL = "agent-activity"
  private const val LOCAL_ACTIVITY_CHANNEL = "local-agent-activity"
  private const val ALERT_CHANNEL = "agent-alerts"
  private const val ACTIVITY_TAG = "t3-agent-activity"
  private const val ALERT_TAG = "t3-agent-alert"
  private const val ALERT_THREAD_TAG = "$ALERT_TAG-thread:"
  private const val LOCAL_ALERT_TAG = "t3-local-agent-alert"
  private const val LOCAL_ALERT_THREAD_TAG = "$LOCAL_ALERT_TAG-thread:"
  private const val ACTIVITY_ID = 73001
  private const val MAX_MESSAGE_AGE_MS = 10 * 60 * 1000L
  private const val RUNNING_LIFETIME_MS = 2 * 60 * 60 * 1000L
  private const val MAX_LIFETIME_MS = 24 * 60 * 60 * 1000L
  private val CLOUD_ALERTS = AlertNamespace(
    alertTag = ALERT_TAG,
    threadTagPrefix = ALERT_THREAD_TAG,
    summaryTagPrefix = "$ALERT_TAG-summary:",
    groupPrefix = "",
    requestSeedPrefix = ""
  )
  private val LOCAL_ALERTS = AlertNamespace(
    alertTag = LOCAL_ALERT_TAG,
    threadTagPrefix = LOCAL_ALERT_THREAD_TAG,
    summaryTagPrefix = "$LOCAL_ALERT_TAG-summary:",
    groupPrefix = "local:",
    requestSeedPrefix = "local:"
  )

  @Synchronized
  fun configure(
    context: Context,
    deviceId: String,
    userId: String,
    scheme: String,
    ongoingEnabled: Boolean
  ) {
    val prefs = context.getSharedPreferences(STORE, Context.MODE_PRIVATE)
    // JS identity is empty on a cold start. Compare the durable identity here
    // so reopening preserves cards, dismissal and replay history for this user.
    if (prefs.getString("userId", null) != userId ||
      prefs.getString("deviceId", null) != deviceId
    ) {
      clear(context)
    }
    val wasEnabled = prefs.getBoolean("ongoing", false)
    prefs.edit().putString(
      "deviceId",
      deviceId
    ).putString("userId", userId).putString("scheme", scheme)
      .putBoolean("enabled", true).putBoolean("ongoing", ongoingEnabled).apply()
    if (ongoingEnabled && !wasEnabled) prefs.edit().putBoolean("dismissed", false).apply()
    if (!ongoingEnabled) cancelActivity(context)
    channels(context)
  }

  @Synchronized
  fun clear(context: Context) {
    cancelActivity(context)
    context.getSharedPreferences(STORE, Context.MODE_PRIVATE).edit().clear().apply()
    val manager = manager(context)
    manager.activeNotifications.filter {
      it.tag == ACTIVITY_TAG || it.tag == ALERT_TAG ||
        it.tag?.startsWith(ALERT_THREAD_TAG) == true ||
        it.tag?.startsWith("$ALERT_TAG-summary:") == true
    }
      .forEach { manager.cancel(it.tag, it.id) }
  }

  @Volatile private var threadOnScreen: String? = null

  fun setThreadOnScreen(path: String?) {
    threadOnScreen = path
  }

  @Synchronized
  fun dismiss(context: Context) {
    context.getSharedPreferences(
      STORE,
      Context.MODE_PRIVATE
    ).edit().putBoolean("dismissed", true).apply()
    cancelActivity(context)
  }

  @Synchronized
  fun expire(context: Context, now: Long = System.currentTimeMillis()) {
    val expiresAt = context.getSharedPreferences(
      STORE,
      Context.MODE_PRIVATE
    ).getLong("expiresAt", 0)
    // An already-dispatched alarm must not remove a newer run's card.
    if (expiresAt > 0 && expiresAt <= now) cancelActivity(context)
  }

  @Synchronized
  fun receive(context: Context, data: Map<String, String>) {
    val prefs = context.getSharedPreferences(STORE, Context.MODE_PRIVATE)
    val updatedAt = data["updated_at"]?.toLongOrNull() ?: return
    val deviceId = prefs.getString("deviceId", null)
    val userId = prefs.getString("userId", null)
    val registered = prefs.getBoolean("enabled", false) &&
      deviceId != null && userId != null &&
      data["device_id"] == deviceId &&
      data["user_hash"] == userHash(userId, deviceId)
    val fresh = System.currentTimeMillis() - updatedAt in -MAX_MESSAGE_AGE_MS..MAX_MESSAGE_AGE_MS
    if (registered && fresh && NotificationManagerCompat.from(context).areNotificationsEnabled()) {
      channels(context)
      val scheme = prefs.getString("scheme", "t3code") ?: "t3code"
      val alerted = showAlert(context, prefs, scheme, data)
      updateActivity(context, prefs, data, updatedAt, alerted)
    }
  }

  /** Delivers live activity cards and alerts driven directly by local WebSocket state. */
  @Synchronized
  fun deliverLocal(
    context: Context,
    scheme: String,
    alertsEnabled: Boolean,
    ongoingEnabled: Boolean,
    updateActivity: Boolean = true,
    data: Map<String, String>
  ) {
    val prefs = context.getSharedPreferences(LOCAL_STORE, Context.MODE_PRIVATE)
    if (!NotificationManagerCompat.from(context).areNotificationsEnabled()) {
      cancelLocalActivity(context)
      return
    }
    val wasOngoing = prefs.getBoolean("ongoing", false)
    prefs.edit().putBoolean("ongoing", ongoingEnabled).apply()
    if (ongoingEnabled && !wasOngoing) {
      prefs.edit().putBoolean("dismissed", false).apply()
    }
    channels(context)
    val updatedAt = data["updated_at"]?.toLongOrNull() ?: System.currentTimeMillis()
    val alerted = if (alertsEnabled) {
      showAlert(context, prefs, scheme, data, LOCAL_ALERTS)
    } else {
      false
    }
    if (updateActivity) {
      updateLocalActivity(context, prefs, scheme, data, updatedAt, alerted, ongoingEnabled)
    }
  }

  @Synchronized
  fun dismissLocal(context: Context) {
    context.getSharedPreferences(LOCAL_STORE, Context.MODE_PRIVATE)
      .edit().putBoolean("dismissed", true).apply()
    cancelLocalActivity(context)
  }

  @Synchronized
  fun expireLocal(context: Context, now: Long = System.currentTimeMillis()) {
    val expiresAt = context.getSharedPreferences(LOCAL_STORE, Context.MODE_PRIVATE)
      .getLong("expiresAt", 0)
    if (expiresAt > 0 && expiresAt <= now) cancelLocalActivity(context)
  }

  @Synchronized
  fun clearLocal(context: Context) {
    cancelLocalActivity(context)
    context.getSharedPreferences(LOCAL_STORE, Context.MODE_PRIVATE).edit().clear().apply()
    val manager = manager(context)
    manager.activeNotifications.filter {
      it.tag == LOCAL_ALERTS.alertTag ||
        it.tag?.startsWith(LOCAL_ALERTS.threadTagPrefix) == true ||
        it.tag?.startsWith(LOCAL_ALERTS.summaryTagPrefix) == true
    }.forEach { manager.cancel(it.tag, it.id) }
  }

  // The relay sends this hash instead of the account id, which FCM would see.
  private fun userHash(userId: String, deviceId: String): String =
    MessageDigest.getInstance("SHA-256").digest("$userId:$deviceId".toByteArray())
      .joinToString("") { "%02x".format(it) }

  private fun showAlert(
    context: Context,
    prefs: SharedPreferences,
    scheme: String,
    data: Map<String, String>,
    namespace: AlertNamespace = CLOUD_ALERTS
  ): Boolean {
    // Queue retries carry the same alert id. Keep a bounded history even when
    // notification A is retried after notification B has already arrived.
    val alertId = data["alert_id"]
    val seen = prefs.getString("seenAlertsOrdered", null)?.split('\n')
      ?: prefs.getStringSet("seenAlerts", emptySet()).orEmpty().toList()
    if (alertId != null && alertId !in seen) {
      // Consume suppressed alerts so retries cannot resurface them later.
      val resumed = ProcessLifecycleOwner.get().lifecycle.currentState.isAtLeast(
        Lifecycle.State.RESUMED
      )
      val visibleThread = threadOnScreen
      val onScreen = resumed && visibleThread != null && data["alert_path"] == visibleThread
      val current = advanceThreadAlert(prefs, data)
      if (!onScreen && current) {
        postAlert(context, scheme, data, alertId, namespace)
      }
      prefs.edit().remove("seenAlerts").putString(
        "seenAlertsOrdered",
        (seen.takeLast(63) + alertId).joinToString("\n")
      ).apply()
      // Android drops posts to a blocked channel, so that alert shows nothing.
      return !onScreen && current && (
        Build.VERSION.SDK_INT < 26 ||
          manager(context).getNotificationChannel(ALERT_CHANNEL)?.importance !=
          NotificationManager.IMPORTANCE_NONE
        )
    }
    return false
  }

  private fun postAlert(
    context: Context,
    scheme: String,
    data: Map<String, String>,
    alertId: String,
    namespace: AlertNamespace = CLOUD_ALERTS
  ) {
    val title = data["alert_title"].orEmpty().take(120)
    // Grouped alerts list up to five 120-character thread titles.
    val body = data["alert_body"].orEmpty().take(608)
    val threadGroup = data["alert_group"]?.takeIf { it.isNotBlank() }
    // alert_id is unique per turn; keying on the thread makes its next alert replace this one.
    // The tag carries the whole group, since distinct groups can share a String hash.
    val tag = threadGroup?.let { "${namespace.threadTagPrefix}$it" } ?: namespace.alertTag
    val id = if (threadGroup != null) 0 else alertId.hashCode()
    val group = threadGroup?.let { "${namespace.groupPrefix}$it" } ?: namespace.alertTag
    val notification = base(context, ALERT_CHANNEL)
      .setContentTitle(title).setContentText(body)
      .setStyle(NotificationCompat.BigTextStyle().bigText(body))
      .setAutoCancel(true)
      .setGroup(group)
      .setContentIntent(
        contentIntent(
          context,
          scheme,
          data["alert_path"],
          "${namespace.requestSeedPrefix}${threadGroup ?: alertId}".hashCode()
        ),
      )
      .build()
    manager(context).notify(tag, id, notification)
    postGroupSummary(context, scheme, group, data, namespace)
  }

  // updated_at is when the relay read the thread's current state, so unlike the turn's own
  // time it never moves backward: a push stamped earlier than the thread's last alert is late.
  private fun advanceThreadAlert(prefs: SharedPreferences, data: Map<String, String>): Boolean {
    val group = data["alert_group"]?.takeIf { it.isNotBlank() }
    val at = data["updated_at"]?.toLongOrNull()
    if (group == null || at == null) return true
    val times = prefs.getString("threadAlertTimes", null)?.lines().orEmpty()
      .mapNotNull { line ->
        val parts = line.split('\t', limit = 2)
        parts.getOrNull(1)?.let { key -> parts[0].toLongOrNull()?.let { key to it } }
      }
      .toMap()
    val late = at < (times[group] ?: Long.MIN_VALUE)
    if (!late) {
      val kept = (times - group).entries.toList().takeLast(63).map { "${it.value}\t${it.key}" }
      prefs.edit().putString("threadAlertTimes", (kept + "$at\t$group").joinToString("\n")).apply()
    }
    return !late
  }

  private fun postGroupSummary(
    context: Context,
    scheme: String,
    group: String,
    data: Map<String, String>,
    namespace: AlertNamespace = CLOUD_ALERTS
  ) {
    val children = manager(context).activeNotifications.filter {
      it.tag == namespace.alertTag && it.notification.group == group
    }
    if (children.size <= 1) return
    val style = NotificationCompat.InboxStyle()
    children.forEach {
      style.addLine(it.notification.extras.getCharSequence(android.app.Notification.EXTRA_TEXT))
    }
    val summary = base(context, ALERT_CHANNEL)
      .setContentTitle(data["alert_title"].orEmpty().take(120))
      .setContentText(data["alert_body"].orEmpty().take(608))
      .setStyle(style)
      .setGroup(group)
      .setGroupSummary(true)
      .setSilent(true)
      .setAutoCancel(true)
      .setContentIntent(
        contentIntent(
          context,
          scheme,
          data["alert_path"],
          "${namespace.requestSeedPrefix}summary:$group".hashCode()
        )
      )
      .build()
    manager(context).notify("${namespace.summaryTagPrefix}$group", 0, summary)
  }

  /**
   * Renders a relay-shaped payload without the registration, freshness and
   * foreground checks, for the showcase capture's staged notifications.
   */
  @Synchronized
  fun showcase(context: Context, scheme: String, data: Map<String, String>) {
    channels(context)
    data["alert_id"]?.let { postAlert(context, scheme, data, it) }
    showActivity(context, scheme, data, data["active"] == "true", RUNNING_LIFETIME_MS)
  }

  private fun updateActivity(
    context: Context,
    prefs: SharedPreferences,
    data: Map<String, String>,
    updatedAt: Long,
    alerted: Boolean
  ) {
    val terminal = singleTerminal(data)
    // Only a one-row card on the alert's own thread is known to show nothing more
    // than the alert. Grouped alerts and cards with other rows stay visible.
    val covered = terminal?.takeIf { alerted && data["alert_path"] == data["activity_path"] }
    if (covered != null) coverTerminal(prefs, covered, updatedAt)
    if (updatedAt < prefs.getLong("lastUpdate", 0)) {
      // A newer replay of this same finish may already show the card.
      if (isCovered(prefs, prefs.getString("lastTerminal", null))) cancelActivity(context)
      return
    }
    prefs.edit().putLong("lastUpdate", updatedAt).putString("lastTerminal", terminal).apply()
    val active = data["active"] == "true"
    // Use absolute state expiry: a replay must not extend a finished card or
    // make an abandoned host look active indefinitely. Older relays omit it.
    val expiresAt = data["activity_expires_at"]?.toLongOrNull()
      ?: if (active) updatedAt + RUNNING_LIFETIME_MS else 0L
    val remainingMs = (expiresAt - System.currentTimeMillis()).coerceAtMost(MAX_LIFETIME_MS)
    val wasActive = prefs.getBoolean("lastActive", false)
    prefs.edit().putBoolean("lastActive", active).apply()
    if (remainingMs <= 0 || !prefs.getBoolean("ongoing", false)) {
      cancelActivity(context)
      prefs.edit().putBoolean("dismissed", false).apply()
      return
    }
    // Dismissing a run includes its finished card. A new run, or toggling
    // activity off/on, arms it again; terminal replays stay dismissed.
    if (active && !wasActive) prefs.edit().putBoolean("dismissed", false).apply()
    if (prefs.getBoolean("dismissed", false) || isCovered(prefs, terminal)) {
      cancelActivity(context)
    } else {
      val scheme = prefs.getString("scheme", "t3code") ?: "t3code"
      showActivity(context, scheme, data, active, remainingMs)
    }
  }

  /** Identifies a finished one-thread card by its path, phase and absolute expiry. */
  private fun singleTerminal(data: Map<String, String>): String? {
    val phase = data["activity_phase"]
    val finished = phase == "completed" || phase == "failed"
    val single = data.containsKey("activity_line_0") && !data.containsKey("activity_line_1")
    val expiresAt = data["activity_expires_at"]
    return "${data["activity_path"]}\n$phase\n$expiresAt"
      .takeIf { finished && single && expiresAt != null }
  }

  private fun isCovered(prefs: SharedPreferences, terminal: String?) =
    terminal != null && terminal == prefs.getString("coveredTerminal", null)

  private fun coverTerminal(prefs: SharedPreferences, terminal: String?, updatedAt: Long) {
    if (updatedAt >= prefs.getLong("lastUpdate", 0) ||
      prefs.getString("lastTerminal", null) == terminal
    ) {
      prefs.edit().putString("coveredTerminal", terminal).apply()
    }
  }

  private fun showActivity(
    context: Context,
    scheme: String,
    data: Map<String, String>,
    active: Boolean,
    remainingMs: Long
  ) {
    val dismissIntent = PendingIntent.getBroadcast(
      context,
      ACTIVITY_ID,
      Intent(context, AgentActivityDismissReceiver::class.java),
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    )
    val presentation = ActivityPresentation(data, active)
    val openThread = contentIntent(context, scheme, data["activity_path"], ACTIVITY_ID)
    // Retained results still need Android's ongoing flag to remain promoted.
    val ongoing = active || Build.VERSION.SDK_INT >= 36
    val builder = base(context, ACTIVITY_CHANNEL)
      .setOngoing(ongoing).setOnlyAlertOnce(true).setSilent(true)
      .setTimeoutAfter(remainingMs)
      // Live Updates must remain uncolorized to qualify for promotion.
      .setColorized(false)
      .setRequestPromotedOngoing(ongoing)
      .setShortCriticalText(if (ongoing) presentation.chip else null)
      .setContentIntent(openThread)
      .setDeleteIntent(dismissIntent)
    presentation.applyTo(builder, context)
    val action = presentation.action
    if (action != null && openThread != null) builder.addAction(0, action, openThread)
    if (ongoing) builder.addAction(0, "Dismiss", dismissIntent)
    manager(context).notify(ACTIVITY_TAG, ACTIVITY_ID, builder.build())
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
      // Notification timeouts were added in API 26. One inexact alarm also
      // expires cards on Android 7, including when the app process has exited.
      // No exact-alarm permission, foreground service or periodic work needed.
      val expiresAt = System.currentTimeMillis() + remainingMs
      context.getSharedPreferences(STORE, Context.MODE_PRIVATE).edit()
        .putLong("expiresAt", expiresAt).apply()
      context.getSystemService(
        AlarmManager::class.java
      ).setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, expiresAt, expiryIntent(context))
    }
  }

  private fun updateLocalActivity(
    context: Context,
    prefs: SharedPreferences,
    scheme: String,
    data: Map<String, String>,
    updatedAt: Long,
    alerted: Boolean,
    ongoingEnabled: Boolean
  ) {
    val terminal = singleTerminal(data)
    val covered = terminal?.takeIf { alerted && data["alert_path"] == data["activity_path"] }
    if (covered != null) coverTerminal(prefs, covered, updatedAt)
    if (updatedAt < prefs.getLong("lastUpdate", 0)) {
      if (isCovered(prefs, prefs.getString("lastTerminal", null))) cancelLocalActivity(context)
      return
    }
    prefs.edit().putLong("lastUpdate", updatedAt).putString("lastTerminal", terminal).apply()
    val active = data["active"] == "true"
    val hasActivityContent =
      data.containsKey("activity_line_0") || !data["activity_title"].isNullOrBlank()
    val expiresAt = data["activity_expires_at"]?.toLongOrNull()
      ?: if (active && hasActivityContent) updatedAt + RUNNING_LIFETIME_MS else 0L
    val remainingMs = (expiresAt - System.currentTimeMillis()).coerceAtMost(MAX_LIFETIME_MS)
    val wasActive = prefs.getBoolean("lastActive", false)
    prefs.edit().putBoolean("lastActive", active).apply()
    if (!hasActivityContent || remainingMs <= 0 || !ongoingEnabled) {
      cancelLocalActivity(context)
      prefs.edit().putBoolean("dismissed", false).apply()
      return
    }
    if (active && !wasActive) prefs.edit().putBoolean("dismissed", false).apply()
    if (prefs.getBoolean("dismissed", false) || isCovered(prefs, terminal)) {
      cancelLocalActivity(context)
    } else {
      showLocalActivity(context, scheme, data, active, remainingMs)
    }
  }

  private fun showLocalActivity(
    context: Context,
    scheme: String,
    data: Map<String, String>,
    active: Boolean,
    remainingMs: Long
  ) {
    val dismissIntent = PendingIntent.getBroadcast(
      context,
      LOCAL_ACTIVITY_ID,
      Intent(context, AgentActivityDismissReceiver::class.java).putExtra(EXTRA_LOCAL, true),
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    )
    val presentation = ActivityPresentation(data, active)
    val openTarget = contentIntent(context, scheme, data["activity_path"], LOCAL_ACTIVITY_ID)
    // Android 16 Live Updates are strictly for ongoing activities; finished cards stay standard.
    val ongoing = active
    val builder = base(context, LOCAL_ACTIVITY_CHANNEL)
      .setOngoing(ongoing).setAutoCancel(!ongoing).setOnlyAlertOnce(true).setSilent(true)
      .setTimeoutAfter(remainingMs)
      .setColorized(false)
      .setRequestPromotedOngoing(ongoing)
      .setShortCriticalText(if (ongoing) presentation.chip else null)
      .setContentIntent(openTarget)
      .setDeleteIntent(dismissIntent)
    presentation.applyTo(builder, context)
    val action = presentation.action
    if (action != null && openTarget != null) builder.addAction(0, action, openTarget)
    if (ongoing) builder.addAction(0, "Dismiss", dismissIntent)
    val notification = builder.build()

    if (active) {
      val foreground = ProcessLifecycleOwner.get().lifecycle.currentState.isAtLeast(
        Lifecycle.State.STARTED
      )
      AgentActivityKeepAliveService.startOrUpdate(context, notification, foreground)
    } else {
      AgentActivityKeepAliveService.showDetached(context, notification)
    }

    // Schedule an inexact OS expiry alarm on every Android version so a stalled socket or
    // suspended JS runtime still tears down the keep-alive service after the absolute deadline.
    val expiresAt = System.currentTimeMillis() + remainingMs
    context.getSharedPreferences(LOCAL_STORE, Context.MODE_PRIVATE).edit()
      .putLong("expiresAt", expiresAt).apply()
    try {
      context.getSystemService(AlarmManager::class.java)
        .setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, expiresAt, localExpiryIntent(context))
    } catch (_: Exception) {
      // Best-effort alarm registration; notification timeoutAfter still applies on API 26+.
    }
  }

  private fun localExpiryIntent(context: Context): PendingIntent = PendingIntent.getBroadcast(
    context,
    LOCAL_ACTIVITY_ID,
    Intent(context, AgentActivityExpiryReceiver::class.java).putExtra(EXTRA_LOCAL, true),
    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
  )

  private fun cancelLocalActivity(context: Context) {
    AgentActivityKeepAliveService.cancel(context)
    try {
      context.getSystemService(AlarmManager::class.java).cancel(localExpiryIntent(context))
    } catch (_: Exception) {
      // Best-effort alarm cancellation.
    }
    context.getSharedPreferences(LOCAL_STORE, Context.MODE_PRIVATE)
      .edit().remove("expiresAt").apply()
  }

  private fun expiryIntent(context: Context): PendingIntent = PendingIntent.getBroadcast(
    context,
    ACTIVITY_ID,
    Intent(context, AgentActivityExpiryReceiver::class.java),
    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
  )

  private fun cancelActivity(context: Context) {
    manager(context).cancel(ACTIVITY_TAG, ACTIVITY_ID)
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
      context.getSystemService(AlarmManager::class.java).cancel(expiryIntent(context))
      context.getSharedPreferences(STORE, Context.MODE_PRIVATE).edit().remove("expiresAt").apply()
    }
  }

  private fun manager(context: Context) = context.getSystemService(NotificationManager::class.java)

  private fun channels(context: Context) {
    if (Build.VERSION.SDK_INT >= 26) {
      // Local activity uses silent IMPORTANCE_DEFAULT so OEM ROMs (e.g. HyperOS) do not
      // fold ongoing cards into unimportant notifications while keeping them silent.
      val localActivityChannel = NotificationChannel(
        LOCAL_ACTIVITY_CHANNEL,
        "Live agent activity",
        NotificationManager.IMPORTANCE_DEFAULT
      ).apply {
        setSound(null, null)
        enableVibration(false)
        enableLights(false)
      }
      manager(context).createNotificationChannels(
        listOf(
          NotificationChannel(ALERT_CHANNEL, "Agent alerts", NotificationManager.IMPORTANCE_HIGH),
          NotificationChannel(
            ACTIVITY_CHANNEL,
            "Ongoing agent activity",
            NotificationManager.IMPORTANCE_LOW
          ),
          localActivityChannel,
        )
      )
    }
  }

  private fun base(context: Context, channel: String): NotificationCompat.Builder =
    NotificationCompat.Builder(context, channel)
      .setPriority(
        when (channel) {
          ALERT_CHANNEL -> NotificationCompat.PRIORITY_HIGH
          LOCAL_ACTIVITY_CHANNEL -> NotificationCompat.PRIORITY_DEFAULT
          else -> NotificationCompat.PRIORITY_LOW
        }
      )
      .setDefaults(if (channel == ALERT_CHANNEL) Notification.DEFAULT_ALL else 0)
      .setSmallIcon(R.drawable.agent_activity_mark)
      .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
      .setShowWhen(false)

  private fun contentIntent(
    context: Context,
    scheme: String,
    path: String?,
    id: Int
  ): PendingIntent? {
    val targetPath = path?.takeIf {
      it.startsWith("/threads/") || it.startsWith("/discussions/")
    }
    val route = targetPath?.takeUnless { it.contains('?') || it.contains('#') } ?: "/"
    val intent = context.packageManager.getLaunchIntentForPackage(context.packageName)
      ?: return null
    intent.setAction(Intent.ACTION_VIEW).setData(Uri.parse("$scheme:/$route"))
      .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
    return PendingIntent.getActivity(
      context,
      id,
      intent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    )
  }
}
