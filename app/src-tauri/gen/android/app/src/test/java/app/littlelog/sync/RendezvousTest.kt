package app.littlelog.sync

import org.junit.Assert.assertEquals
import org.junit.Test
import java.util.concurrent.TimeUnit

/**
 * The rendezvous arithmetic, without an emulator.
 *
 * Both phones derive the slot from their own UTC wall clock; these tests pin
 * the properties that makes the meeting work: alignment, the Doze floor, and
 * the fact that the presets' slots are subsets of each other.
 */
class RendezvousTest {
    private val minute = TimeUnit.MINUTES.toMillis(1)

    @Test
    fun slots_are_aligned_to_the_epoch_and_strictly_in_the_future() {
        assertEquals(15 * minute, Rendezvous.nextSlot(0, 15))
        assertEquals(15 * minute, Rendezvous.nextSlot(1, 15))
        assertEquals(15 * minute, Rendezvous.nextSlot(14 * minute + 59_999, 15))
        assertEquals(30 * minute, Rendezvous.nextSlot(15 * minute, 15))
    }

    @Test
    fun the_interval_floor_is_nine_minutes() {
        assertEquals(9 * minute, Rendezvous.nextSlot(0, 1))
        assertEquals(9 * minute, Rendezvous.nextSlot(0, -4))
    }

    @Test
    fun two_phones_with_the_same_clock_pick_the_same_slot() {
        val now = 1_766_000_123_456L
        for (minutes in listOf(15, 30, 60)) {
            assertEquals(
                Rendezvous.nextSlot(now, minutes),
                Rendezvous.nextSlot(now, minutes),
            )
        }
    }

    @Test
    fun enabling_across_a_boundary_can_start_one_slot_apart_then_realigns() {
        val boundary = 15 * minute

        // One phone enables a millisecond before the boundary and arms it; the
        // other enables exactly on the boundary and arms the slot after. They
        // are one interval apart, not on the same grid.
        assertEquals(boundary, Rendezvous.nextSlot(boundary - 1, 15))
        assertEquals(2 * boundary, Rendezvous.nextSlot(boundary, 15))

        // Once the first one fires at the boundary, both compute the same next
        // slot. That is the re-alignment the proof relies on.
        assertEquals(2 * boundary, Rendezvous.nextSlot(boundary + 1, 15))
        assertEquals(2 * boundary, Rendezvous.nextSlot(boundary + 30_000, 15))
    }

    @Test
    fun the_presets_share_slots_instead_of_drifting_apart() {
        val now = 1_766_000_123_456L
        val fifteen = Rendezvous.nextSlot(now, 15)
        val thirty = Rendezvous.nextSlot(now, 30)
        val sixty = Rendezvous.nextSlot(now, 60)

        assertEquals(0L, fifteen % (15 * minute))
        assertEquals(0L, thirty % (30 * minute))
        assertEquals(0L, sixty % (60 * minute))

        // The slower phone's slots are a subset of the faster phone's, so two
        // different presets still meet at the slower one's slot.
        assertEquals(0L, thirty % (15 * minute))
        assertEquals(0L, sixty % (15 * minute))
        assertEquals(0L, sixty % (30 * minute))
    }
}
