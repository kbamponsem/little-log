package app.littlelog.sync

import android.app.Activity
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin

/**
 * The Settings screen's handle on the rendezvous schedule.
 *
 * The schedule itself belongs to Android: this plugin only reads and writes the
 * same SharedPreferences the alarm and the service use, so the UI and the
 * receiver can never disagree about whether the feature is on.
 */
@InvokeArg
class SaveRendezvousArgs {
    var enabled: Boolean = false
    var intervalMinutes: Int = Rendezvous.DEFAULT_INTERVAL_MINUTES
}

@TauriPlugin
class RendezvousPlugin(private val activity: Activity) : Plugin(activity) {
    @Command
    fun getSettings(invoke: Invoke) {
        invoke.resolve(settings())
    }

    @Command
    fun saveSettings(invoke: Invoke) {
        try {
            val args = invoke.parseArgs(SaveRendezvousArgs::class.java)
            Rendezvous.save(activity, args.enabled, args.intervalMinutes)
            invoke.resolve(settings())
        } catch (error: Exception) {
            invoke.reject(error.message ?: "could not save the rendezvous schedule")
        }
    }

    @Command
    fun openExactAlarmSettings(invoke: Invoke) {
        Rendezvous.openExactAlarmSettings(activity)
        invoke.resolve()
    }

    private fun settings(): JSObject = JSObject().apply {
        put("supported", true)
        put("enabled", Rendezvous.enabled(activity))
        put("intervalMinutes", Rendezvous.intervalMinutes(activity))
        put("exactAlarmAllowed", Rendezvous.exactAlarmsAllowed(activity))
        put("minIntervalMinutes", Rendezvous.MIN_INTERVAL_MINUTES)
        Rendezvous.nextAt(activity)?.let { put("nextAt", it) }
    }
}
