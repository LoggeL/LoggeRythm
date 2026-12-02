package top.logge.loggerythm.player

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class LoggeRythmLoudnessNormalizationTest {
  @Test
  fun extractsBoundedLinearGainFromQueueExtras() {
    assertEquals(
      0.5f,
      LoggeRythmLoudnessNormalization.gainLinearFromExtras(
        """{"loudnessNormalization":{"gainLinear":0.5,"gainDb":-6}}""",
      ),
      0.000001f,
    )
  }

  @Test
  fun defaultsToNeutralForMissingMalformedOrBoostingMetadata() {
    assertEquals(1f, LoggeRythmLoudnessNormalization.gainLinearFromExtras("{}"), 0f)
    assertEquals(1f, LoggeRythmLoudnessNormalization.gainLinearFromExtras("not-json"), 0f)
    assertEquals(
      1f,
      LoggeRythmLoudnessNormalization.gainLinearFromExtras(
        """{"loudnessNormalization":{"gainLinear":2}}""",
      ),
      0f,
    )
  }

  @Test
  fun trustsTrackLoudnessOnlyWhenGainFollowsTheServerRule() {
    assertEquals(-14.0, LoggeRythmLoudnessNormalization.TARGET_LUFS, 0.0)
    assertEquals(0.05, LoggeRythmLoudnessNormalization.TRUST_TOLERANCE_DB, 0.0)
    assertTrue(LoggeRythmLoudnessNormalization.isTrustedTrackLoudness(-5.9, -8.1))
    assertTrue(LoggeRythmLoudnessNormalization.isTrustedTrackLoudness(0.5, -14.5))
    assertTrue(LoggeRythmLoudnessNormalization.isTrustedTrackLoudness(-5.86, -8.1))
    assertFalse(LoggeRythmLoudnessNormalization.isTrustedTrackLoudness(-5.8, -8.1))
    // Raw Deezer GAIN persisted as a gain before the fix: no LUFS, or a LUFS it does not match.
    assertFalse(LoggeRythmLoudnessNormalization.isTrustedTrackLoudness(-8.1, null))
    assertFalse(LoggeRythmLoudnessNormalization.isTrustedTrackLoudness(-8.1, -8.1))
    assertFalse(LoggeRythmLoudnessNormalization.isTrustedTrackLoudness(null, -8.1))
    assertFalse(LoggeRythmLoudnessNormalization.isTrustedTrackLoudness(Double.NaN, -8.1))
  }

  @Test
  fun neutralBlockAppliesNoTrackGain() {
    val extras = JSONObject()
      .put("loudnessNormalization", LoggeRythmLoudnessNormalization.neutralNormalizationJson())
      .toString()
    assertEquals(1f, LoggeRythmLoudnessNormalization.gainLinearFromExtras(extras), 0f)
    val plan = LoggeRythmLoudnessNormalization.computePlan(extras)
    assertEquals(1f, plan.volumeScale, 0f)
    assertEquals(0, plan.boostMillibels)
  }
}
