package app.littlelog.widget

import android.content.Context
import org.json.JSONObject

/**
 * What the widget shows. Written by Rust (`crates/core/src/pending.rs`) after
 * every drain, so the widget renders from the same numbers the app uses.
 */
data class WidgetState(
    /** Which child these numbers are about; blank before the first drain. */
    val babyName: String,
    val lastFeedAt: Long?,
    val sleepingSince: Long?,
    val feedsToday: Int,
    val diapersToday: Int,
    /** Breastfeeding, bottle or solids — decides which feed buttons are shown. */
    val feedingMethod: String,
    /** The feed kind currently running, so its button can change colour. */
    val runningFeedKind: String?,
    /** When the running feed started, for the live elapsed clock. */
    val runningFeedSince: Long?,
    /** When the running feed was paused, if it is paused. */
    val runningFeedPausedAt: Long?,
    /** Pause time already excluded from the running feed. */
    val runningFeedPausedMs: Long,
) {
    /**
     * Whether a sleep is running — the Sleep button reads "Wake" when it is.
     *
     * The widget shows actions only, so this is the one field it renders. The
     * core still writes the rest, so a summary can come back without touching
     * the Rust side.
     */
    val isSleeping: Boolean get() = sleepingSince != null

    /** True when the feed button for [kind] is the one currently running. */
    fun isFeedRunning(kind: String): Boolean = runningFeedKind == kind

    companion object {
        val empty = WidgetState(
            babyName = "",
            lastFeedAt = null,
            sleepingSince = null,
            feedsToday = 0,
            diapersToday = 0,
            feedingMethod = "breastfeeding",
            runningFeedKind = null,
            runningFeedSince = null,
            runningFeedPausedAt = null,
            runningFeedPausedMs = 0,
        )

        /** Read the state file; a missing or unreadable file means "nothing logged". */
        fun read(context: Context): WidgetState {
            val file = WidgetPaths.stateFile(context)
            val text = runCatching { file.readText() }.getOrNull() ?: return empty
            return runCatching {
                val json = JSONObject(text)
                WidgetState(
                    babyName = json.optString("baby_name", ""),
                    lastFeedAt = if (json.isNull("last_feed_at")) null else json.getLong("last_feed_at"),
                    sleepingSince = if (json.isNull("sleeping_since")) null else json.getLong("sleeping_since"),
                    feedsToday = json.optInt("feeds_today", 0),
                    diapersToday = json.optInt("diapers_today", 0),
                    feedingMethod = json.optString("feeding_method", "breastfeeding"),
                    runningFeedKind = if (json.isNull("running_feed_kind")) {
                        null
                    } else {
                        json.optString("running_feed_kind").takeIf { it.isNotEmpty() }
                    },
                    runningFeedSince = if (json.isNull("running_feed_started_at")) {
                        null
                    } else {
                        json.getLong("running_feed_started_at")
                    },
                    runningFeedPausedAt = if (json.isNull("running_feed_paused_at")) {
                        null
                    } else {
                        json.getLong("running_feed_paused_at")
                    },
                    runningFeedPausedMs = json.optLong("running_feed_paused_ms", 0),
                )
            }.getOrElse { empty }
        }
    }
}
