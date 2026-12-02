import { currentDaypart, deviceTimeZone } from '../data/daypart';
import { BACKGROUND_FAILURE_CODES, reportBackgroundFailure } from '../diagnostics/backgroundFailure';

/**
 * Every UTC offset in use is a multiple of 15 minutes, so each local daypart boundary
 * (05/11/17/22 o'clock in any zone, DST included) falls on a quarter hour of epoch time.
 */
export const DAYPART_BOUNDARY_GRID_MS = 15 * 60_000;
/** Checked just after the grid point so a timer that fires a little early reads the new daypart next time. */
const BOUNDARY_SLACK_MS = 1_000;

/** Milliseconds from `nowMs` until just after the next quarter hour. */
export function delayUntilNextDaypartCheck(nowMs: number): number {
  return DAYPART_BOUNDARY_GRID_MS - (nowMs % DAYPART_BOUNDARY_GRID_MS) + BOUNDARY_SLACK_MS;
}

/**
 * The app's `onError` for {@link startDaypartBrowseRefresh}: the boundary refresh runs four times a
 * day whether or not a car was ever connected, so its failure is a background diagnostic (outbox,
 * kind background), never a listener notice.
 */
export function reportDaypartBrowseRefreshFailure(error: unknown): void {
  reportBackgroundFailure(
    BACKGROUND_FAILURE_CODES.daypartBrowseRefresh,
    'Android Auto Tagesmix refresh at a daypart boundary',
    error,
  );
}

export interface DaypartBrowseRefreshDeps {
  /** Republishes the car's Tagesmix node, e.g. `refreshBrowseTree('mixes')`. */
  refresh: () => Promise<void>;
  /** Every failure (reading the daypart, the refresh itself) lands here; nothing is dropped. */
  onError: (error: unknown) => void;
  /** Calls `listener` whenever the app returns to the foreground; returns the unsubscribe. */
  subscribeForeground: (listener: () => void) => () => void;
  now?: () => Date;
  timeZone?: () => string;
}

/**
 * Keeps Android Auto's `home:personal:daypart` current: the car tree is only published on demand,
 * so without this the Tagesmix of the morning stays in the car all evening. A timer wakes just after
 * every quarter hour (where any zone's daypart boundary lies) and on foreground; whenever the zone or
 * the local daypart changed since the last check, the mix nodes are republished.
 *
 * Reading the start daypart throws (an unknown device zone is a broken runtime, not a state to
 * limp through). Returns the stop function, which clears the timer and the foreground listener.
 */
export function startDaypartBrowseRefresh({
  refresh,
  onError,
  subscribeForeground,
  now = () => new Date(),
  timeZone = deviceTimeZone,
}: DaypartBrowseRefreshDeps): () => void {
  const read = () => {
    const zone = timeZone();
    return `${zone}|${currentDaypart(now(), zone).id}`;
  };
  let current = read();
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const check = () => {
    let next: string;
    try {
      next = read();
    } catch (error) {
      onError(error);
      return;
    }
    if (next === current) return;
    current = next;
    void refresh().catch(onError);
  };

  const schedule = () => {
    timer = setTimeout(() => {
      timer = null;
      if (stopped) return;
      // Re-arm first: a throwing `onError` must not end the boundary checks.
      schedule();
      check();
    }, delayUntilNextDaypartCheck(now().getTime()));
  };

  const unsubscribe = subscribeForeground(() => {
    if (!stopped) check();
  });
  schedule();

  return () => {
    stopped = true;
    if (timer !== null) clearTimeout(timer);
    timer = null;
    unsubscribe();
  };
}
