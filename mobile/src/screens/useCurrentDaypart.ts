import { useEffect, useState } from 'react';
import { AppState } from 'react-native';
import { currentDaypart, deviceTimeZone } from '../data/daypart';

/** How often a visible screen re-checks the daypart; a boundary is noticed within this time. */
export const DAYPART_CHECK_INTERVAL_MS = 60_000;

export interface CurrentDaypartKey {
  timeZone: string;
  /** e.g. `2026-12-04:evening`; part of the Tagesmix query key. */
  daypartId: string;
}

function read(): CurrentDaypartKey {
  const timeZone = deviceTimeZone();
  return { timeZone, daypartId: currentDaypart(new Date(), timeZone).id };
}

/**
 * The device zone and current daypart for the Tagesmix query key. Re-read when the app comes back
 * to the foreground and once a minute while mounted, so the key (and with it the mix) changes
 * when a daypart boundary passes.
 */
export function useCurrentDaypart(): CurrentDaypartKey {
  const [key, setKey] = useState(read);
  useEffect(() => {
    const refresh = () => {
      const next = read();
      setKey((previous) =>
        previous.timeZone === next.timeZone && previous.daypartId === next.daypartId ? previous : next);
    };
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') refresh();
    });
    const timer = setInterval(refresh, DAYPART_CHECK_INTERVAL_MS);
    return () => {
      subscription.remove();
      clearInterval(timer);
    };
  }, []);
  return key;
}
