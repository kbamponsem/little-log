package app.littlelog.widget

import android.content.Context
import android.content.Intent
import android.os.SystemClock
import android.widget.RemoteViews
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.datastore.preferences.core.longPreferencesKey
import androidx.glance.ColorFilter
import androidx.glance.GlanceId
import androidx.glance.GlanceModifier
import androidx.glance.Image
import androidx.glance.ImageProvider
import androidx.glance.currentState
import androidx.glance.action.Action
import androidx.glance.action.clickable
import androidx.glance.appwidget.AndroidRemoteViews
import androidx.glance.appwidget.ExperimentalGlanceRemoteViewsApi
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.action.actionSendBroadcast
import androidx.glance.appwidget.action.actionStartActivity
import androidx.glance.appwidget.cornerRadius
import androidx.glance.appwidget.provideContent
import androidx.glance.background
import androidx.glance.layout.Alignment
import androidx.glance.layout.Box
import androidx.glance.layout.Column
import androidx.glance.layout.Row
import androidx.glance.layout.RowScope
import androidx.glance.layout.Spacer
import androidx.glance.layout.fillMaxWidth
import androidx.glance.layout.height
import androidx.glance.layout.padding
import androidx.glance.layout.size
import androidx.glance.layout.width
import androidx.glance.text.FontWeight
import androidx.glance.text.Text
import androidx.glance.text.TextStyle
import androidx.glance.color.ColorProvider
// `ColorProvider(day, night)` above is Glance's factory; the type it returns
// lives in `unit`, so it needs a name of its own here.
import androidx.glance.unit.ColorProvider as WidgetColor

import app.littlelog.MainActivity
import app.littlelog.R

/**
 * The home-screen widget: one-tap feed, diaper and sleep actions.
 *
 * The feed buttons follow the device's feeding method: breastfeeding shows
 * Left and Right buttons, while bottle or solids shows the matching single
 * button. Tapping a feed button starts that feed in the background; while it
 * runs the button turns gold and tapping it again stops the feed. Sleep and
 * Wake Up work the same way. Diaper opens the app on its sheet.
 *
 * The buttons carry the app's category colours — feed is the butter yellow,
 * sleep the periwinkle, diaper the pink, wake-up the mood green — so the widget
 * reads at a glance before any label is. That is why the icons and text use the
 * dark `onTint` ink rather than the theme's: those pastels are light in both
 * themes, exactly as they are in the app. Everything else mirrors the app's
 * tokens: an airy light surface, and the dark green the app keeps for its dark
 * theme.
 */
class LittleLogWidget : GlanceAppWidget() {
    override suspend fun provideGlance(context: Context, id: GlanceId) {
        provideContent {
            // Subscribe to Glance's preferences state. An update event only
            // recomposes when that state changed, so WidgetUpdater bumps this
            // revision before asking for a redraw; without it a tap logged
            // while the session was open would keep drawing the old state.
            currentState<androidx.datastore.preferences.core.Preferences>()
            // Read the state file *inside* the composition so the recompose
            // picks up the numbers Rust just wrote.
            WidgetContent(context, WidgetState.read(context))
        }
    }

    companion object {
        /** Bumped by [WidgetUpdater] on every redraw request to force a recompose. */
        internal val STATE_REVISION_KEY = longPreferencesKey("widget_state_revision")
    }
}

private val bg = ColorProvider(day = Color(0xFFEEF1EF), night = Color(0xFF0F2A1D))

// The app's category colours (see web/src/styles/tokens.css). Day and night are
// both pastels, so one dark ink reads on all of them.
private val feed = ColorProvider(day = Color(0xFFF7E9A6), night = Color(0xFFD9C46A))
private val feedActive = ColorProvider(day = Color(0xFFF2B84B), night = Color(0xFFE0A93A))
private val sleepTint = ColorProvider(day = Color(0xFFB9C8F5), night = Color(0xFF8FA3E8))
private val diaper = ColorProvider(day = Color(0xFFF6B5C4), night = Color(0xFFE58FA5))
private val wake = ColorProvider(day = Color(0xFFB9E6C8), night = Color(0xFF7FC99C))
private val idle = ColorProvider(day = Color(0xFFDDE4E0), night = Color(0xFFA9BDB2))
private val onTint = ColorProvider(day = Color(0xFF0F2418), night = Color(0xFF0F2418))
private val ink = ColorProvider(day = Color(0xFF0F2418), night = Color(0xFFD6F2E2))

