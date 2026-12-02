package top.logge.loggerythm.player

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class LoggeRythmDjTransitionTest {
  @Test
  fun streamRefParsesApiStreamsOnly() {
    assertEquals(
      // no quality parameter: the server streams the account's preferred quality
      LoggeRythmDjStreamRef("https://music.example", "123", null),
      LoggeRythmDjStreamRef.parse("https://music.example/api/tracks/123/stream"),
    )
    assertEquals(
      LoggeRythmDjStreamRef("https://music.example:8443", "9", "lossless"),
      LoggeRythmDjStreamRef.parse("https://music.example:8443/api/tracks/9/stream?quality=lossless"),
    )
    assertNull(LoggeRythmDjStreamRef.parse("file:///data/user/0/app/files/downloads/123.mp3"))
    assertNull(LoggeRythmDjStreamRef.parse("http://music.example/api/tracks/123/stream"))
    assertNull(LoggeRythmDjStreamRef.parse("https://music.example/api/tracks/abc/stream"))
    assertNull(LoggeRythmDjStreamRef.parse("https://music.example/api/tracks/1/stream?quality=ultra"))
    assertNull(LoggeRythmDjStreamRef.parse(null))
  }

  private val clipJson = """
    {"id":"0123456789abcdef0123456789abcdef","render_version":1,"duration_s":27.195,
     "a_start_s":118.741,"b_offset_s":14.526,"cue_s":8.0,"deck_start_s":1.0,"join_in_s":6.32,
     "primary_seek_s":6.62,"mix_start_s":8.02,"bass_swap_s":15.52,"mix_end_s":23.02,
     "join_out_s":24.19,"a_speed":1.024,"limiter_reduction_db":2.8,
     "a_start_skip_s":0.025057,"b_start_skip_s":0.0,"a_mime":"audio/mpeg","b_mime":"audio/mpeg",
     "sample_rate":44100,"a_sample_rate":44100,"b_sample_rate":44100}
  """.trimIndent()

  @Test
  fun parsesEveryPlanKind() {
    assertEquals(
      LoggeRythmDjPlanResponse.Pending("ANALYSING", 5_000L),
      LoggeRythmDjPlanResponse.parse("""{"status":"pending","reason":"ANALYSING","retry_after_s":5}"""),
    )
    assertEquals(
      LoggeRythmDjPlanResponse.Crossfade("TEMPO_GAP", "A would need 1.2x"),
      LoggeRythmDjPlanResponse.parse(
        """{"status":"ready","kind":"crossfade","reason":"TEMPO_GAP","detail":"A would need 1.2x"}""",
      ),
    )
    val beat = LoggeRythmDjPlanResponse.parse(
      """{"status":"ready","kind":"beatmatch","reason":"OK","detail":"8 bars","clip":$clipJson}""",
    ) as LoggeRythmDjPlanResponse.Beatmatch
    assertEquals(118.741, beat.clip.aStartS, 0.0)
    assertEquals(14.526, beat.clip.bOffsetS, 0.0)
    assertEquals(44_100, beat.clip.sampleRate)
    assertEquals(44_100, beat.clip.aSampleRate)
    assertEquals(44_100, beat.clip.bSampleRate)
  }

  @Test
  fun clipRateFieldsAreRequired() {
    // an old server (render v2) sends no rate fields: the plan is invalid, not a guessed 44.1 kHz
    for (field in listOf("sample_rate", "a_sample_rate", "b_sample_rate")) {
      val json = clipJson.replace(Regex(""",\s*"$field":44100"""), "")
      check(!json.contains("\"$field\"")) { "fixture still has $field" }
      val missing = assertThrows(IllegalStateException::class.java) {
        LoggeRythmDjPlanResponse.parse("""{"status":"ready","kind":"beatmatch","reason":"OK","clip":$json}""")
      }
      assertTrue(missing.message, missing.message!!.startsWith("dj-plan-field-invalid"))
      assertTrue(missing.message, missing.message!!.contains(field))
    }
    val zero = assertThrows(IllegalArgumentException::class.java) {
      LoggeRythmDjPlanResponse.parse(
        """{"status":"ready","kind":"beatmatch","reason":"OK","clip":${clipJson.replace("\"b_sample_rate\":44100", "\"b_sample_rate\":0")}}""",
      )
    }
    assertTrue(zero.message, zero.message!!.startsWith("dj-clip-sample-rate"))
    // unequal rates parse: the run declines them loudly at arm (dj-rate-mismatch)
    val mixed = LoggeRythmDjPlanResponse.parse(
      """{"status":"ready","kind":"beatmatch","reason":"OK","clip":${clipJson.replace("\"a_sample_rate\":44100", "\"a_sample_rate\":48000")}}""",
    ) as LoggeRythmDjPlanResponse.Beatmatch
    assertEquals(48_000, mixed.clip.aSampleRate)
  }

  @Test
  fun rejectsMalformedPlansLoudly() {
    val missing = assertThrows(IllegalStateException::class.java) {
      LoggeRythmDjPlanResponse.parse("""{"status":"ready","kind":"beatmatch","reason":"OK"}""")
    }
    assertTrue(missing.message!!.startsWith("dj-plan-field-invalid"))
    assertThrows(IllegalStateException::class.java) {
      LoggeRythmDjPlanResponse.parse("""{"status":"later"}""")
    }
    assertThrows(IllegalArgumentException::class.java) {
      LoggeRythmDjPlanResponse.parse(
        """{"status":"ready","kind":"beatmatch","reason":"OK","clip":${clipJson.replace("\"join_in_s\":6.32", "\"join_in_s\":0.5")}}""",
      )
    }
  }

  @Test
  fun skewFramesMapsPlayerSamplesOntoFfmpeg() {
    val d = 576
    val tagged = (d + 529) / 44_100.0 // ffprobe start_time of a LAME-tagged MP3
    // trimmed (prepare, item change, cross-item seek): both drop D + 529 -> no skew
    assertEquals(0L, LoggeRythmDjDecoderOffset.skewFrames("audio/mpeg", 44_100, d, trimmed = true, startSkipS = tagged))
    // after a seek within the item the encoder delay is no longer trimmed: the player is D ahead
    assertEquals(-d.toLong(), LoggeRythmDjDecoderOffset.skewFrames("audio/mpeg", 44_100, d, trimmed = false, startSkipS = tagged))
    // untagged MP3: ffmpeg keeps the decoder delay, the player drops it
    assertEquals(529L, LoggeRythmDjDecoderOffset.skewFrames("audio/mpeg", 44_100, 0, trimmed = true, startSkipS = 0.0))
    assertEquals(529L, LoggeRythmDjDecoderOffset.skewFrames("audio/mpeg", 44_100, 0, trimmed = false, startSkipS = 0.0))
    assertEquals(0L, LoggeRythmDjDecoderOffset.skewFrames("audio/flac", 44_100, 0, trimmed = false, startSkipS = 0.0))
    assertEquals(0L, LoggeRythmDjDecoderOffset.skewFrames("audio/flac", 48_000, 0, trimmed = true, startSkipS = 0.0))
    // the server writes start_time rounded to 6 decimals; the skew rounds it back to the sample
    val tagged48 = Math.round((1105 + 529) / 48_000.0 * 1e6) / 1e6
    assertEquals(0L, LoggeRythmDjDecoderOffset.skewFrames("audio/mpeg", 48_000, 1105, trimmed = true, startSkipS = tagged48))
    assertEquals(-1105L, LoggeRythmDjDecoderOffset.skewFrames("audio/mpeg", 48_000, 1105, trimmed = false, startSkipS = tagged48))

    val opus = assertThrows(IllegalArgumentException::class.java) {
      LoggeRythmDjDecoderOffset.skewFrames("audio/opus", 48_000, 0, trimmed = true, startSkipS = 0.0)
    }
    assertEquals("dj-offset-unsupported-mime:audio/opus", opus.message)
    assertThrows(IllegalArgumentException::class.java) {
      LoggeRythmDjDecoderOffset.skewFrames("audio/mpeg", 0, 0, trimmed = true, startSkipS = 0.0)
    }
    // Format.NO_VALUE must be mapped to 0 by the caller, never used as a delay of -1
    assertThrows(IllegalArgumentException::class.java) {
      LoggeRythmDjDecoderOffset.skewFrames("audio/mpeg", 44_100, -1, trimmed = true, startSkipS = 0.0)
    }

    val timing = LoggeRythmDjSourceTiming.of("audio/mpeg", 44_100, d, trimmed = false, decoder = "c2.android.mp3.decoder", startSkipS = tagged)
    assertEquals(-d.toLong(), timing.skewFrames)
    assertThrows(IllegalArgumentException::class.java) {
      LoggeRythmDjSourceTiming.of("audio/flac", 44_100, 0, trimmed = true, decoder = " ", startSkipS = 0.0)
    }
  }

  /** The §10.4 fixture timeline (seconds), sample-exact at every rate used here. */
  private fun clip(
    sampleRate: Int = 44_100,
    aStartS: Double = 10.0,
    bOffsetS: Double = -7.0,
    deckStartS: Double = 1.0,
    joinInS: Double = 6.2,
    primarySeekS: Double = 7.5,
    mixStartS: Double = 7.5,
    cueS: Double = 8.0,
    mixEndS: Double = 12.0,
    joinOutS: Double = 13.3,
    durationS: Double = 16.3,
    bMime: String = "audio/flac",
    bStartSkipS: Double = 0.0,
  ) = LoggeRythmDjClip(
    id = "0123456789abcdef0123456789abcdef",
    durationS = durationS,
    aStartS = aStartS,
    bOffsetS = bOffsetS,
    cueS = cueS,
    deckStartS = deckStartS,
    joinInS = joinInS,
    primarySeekS = primarySeekS,
    mixStartS = mixStartS,
    mixEndS = mixEndS,
    joinOutS = joinOutS,
    aSpeed = 0.97,
    aStartSkipS = 0.0,
    bStartSkipS = bStartSkipS,
    aMime = "audio/mpeg",
    bMime = bMime,
    sampleRate = sampleRate,
    aSampleRate = sampleRate,
    bSampleRate = sampleRate,
  )

  @Test
  fun timelineRoundsToFramesExactly() {
    val t = LoggeRythmDjTimeline.of(clip(), joinRampMs = 150)
    assertEquals(44_100, t.sampleRate)
    assertEquals(441_000L, t.aStart)
    assertEquals(-308_700L, t.bOffset)
    assertEquals(44_100L, t.deckStart)
    assertEquals(273_420L, t.joinIn)
    assertEquals(352_800L, t.cue)
    assertEquals(330_750L, t.primarySeek)
    assertEquals(330_750L, t.mixStart)
    assertEquals(529_200L, t.mixEnd)
    assertEquals(586_530L, t.joinOut)
    assertEquals(718_830L, t.duration)
    assertEquals(6_615L, t.joinRamp)
    assertEquals(6_615L, t.frames(150))
    // aOnlyEnd = min(cue - 250 ms, mixStart): here the mix starts first
    assertEquals(330_750L, t.aOnlyEnd)
    assertEquals(330_750L - 6_615L, t.latestJoinIn)
    assertEquals(718_830L - 26_460L - 6_615L, t.latestJoinOut)
    assertEquals(0L, t.bSkewEstimate) // FLAC B
    assertEquals("0123456789abcdef0123456789abcdef", t.clipId)

    // the cue 250 ms margin wins when the mix starts after it
    val late = LoggeRythmDjTimeline.of(clip(mixStartS = 8.5, primarySeekS = 8.0), joinRampMs = 150)
    assertEquals(352_800L - 11_025L, late.aOnlyEnd)
    assertEquals(352_800L - 11_025L - 6_615L, late.latestJoinIn)

    // the same clip at 8 kHz (the handoff tests' rate)
    val slow = LoggeRythmDjTimeline.of(clip(sampleRate = 8_000), joinRampMs = 150)
    assertEquals(80_000L, slow.aStart)
    assertEquals(-56_000L, slow.bOffset)
    assertEquals(49_600L, slow.joinIn)
    assertEquals(1_200L, slow.joinRamp)
    assertEquals(60_000L - 1_200L, slow.latestJoinIn)
    assertEquals(130_400L - 4_800L - 1_200L, slow.latestJoinOut)

    // B's seek-target skew estimate: tagged MP3 -> D estimated from the start skip -> 0; untagged -> 529
    val taggedB = LoggeRythmDjTimeline.of(clip(bMime = "audio/mpeg", bStartSkipS = Math.round(1105e6 / 44_100) / 1e6), 150)
    assertEquals(0L, taggedB.bSkewEstimate)
    assertEquals(529L, LoggeRythmDjTimeline.of(clip(bMime = "audio/mpeg"), 150).bSkewEstimate)

    // a_start_s is written as round(sample / 44100, 6): the frame comes back exactly
    for (n in 0 until 10_000) {
      val sample = n * 2_647L + 13 // up to ~10 min into A
      val seconds = java.math.BigDecimal(sample / 44_100.0).setScale(6, java.math.RoundingMode.HALF_EVEN).toDouble()
      assertEquals("sample $sample as $seconds s", sample, LoggeRythmDjTimeline.of(clip(aStartS = seconds), 150).aStart)
    }
  }

  @Test
  fun timelineRejects() {
    fun whatOf(c: LoggeRythmDjClip): String {
      val invalid = assertThrows(LoggeRythmDjTimeline.Invalid::class.java) { LoggeRythmDjTimeline.of(c, 150) }
      assertTrue(invalid.message, invalid.message!!.startsWith("dj-clip-timeline-invalid: ${invalid.what} ("))
      return invalid.what
    }
    val whats = listOf(
      // the join-in ramp would still run when the primary seeks away (6.2 + 0.15 > 6.3)
      "primary-seek-inside-join-in" to clip(primarySeekS = 6.3),
      // join-in later than aOnlyEnd - ramp = 7.35 s
      "join-in-after-latest" to clip(joinInS = 7.4),
      // 10.00001 s = 441000.441 samples
      "a-start-not-a-sample" to clip(aStartS = 10.00001),
      // mix_end + W + 2M = 12.35 s > join_out
      "pure-b-window-too-short" to clip(joinOutS = 12.3),
      // join_out later than duration - 600 ms - ramp = 15.55 s
      "join-out-after-latest" to clip(joinOutS = 15.6),
      // deck_start + W + 2M = 7.55 s >= aOnlyEnd 7.5 s
      "pure-a-window-too-short" to clip(deckStartS = 7.2, joinInS = 7.3),
    )
    for ((expected, c) in whats) assertEquals(expected, whatOf(c))
    assertEquals(whats.size, whats.map { it.first }.toSet().size)
    assertThrows(IllegalArgumentException::class.java) { LoggeRythmDjTimeline.of(clip(), joinRampMs = 0) }
  }

  @Test
  fun m0RecoversTheSampleOfAFloorPinnedPts() {
    val streamOffsetUs = 1_000_000_000_000L // Media3's renderer offset
    for (rate in listOf(44_100, 48_000)) {
      val samples = (-60_000L..60_000L step 7L) + listOf(-1L, 0L, 1L, 26_460_000L, 31_752_017L, -2_000_003L)
      for (n in samples) {
        // The sink pins media sample n to floor(n * 1e6 / rate) us; frame k sits floor(k * 1e6 / rate) after frame 0.
        val frame0Us = streamOffsetUs + Math.floorDiv(n * 1_000_000L, rate.toLong())
        for (anchor in listOf(0L, 1L, 441L, 123_457L)) {
          val anchorUs = frame0Us + LoggeRythmSegmentMediaMap.framesToUs(anchor, rate)
          for (jitterUs in listOf(-1L, 0L, 1L)) { // a re-anchor may move the base by 1 us
            val mapping = LoggeRythmSegmentMediaMap.Mapping(7, rate, anchor, anchorUs + jitterUs, streamOffsetUs, exact = true)
            val m0 = LoggeRythmDjTimeline.m0(mapping)
            if (m0 != n) throw AssertionError("rate $rate sample $n anchor $anchor jitter $jitterUs: m0 $m0")
          }
        }
      }
    }
    val inexact = LoggeRythmSegmentMediaMap.Mapping(7, 44_100, 0L, 0L, 0L, exact = false)
    assertThrows(IllegalStateException::class.java) { LoggeRythmDjTimeline.m0(inexact) }
  }
}
