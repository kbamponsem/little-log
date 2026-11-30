package app.littlelog.sync

/**
 * JNI bridge into the app's sync service (see `src/sync.rs`).
 *
 * WorkManager starts this in a process with no activity and no Tauri runtime,
 * so the call opens SQLite directly, binds an iroh endpoint from the device key,
 * and runs one anti-entropy round with every stored peer.
 */
object SyncBridge {
    init {
        // The same cdylib Tauri loads; `System.loadLibrary` is idempotent.
        System.loadLibrary("little_log_app")
    }

    /**
     * Run one full round. Returns 1 when the round ran (including when there was
     * nothing to do or a foreground round already owned the peers), and -1 when
     * WorkManager should retry with backoff.
     */
    external fun nativeSync(dataDir: String): Int
}