/** Big enough to read at a glance and to hit without looking. */
private val buttonStyle = TextStyle(color = onTint, fontSize = 13.sp, fontWeight = FontWeight.Medium)
/** Five buttons share one row when breastfeeding, so trim the label slightly. */
private val compactButtonStyle =
    TextStyle(color = onTint, fontSize = 11.sp, fontWeight = FontWeight.Medium)
private val titleStyle = TextStyle(color = ink, fontSize = 16.sp, fontWeight = FontWeight.Bold)
private val timerLabelStyle = TextStyle(color = ink, fontSize = 14.sp, fontWeight = FontWeight.Medium)

/** A running activity shown as a live clock in the widget header. */
private data class WidgetTimer(val label: String, val elapsedMs: Long, val running: Boolean)

/**
 * The activity to time, if any: the running feed first, otherwise a running
 * sleep. A paused feed freezes at the time already fed.
 */
private fun currentTimer(state: WidgetState): WidgetTimer? {
    val now = System.currentTimeMillis()
    val feedSince = state.runningFeedSince
    if (state.runningFeedKind != null && feedSince != null) {
        val pausedAt = state.runningFeedPausedAt
        val elapsed = maxOf(0, (pausedAt ?: now) - feedSince - state.runningFeedPausedMs)
        val label = when (state.runningFeedKind) {
            WidgetActions.BREAST_LEFT -> "Left"
            WidgetActions.BREAST_RIGHT -> "Right"
            WidgetActions.BOTTLE -> "Bottle"
            WidgetActions.SOLIDS -> "Solids"
            else -> "Feeding"
        }
        return WidgetTimer(label, elapsed, running = pausedAt == null)
    }
    val sleepingSince = state.sleepingSince
    if (state.isSleeping && sleepingSince != null) {
        return WidgetTimer("Sleep", maxOf(0, now - sleepingSince), running = true)
    }
    return null
}

/** Turn a timer into a system Chronometer RemoteViews that ticks natively. */
private fun timerRemoteViews(context: Context, timer: WidgetTimer): RemoteViews {
    val views = RemoteViews(context.packageName, R.layout.widget_timer)
    val base = SystemClock.elapsedRealtime() - timer.elapsedMs
    views.setChronometer(R.id.widget_timer_clock, base, null, timer.running)
    return views
}

/** One widget button, before its action is turned into a Glance clickable. */
private data class ButtonSpec(
    val label: String,
    val icon: Int,
    val color: WidgetColor,
    val action: Action?,
)

/** Feed buttons for the current feeding method, with the running one gold. */
private fun feedButtons(context: Context, state: WidgetState): List<ButtonSpec> =
    when (state.feedingMethod) {
        "bottle" -> listOf(
            feedButton(
                context,
                state,
                label = "Bottle",
                icon = R.drawable.ic_widget_bottle,
                kind = WidgetActions.BOTTLE,
                action = WidgetActions.BOTTLE,
            ),
        )
        "solids" -> listOf(
            feedButton(
                context,
                state,
                label = "Solids",
                icon = R.drawable.ic_widget_solids,
                kind = WidgetActions.SOLIDS,
                action = WidgetActions.SOLIDS,
            ),
        )
        else -> listOf(
            feedButton(
                context,
                state,
                label = "Left",
                icon = R.drawable.ic_widget_breast_left,
                kind = WidgetActions.BREAST_LEFT,
                action = WidgetActions.BREAST_LEFT,
            ),
            feedButton(
                context,
                state,
                label = "Right",
                icon = R.drawable.ic_widget_breast_right,
                kind = WidgetActions.BREAST_RIGHT,
                action = WidgetActions.BREAST_RIGHT,
            ),
        )
    }

/** One feed button: active gold, blocked grey while another feed runs. */
private fun feedButton(
    context: Context,
    state: WidgetState,
    label: String,
    icon: Int,
    kind: String,
    action: String,
): ButtonSpec {
    val running = state.isFeedRunning(kind)
    val blocked = state.runningFeedKind != null && !running
    return ButtonSpec(
        label = label,
        icon = icon,
        color = when {
            running -> feedActive
            blocked -> idle
            else -> feed
        },
        action = if (blocked) null else logAction(context, action),
    )
}

