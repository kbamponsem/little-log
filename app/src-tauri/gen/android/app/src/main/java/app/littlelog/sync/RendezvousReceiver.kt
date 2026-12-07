package app.littlelog.sync

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log
import androidx.core.content.ContextCompat

/**
 * Reschedules the rendezvous alarm, and starts the sync window when it fires.
 *
 * The alarm fires whether or not the app process exists. The receiver schedules
 * the *next* slot before doing anything else, so a crash in the round cannot
 * stop the schedule. Time and timezone changes recompute the slot from the wall
 * clock; the slots are UTC-aligned, but the next one still has to move when the
 * clock does.
 */
class RendezvousReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val app = context.applicationContext
        when (intent.action) {
            Rendezvous.ACTION_RENDEZVOUS -> onAlarm(app)

            Intent.ACTION_BOOT_COMPLETED,
            Intent.ACTION_TIME_CHANGED,
            Intent.ACTION_TIMEZONE_CHANGED,
            Intent.ACTION_MY_PACKAGE_REPLACED,
            ACTION_EXACT_ALARM_PERMISSION_CHANGED -> {
                // Reschedule only. Android 15 forbids a dataSync foreground
                // service from a BOOT_COMPLETED receiver.
                if (Rendezvous.enabled(app)) Rendezvous.schedule(app)
            }
        }
    }

    private fun onAlarm(context: Context) {
        if (!Rendezvous.enabled(context)) {
            Rendezvous.cancel(context)
            return
        }
        // The next slot is booked before the round, which is why one failure
        // never leaves the phone unscheduled.
        Rendezvous.schedule(context)

        // The app is open: its foreground manager is already listening and
        // syncing, so starting the service would only flash a notification.
        if (SyncBridge.nativeServiceActive()) {
            Log.i(TAG, "the app is open; the foreground manager owns this round")
            return
        }

        val service = Intent(context, RendezvousService::class.java)
            .setAction(Rendezvous.ACTION_RENDEZVOUS)
        try {
            ContextCompat.startForegroundService(context, service)
        } catch (error: Exception) {
            // A denied background start is not fatal; the next slot retries.
            Log.w(TAG, "could not start the rendezvous service", error)
        }
    }

    companion object {
        private const val TAG = "RendezvousReceiver"

        /** `AlarmManager.ACTION_SCHEDULE_EXACT_ALARM_PERMISSION_STATE_CHANGED`. */
        private const val ACTION_EXACT_ALARM_PERMISSION_CHANGED =
            "android.app.action.SCHEDULE_EXACT_ALARM_PERMISSION_STATE_CHANGED"
    }
}
