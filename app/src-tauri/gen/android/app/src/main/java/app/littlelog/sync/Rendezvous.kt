package app.littlelog.sync

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import android.util.Log
import androidx.work.WorkManager
import java.util.concurrent.TimeUnit

/**
 * The rendezvous schedule: the toggle, the interval and the exact alarm.
 *
 * Both phones wake at the same wall-clock slots, aligned to UTC epoch time, so
 * no coordination is needed beyond synced clocks. The next slot is recomputed
 * from `System.currentTimeMillis()` every time, which is what makes a missed
 * alarm skip a slot instead of firing late and drifting.
 *
 * The values live in SharedPreferences, not SQLite: the boot receiver and the
 * service must read them in a process where the database may not be open.
 */
object Rendezvous {
    const val ACTION_RENDEZVOUS = "app.littlelog.sync.RENDEZVOUS"

    /** Android's Doze rate limit for `setExactAndAllowWhileIdle`. */
    const val MIN_INTERVAL_MINUTES = 9
    const val DEFAULT_INTERVAL_MINUTES = 15

    private const val TAG = "Rendezvous"
    private const val PREFS = "rendezvous"
    private const val KEY_ENABLED = "enabled"
    private const val KEY_INTERVAL = "intervalMinutes"
    private const val KEY_NEXT_AT = "nextAt"
    private const val REQUEST_CODE = 7301

    fun enabled(context: Context): Boolean = prefs(context).getBoolean(KEY_ENABLED, false)

    fun intervalMinutes(context: Context): Int =
        prefs(context).getInt(KEY_INTERVAL, DEFAULT_INTERVAL_MINUTES)
            .coerceAtLeast(MIN_INTERVAL_MINUTES)

    fun nextAt(context: Context): Long? =
        prefs(context).getLong(KEY_NEXT_AT, 0L).takeIf { it > 0 }

    /** Android 12+ gates exact alarms; older releases always allow them. */
    fun exactAlarmsAllowed(context: Context): Boolean =
        Build.VERSION.SDK_INT < Build.VERSION_CODES.S ||
            context.getSystemService(AlarmManager::class.java)?.canScheduleExactAlarms() == true

    fun save(context: Context, enabled: Boolean, intervalMinutes: Int) {
        val interval = intervalMinutes.coerceAtLeast(MIN_INTERVAL_MINUTES)
        prefs(context).edit()
            .putBoolean(KEY_ENABLED, enabled)
            .putInt(KEY_INTERVAL, interval)
            .apply()
        if (enabled) schedule(context) else cancel(context)
    }

    /**
     * Ask for the next epoch-aligned slot.
     *
     * `setExactAndAllowWhileIdle` is the point of this design: WorkManager's
     * periodic window is not aligned, so two closed phones rarely woke together.
     * If the exact-alarm permission is denied, the inexact variant still wakes
     * near the slot and the user is offered the settings screen.
     */
    fun schedule(context: Context) {
        val app = context.applicationContext
        val manager = app.getSystemService(AlarmManager::class.java) ?: return
        if (!enabled(app)) {
            cancel(app)
            return
        }

        val next = nextSlot(System.currentTimeMillis(), intervalMinutes(app))
        val pending = pendingIntent(app)
        val exact = exactAlarmsAllowed(app)

        val scheduled = runCatching {
            if (exact) {
                manager.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, next, pending)
            } else {
                manager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, next, pending)
            }
        }.recoverCatching { error ->
            // The permission can be revoked between the check and the call.
            Log.w(TAG, "exact alarm refused; scheduling an inexact slot", error)
            manager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, next, pending)
        }.isSuccess

        if (scheduled) {
            prefs(app).edit().putLong(KEY_NEXT_AT, next).apply()
        }
    }

    fun cancel(context: Context) {
        val app = context.applicationContext
        app.getSystemService(AlarmManager::class.java)?.cancel(pendingIntent(app))
        prefs(app).edit().remove(KEY_NEXT_AT).apply()
    }

    /**
     * Remove the periodic WorkManager sync that older releases scheduled.
     *
     * The rendezvous alarm replaced it, but WorkManager persists its jobs across
     * an upgrade; without this the old job would wake for a worker class that no
     * longer exists. The widget drain worker is a different job and stays.
     */
    fun cancelLegacyWorker(context: Context) {
        runCatching {
            WorkManager.getInstance(context.applicationContext)
                .cancelUniqueWork("little-log-background-sync")
        }.onFailure { Log.w(TAG, "could not cancel the old sync worker", it) }
    }

    /**
     * The next slot strictly after [nowMillis], aligned to the UTC epoch.
     *
     * Both phones compute this from their own wall clock, so no coordination is
     * needed beyond clocks that agree. The interval is clamped to Android's Doze
     * floor, which is why a one-minute setting cannot hammer the alarm.
     *
     * Pure, so the scheduling arithmetic is unit-tested without an emulator.
     */
    internal fun nextSlot(nowMillis: Long, intervalMinutes: Int): Long {
        val intervalMs = TimeUnit.MINUTES.toMillis(
            intervalMinutes.coerceAtLeast(MIN_INTERVAL_MINUTES).toLong(),
        )
        return ((nowMillis / intervalMs) + 1) * intervalMs
    }

    /** Android's "Alarms & reminders" screen for this app. */
    fun openExactAlarmSettings(context: Context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return
        val intent = Intent(
            Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM,
            Uri.parse("package:${context.packageName}"),
        ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        runCatching { context.startActivity(intent) }
            .onFailure { Log.w(TAG, "could not open the exact-alarm settings", it) }
    }

    private fun pendingIntent(context: Context): PendingIntent {
        val intent = Intent(context, RendezvousReceiver::class.java)
            .setAction(ACTION_RENDEZVOUS)
        return PendingIntent.getBroadcast(
            context,
            REQUEST_CODE,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
    }

    private fun prefs(context: Context) =
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
}
