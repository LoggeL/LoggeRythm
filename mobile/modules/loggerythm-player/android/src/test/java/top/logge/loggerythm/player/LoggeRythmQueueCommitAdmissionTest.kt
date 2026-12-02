package top.logge.loggerythm.player

import java.util.concurrent.ExecutionException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertSame
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class LoggeRythmQueueCommitAdmissionTest {
  /** Deterministic stand-in for the main looper: tasks run only when the clock is advanced. */
  private class FakeMainLoop {
    var nowMs = 0L
    private val tasks = mutableListOf<Pair<Long, () -> Unit>>()

    fun postDelayed(delayMs: Long, task: () -> Unit) {
      tasks += (nowMs + delayMs) to task
    }

    fun pendingTasks(): Int = tasks.size

    fun advanceBy(ms: Long) {
      val target = nowMs + ms
      while (true) {
        val next = tasks.filter { it.first <= target }.minByOrNull { it.first } ?: break
        tasks.remove(next)
        nowMs = next.first
        next.second()
      }
      nowMs = target
    }
  }

  private class Timeout : RuntimeException("playback-event-queue-commit-active")

  private val loop = FakeMainLoop()
  private var blocked = false
  private val events = mutableListOf<String>()
  private val admission = LoggeRythmQueueCommitAdmission(
    isBlocked = { blocked },
    postDelayed = loop::postDelayed,
    nowMs = { loop.nowMs },
    timeoutError = ::Timeout,
    timeoutMs = 1_000L,
    pollIntervalMs = 20L,
  )

  private fun request(name: String) {
    admission.runWhenAdmitted(
      onAdmitted = { events += "admit:$name:blocked=$blocked" },
      onRejected = { error -> events += "reject:$name:${error.javaClass.simpleName}" },
    )
  }

  @Test
  fun openGateAdmitsSynchronouslyWithoutScheduling() {
    request("a")

    assertEquals(listOf("admit:a:blocked=false"), events)
    assertEquals(0, loop.pendingTasks())
  }

  @Test
  fun commandDuringAnActiveCommitWaitsInsteadOfFailing() {
    // The voice flake: a PLAY-event journal commit is in flight when "queue next" arrives.
    blocked = true
    request("queue-next")
    assertTrue(events.isEmpty())

    loop.advanceBy(300L)
    assertTrue(events.isEmpty())

    blocked = false
    loop.advanceBy(20L)
    assertEquals(listOf("admit:queue-next:blocked=false"), events)
    assertEquals(0, admission.pendingCount())
    assertEquals(0, loop.pendingTasks())
  }

  @Test
  fun waitersAreAdmittedInArrivalOrderEvenWhenTheGateOpensBetweenThem() {
    blocked = true
    request("first")
    blocked = false
    // The gate is open again, but "second" must not overtake the still-waiting "first".
    request("second")
    assertTrue(events.isEmpty())

    loop.advanceBy(20L)
    assertEquals(listOf("admit:first:blocked=false", "admit:second:blocked=false"), events)
  }

  @Test
  fun anAdmittedCommandThatStartsACommitHoldsTheNextWaiterBack() {
    blocked = true
    admission.runWhenAdmitted(
      onAdmitted = {
        events += "admit:first"
        blocked = true
      },
      onRejected = { events += "reject:first" },
    )
    request("second")
    blocked = false

    loop.advanceBy(20L)
    assertEquals(listOf("admit:first"), events)

    blocked = false
    loop.advanceBy(20L)
    assertEquals(listOf("admit:first", "admit:second:blocked=false"), events)
  }

  @Test
  fun aCommitThatOutlastsTheBoundFailsLoudlyAndNeverAdmitsLate() {
    blocked = true
    request("stuck")

    loop.advanceBy(999L)
    assertTrue(events.isEmpty())
    loop.advanceBy(21L)
    assertEquals(listOf("reject:stuck:Timeout"), events)
    assertEquals(0, loop.pendingTasks())

    blocked = false
    loop.advanceBy(1_000L)
    assertEquals(listOf("reject:stuck:Timeout"), events)
  }

  @Test
  fun closeRejectsPendingAndLaterRequestsWithTheGivenError() {
    blocked = true
    request("pending")
    val destroyed = IllegalStateException("voice-service-destroyed")
    val rejected = mutableListOf<Throwable>()
    admission.runWhenAdmitted(onAdmitted = { events += "admit:x" }, onRejected = { rejected += it })

    admission.close(destroyed)
    blocked = false
    loop.advanceBy(100L)
    admission.runWhenAdmitted(onAdmitted = { events += "admit:y" }, onRejected = { rejected += it })

    assertEquals(listOf("reject:pending:IllegalStateException"), events)
    assertEquals(2, rejected.size)
    rejected.forEach { assertSame(destroyed, it) }
  }

  @Test
  fun admitFutureCompletesOnlyInTheAdmittedTurnWithoutBlocking() {
    // A Media3 car/Assistant callback lands during a commit: it gets a pending future, not a throw.
    blocked = true
    val future = admission.admit {
      events += "produce:blocked=$blocked"
      "queue"
    }
    assertFalse(future.isDone)
    assertTrue(events.isEmpty())

    blocked = false
    loop.advanceBy(20L)
    assertTrue(future.isDone)
    assertEquals("queue", future.get())
    assertEquals(listOf("produce:blocked=false"), events)
  }

  @Test
  fun admitFutureOnAnOpenGateCompletesSynchronously() {
    val future = admission.admit { 42 }

    assertTrue(future.isDone)
    assertEquals(42, future.get())
    assertEquals(0, loop.pendingTasks())
  }

  @Test
  fun admitFutureCarriesAProducerFailureLoudly() {
    val failure = IllegalStateException("nothing-to-play")
    val future = admission.admit<String> { throw failure }

    val thrown = assertThrows(ExecutionException::class.java) { future.get() }
    assertSame(failure, thrown.cause)
  }

  @Test
  fun admitFutureFailsWithTheTimeoutErrorWhenTheCommitOutlastsTheBound() {
    blocked = true
    val future = admission.admit { events += "late" }

    loop.advanceBy(1_020L)
    val thrown = assertThrows(ExecutionException::class.java) { future.get() }
    assertTrue(thrown.cause is Timeout)
    blocked = false
    loop.advanceBy(1_000L)
    assertTrue(events.isEmpty())
  }

  @Test
  fun futureAndCallbackRequestsShareOneFifo() {
    // A car play request and an alarm start that both wait keep their arrival order.
    blocked = true
    val car = admission.admit { events += "car" }
    request("alarm")

    blocked = false
    loop.advanceBy(20L)
    assertTrue(car.isDone)
    assertEquals(listOf("car", "admit:alarm:blocked=false"), events)
  }

  @Test
  fun closeFailsAPendingAdmitFuture() {
    blocked = true
    val future = admission.admit { events += "never" }
    val destroyed = IllegalStateException("player-module-invalidated")

    admission.close(destroyed)
    val thrown = assertThrows(ExecutionException::class.java) { future.get() }
    assertSame(destroyed, thrown.cause)
    assertTrue(events.isEmpty())
  }
}
