package app.littlelog.sync

import android.content.Context
import android.util.Log
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import app.littlelog.widget.WidgetPaths
import java.util.concurrent.TimeUnit

/**
 * Runs a sync round without the app being open.
 *
 * WorkManager already survives the app being killed and the device rebooting,
 * and it owns the periodic schedule. The constraints mirror what sync needs:
 * a network, but no charger and no unmetered connection.
 */
class SyncWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        val dataDir = WidgetPaths.root(applicationContext).absolutePath
        return try {
            when (SyncBridge.nativeSync(dataDir)) {
                RESULT_OK, RESULT_BUSY -> Result.success()
                else -> {
                    Log.w(TAG, "sync round failed; WorkManager will retry with backoff")
                    Result.retry()
                }
            }
        } catch (error: Throwable) {
            // A crash in the native round must not take the app process down.
            Log.w(TAG, "background sync failed; WorkManager will retry", error)
            Result.retry()
        }
    }

    companion object {
        private const val TAG = "SyncWorker"
        private const val WORK_NAME = "little-log-background-sync"

        /** JNI codes: one round ran, or a foreground round already owned it. */
        private const val RESULT_OK = 1
        private const val RESULT_BUSY = 0

        /**
         * Ask for the periodic round. `KEEP` means opening the app again does
         * not reset the schedule; WorkManager keeps the existing job and its
         * next run time.
         */
        fun schedule(context: Context) {
            val constraints = Constraints.Builder()
                .setRequiredNetworkType(NetworkType.CONNECTED)
                .build()
            val request = PeriodicWorkRequestBuilder<SyncWorker>(15, TimeUnit.MINUTES)
                .setConstraints(constraints)
                .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 10, TimeUnit.SECONDS)
                .build()
            WorkManager.getInstance(context)
                .enqueueUniquePeriodicWork(WORK_NAME, ExistingPeriodicWorkPolicy.KEEP, request)
        }
    }
}
