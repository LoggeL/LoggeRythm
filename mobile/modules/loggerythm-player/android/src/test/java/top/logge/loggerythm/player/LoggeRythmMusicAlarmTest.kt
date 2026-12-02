package top.logge.loggerythm.player

import java.util.Calendar
import java.util.TimeZone
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class LoggeRythmMusicAlarmTest {
  private val zone: TimeZone = TimeZone.getTimeZone("Europe/Berlin")

  private fun at(year: Int, month: Int, day: Int, hour: Int, minute: Int): Long =
    Calendar.getInstance(zone).apply {
      clear()
      set(year, month - 1, day, hour, minute, 0)
    }.timeInMillis

  private fun config(weekdays: Set<Int> = emptySet(), hour: Int = 7, minute: Int = 0) = LoggeRythmAlarmConfig(
    hour = hour,
    minute = minute,
    weekdays = weekdays,
    sourceId = "library:liked",
    sourceTitle = "Lieblingstitel",
    offlineFallback = false,
  )

  @Test
  fun oneShotRingsTodayOrTomorrow() {
    // Wednesday 2026-12-02
    assertEquals(at(2026, 12, 2, 7, 0), LoggeRythmAlarmSchedule.nextTriggerMs(config(), at(2026, 12, 2, 6, 0), zone))
    assertEquals(at(2026, 12, 3, 7, 0), LoggeRythmAlarmSchedule.nextTriggerMs(config(), at(2026, 12, 2, 7, 0), zone))
  }

  @Test
  fun repeatSkipsToTheNextSelectedWeekday() {
    // Friday 08:00, alarm Mon+Wed 07:00 -> Monday 2026-12-07
    val trigger = LoggeRythmAlarmSchedule.nextTriggerMs(config(setOf(1, 3)), at(2026, 12, 4, 8, 0), zone)
    assertEquals(at(2026, 12, 7, 7, 0), trigger)
  }

  @Test
  fun keepsWallClockAcrossDst() {
    // Sunday 2027-03-28 is the spring-forward day in Berlin; the alarm still rings at 07:00 local.
    val trigger = LoggeRythmAlarmSchedule.nextTriggerMs(config(setOf(7)), at(2027, 3, 27, 9, 0), zone)
    assertEquals(at(2027, 3, 28, 7, 0), trigger)
  }

  @Test
  fun parseRoundTripsAndRejectsUnknownSources() {
    val original = config(setOf(1, 5), hour = 6, minute = 30)
    assertEquals(original, LoggeRythmAlarmConfig.parse(original.toJson().toString()))
    assertThrows(IllegalArgumentException::class.java) {
      LoggeRythmAlarmConfig.parse(original.toJson().put("sourceId", "https://example.com/a.mp3").toString())
    }
    assertThrows(IllegalArgumentException::class.java) {
      LoggeRythmAlarmConfig.parse(original.toJson().put("extra", 1).toString())
    }
  }

  @Test
  fun fadeInRisesMonotonicallyToFullVolume() {
    val gains = (0..10).map { LoggeRythmAlarmSchedule.fadeInGain(it / 10.0) }
    assertEquals(LoggeRythmAlarmSchedule.FADE_FLOOR, gains.first(), 1e-6f)
    assertEquals(1f, gains.last(), 1e-6f)
    assertTrue(gains.zipWithNext().all { (a, b) -> b > a })
  }

  @Test
  fun quietMusicVolumeIsRaisedToTheFloorOnly() {
    // 15 steps (typical STREAM_MUSIC max): floor = ceil(15 * 0.4) = 6
    assertEquals(6, LoggeRythmAlarmSchedule.raisedMusicVolume(0, 15))
    assertEquals(6, LoggeRythmAlarmSchedule.raisedMusicVolume(5, 15))
    assertEquals(null, LoggeRythmAlarmSchedule.raisedMusicVolume(6, 15))
    assertEquals(null, LoggeRythmAlarmSchedule.raisedMusicVolume(15, 15))
    assertEquals(1, LoggeRythmAlarmSchedule.raisedMusicVolume(0, 1))
    assertThrows(IllegalArgumentException::class.java) { LoggeRythmAlarmSchedule.raisedMusicVolume(16, 15) }
    assertThrows(IllegalArgumentException::class.java) { LoggeRythmAlarmSchedule.raisedMusicVolume(0, 0) }
  }

  @Test
  fun isoWeekdayMapsCalendarDays() {
    assertEquals(7, LoggeRythmAlarmSchedule.isoWeekday(Calendar.SUNDAY))
    assertEquals(1, LoggeRythmAlarmSchedule.isoWeekday(Calendar.MONDAY))
    assertEquals(6, LoggeRythmAlarmSchedule.isoWeekday(Calendar.SATURDAY))
  }
}
