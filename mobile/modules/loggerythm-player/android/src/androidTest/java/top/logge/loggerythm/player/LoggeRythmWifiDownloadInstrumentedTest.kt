package top.logge.loggerythm.player

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.work.WorkManager
import java.io.File
import java.util.concurrent.TimeUnit
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class LoggeRythmWifiDownloadInstrumentedTest {
  @Test fun encryptedSnapshotIsDurableUniqueAndRemovedOnSignOut() {
    val context = InstrumentationRegistry.getInstrumentation().targetContext.applicationContext
    assertNotEquals("top.logge.loggerythm", context.packageName)
    val directory = File(context.noBackupFilesDir, WifiDownloadQueue.TAG)
    val snapshot = (1..174).joinToString(prefix = "[", postfix = "]") {
      """{"id":"$it","title":"Private playlist title for Wi-Fi test $it, long enough to exceed the WorkManager data limit"}"""
    }
    val manager = WorkManager.getInstance(context)
    try {
      repeat(2) { WifiDownloadQueue.enqueue(context, snapshot) }
      val file = requireNotNull(directory.listFiles()).single()
      assertFalse(file.readText().contains("Private playlist title"))
      assertEquals(snapshot, WifiDownloadQueue.read(context, file.name))
      val jobs = manager.getWorkInfosByTag(WifiDownloadQueue.TAG).get(10, TimeUnit.SECONDS)
      assertEquals(1, jobs.count { !it.state.isFinished })
    } finally {
      WifiDownloadQueue.clear(context)
    }
    assertFalse(directory.exists())
    val remaining = manager.getWorkInfosByTag(WifiDownloadQueue.TAG).get(10, TimeUnit.SECONDS)
    assertTrue(remaining.all { it.state.isFinished })
  }

  /** Run only on a disposable emulator. The host enables Wi-Fi once the job is queued. */
  @Test fun reconnectDispatchesWithoutOpeningTheApp() {
    org.junit.Assume.assumeTrue(InstrumentationRegistry.getArguments().getString("wifiTransition") == "true")
    val context = InstrumentationRegistry.getInstrumentation().targetContext.applicationContext
    assertNotEquals("top.logge.loggerythm", context.packageName)
    val manager = WorkManager.getInstance(context)
    fun attempts() = manager.getWorkInfosByTag(WifiDownloadQueue.TAG).get(10, TimeUnit.SECONDS)
      .single { !it.state.isFinished }.runAttemptCount
    try {
      WifiDownloadQueue.enqueue(context, """{"kind":"playlist","id":8,"scope":"test"}""")
      Thread.sleep(1500)
      assertEquals(0, attempts())
      android.util.Log.i("WifiDownloadTest", "Waiting for emulator Wi-Fi")
      val deadline = android.os.SystemClock.elapsedRealtime() + 45000
      while (attempts() == 0 && android.os.SystemClock.elapsedRealtime() < deadline) Thread.sleep(250)
      // The test APK has no ReactApplication. The native worker must run and retain the job for retry.
      assertTrue(attempts() > 0)
    } finally {
      WifiDownloadQueue.clear(context)
    }
  }
}