@OptIn(ExperimentalGlanceRemoteViewsApi::class)
@Composable
private fun WidgetContent(context: Context, state: WidgetState) {
    val timer = currentTimer(state)
    Column(
        modifier = GlanceModifier
            .fillMaxWidth()
            .background(bg)
            .padding(8.dp)
            // Anywhere that is not a button opens the app, with no action.
            .clickable(actionStartActivity(Intent(context, MainActivity::class.java))),
    ) {
        Row(
            modifier = GlanceModifier.fillMaxWidth().padding(bottom = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Image(
                provider = ImageProvider(R.drawable.ic_widget_logo),
                contentDescription = null, // the title beside it says it
                modifier = GlanceModifier.size(24.dp),
            )
            Spacer(GlanceModifier.width(8.dp))
            Text("Little Log", style = titleStyle)
            if (timer != null) {
                Spacer(GlanceModifier.width(14.dp))
                Text(timer.label, style = timerLabelStyle)
                Spacer(GlanceModifier.width(6.dp))
                AndroidRemoteViews(remoteViews = timerRemoteViews(context, timer))
            }
        }
        // Equal weights keep the buttons the same width; the spacers are the
        // only gap, so there is no extra space before the first or after the last.
        val buttons = feedButtons(context, state) + listOf(
            ButtonSpec(
                label = "Diaper",
                icon = R.drawable.ic_widget_pee,
                color = diaper,
                action = openSheet(context, WidgetActions.DIAPER),
            ),
            // Only one of these applies at a time; the other stays visible but
            // inert, so the row never jumps around as sleep starts and ends.
            ButtonSpec(
                label = "Sleep",
                icon = R.drawable.ic_widget_sleep,
                color = sleepTint,
                action = if (state.isSleeping) null else logAction(context, WidgetActions.SLEEP),
            ),
            ButtonSpec(
                label = "Wake Up",
                icon = R.drawable.ic_widget_wake,
                color = wake,
                action = if (state.isSleeping) logAction(context, WidgetActions.WAKE_UP) else null,
            ),
        )
        val compact = buttons.size > 4
        Row(GlanceModifier.fillMaxWidth()) {
            buttons.forEachIndexed { index, spec ->
                if (index > 0) Spacer(GlanceModifier.width(8.dp))
                button(
                    label = spec.label,
                    icon = spec.icon,
                    color = spec.color,
                    action = spec.action,
                    compact = compact,
                )
            }
        }
    }
}

/** Open the app on one of its sheets. */
private fun openSheet(context: Context, action: String) =
    actionStartActivity(
        Intent(context, MainActivity::class.java)
            .putExtra(WidgetActions.KEY, action),
    )

/**
 * Apply a one-tap action in the background and redraw the widget.
 *
 * This is an explicit broadcast, the same mechanism the feed notification's
 * Stop action uses, rather than Glance's `actionRunCallback`.
 */
private fun logAction(context: Context, action: String) =
    actionSendBroadcast(
        Intent(context, WidgetActionReceiver::class.java)
            .putExtra(WidgetActions.KEY, action),
    )

/**
 * One action: the app's icon over its label, in a tappable card filled with its
 * category colour. A null [action] draws the card as unavailable.
 */
@Composable
private fun RowScope.button(
    label: String,
    icon: Int,
    color: WidgetColor,
    action: Action?,
    compact: Boolean = false,
) {
    val base = GlanceModifier
        .defaultWeight()
        .background(if (action == null) idle else color)
        // After the background, so the colour is what gets rounded.
        .cornerRadius(20.dp)
        .padding(horizontal = if (compact) 2.dp else 4.dp, vertical = 14.dp)

    Box(
        modifier = if (action == null) base else base.clickable(action),
        contentAlignment = Alignment.Center,
    ) {
        Column(
            modifier = GlanceModifier.fillMaxWidth(),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Image(
                provider = ImageProvider(icon),
                contentDescription = null, // the label below says it
                modifier = GlanceModifier.size(if (compact) 28.dp else 32.dp),
                colorFilter = ColorFilter.tint(onTint),
            )
            Spacer(GlanceModifier.height(6.dp))
            Text(label, style = if (compact) compactButtonStyle else buttonStyle)
        }
    }
}
