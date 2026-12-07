package app.littlelog.sync

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import app.littlelog.R
import app.littlelog.widget.WidgetPaths
import java.util.concurrent.atomic.AtomicBoolean

/**
 * The short foreground service that owns one rendezvous window.
 *
 * A broadcast receiver cannot hold a process open for the half-minute a round
 * can take, and Android 12+ allows a foreground service to start from an exact
 * alarm. The service takes a partial wake lock, runs the native window, and
 * stops. It is not a persistent service and does not run when the app is open:
 * the foreground manager owns sync then.
 */
class RendezvousService : Service() {
    private val running = AtomicBoolean(false)

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        try {
            startInForeground()
        } catch (error: Exception) {
            Log.w(TAG, "could not become a foreground service", error)
            stopSelf(startId)
            return START_NOT_STICKY
        }

        if (!running.compareAndSet(false, true)) {
            // A window is already running; the next slot is already booked.
            return START_NOT_STICKY
        }

        val wakeLock = acquireWakeLock()
        Thread(
            {
                try {
                    val windowSeconds = WINDOW_SECONDS
                    val dataDir = WidgetPaths.root(this).absolutePath
                    val result = SyncBridge.nativeRendezvous(dataDir, windowSeconds)
                    if (result < 0) Log.w(TAG, "the rendezvous window failed")
                } catch (error: Throwable) {
                    // A native failure must not take the app process down; the
                    // next slot tries again.
                    Log.w(TAG, "the rendezvous window crashed", error)
                } finally {
                    running.set(false)
                    if (wakeLock.isHeld) wakeLock.release()
                    stopSelf()
                }
            },
            "rendezvous-sync",
        ).start()

        return START_NOT_STICKY
    }

    /** Android 15 caps `dataSync` services; one window is far below it. */
    override fun onTimeout(startId: Int) {
        Log.w(TAG, "the dataSync window reached the Android 15 limit")
        stopSelf()
    }

    private fun startInForeground() {
        ensureChannel()
        val notification = NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.stat_notify_sync)
            .setContentTitle(getString(R.string.rendezvous_notification_title))
            .setContentText(getString(R.string.rendezvous_notification_text))
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setOngoing(true)
            .setSilent(true)
            .setShowWhen(false)
            .build()
        val type = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
        } else {
            0
        }
        ServiceCompat.startForeground(this, NOTIFICATION_ID, notification, type)
    }

    private fun ensureChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val manager = getSystemService(NotificationManager::class.java) ?: return
        if (manager.getNotificationChannel(CHANNEL_ID) != null) return
        val channel = NotificationChannel(
            CHANNEL_ID,
            getString(R.string.rendezvous_channel_name),
            NotificationManager.IMPORTANCE_LOW,
        ).apply {
            description = getString(R.string.rendezvous_channel_description)
            setShowBadge(false)
        }
        manager.createNotificationChannel(channel)
    }

    private fun acquireWakeLock(): PowerManager.WakeLock {
        val power = getSystemService(PowerManager::class.java)
        val lock = power.newWakeLock(
            PowerManager.PARTIAL_WAKE_LOCK,
            "littlelog:rendezvous",
        )
        lock.setReferenceCounted(false)
        lock.acquire(WAKE_LOCK_MILLIS)
        return lock
    }

    companion object {
        private const val TAG = "RendezvousService"
        private const val CHANNEL_ID = "little-log-rendezvous"
        private const val NOTIFICATION_ID = 7302

        /** The native window, and a little longer for the wake lock. */
        private const val WINDOW_SECONDS = 50
        private const val WAKE_LOCK_MILLIS = 60_000L
    }
}
