package app.littlelog.sync

/**
 * JNI bridge into the app's sync service (see `src/sync/`).
 *
 * The rendezvous service starts this in a process with no activity and no Tauri
 * runtime, so the call opens SQLite directly, binds an iroh endpoint, accepts
 * peers for the window, and runs one anti-entropy round with every known peer.
 * The foreground manager lives in Rust and does not need this bridge.
 */
object SyncBridge {
    init {
        // The same cdylib Tauri loads; `System.loadLibrary` is idempotent.
        System.loadLibrary("little_log_app")
    }

    /**
     * Run one rendezvous window. Returns 1 when the window completed (including
     * when there was nothing to do or the app's manager already owned the
     * peers), and -1 when the attempt should count as failed.
     */
    external fun nativeRendezvous(dataDir: String, windowSeconds: Int): Int

    /**
     * Whether the foreground sync manager is alive in this process.
     *
     * The alarm receiver checks this before starting the service, so an open app
     * does not show a notification for a round it would skip.
     */
    external fun nativeServiceActive(): Boolean
}
