package top.logge.loggerythm.player

/**
 * Keeps the last [capacity] results of a pure [parse], keyed by its whole input, so the 100 ms
 * transition monitors do not parse the same queue extras again on every tick. A changed input is a
 * new key; a throwing parse is not kept and throws again. For one thread (the main thread).
 */
internal class LoggeRythmRecentParses<K : Any, V>(
  /** The current and the next queue item. */
  private val capacity: Int = 2,
  private val parse: (K) -> V,
) {
  init {
    require(capacity > 0) { "Capacity must be positive, was $capacity" }
  }

  private val results = object : LinkedHashMap<K, V>(capacity + 1, 1f, true) {
    override fun removeEldestEntry(eldest: MutableMap.MutableEntry<K, V>): Boolean = size > capacity
  }

  operator fun get(input: K): V {
    if (input in results) return results.getValue(input)
    return parse(input).also { results[input] = it }
  }
}
