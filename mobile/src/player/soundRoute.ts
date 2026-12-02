import type { SoundRouteKind, SoundRouteState } from './nativeAudioCraft';

/**
 * The device name shown in "Gilt für: …": the product name Android reports (Bluetooth/USB), or
 * the localized route kind for routes without one (speaker, wired, car).
 */
export function soundRouteLabel(
  state: Pick<SoundRouteState, 'routeKind' | 'routeName'>,
  kindLabels: Record<SoundRouteKind, string>,
): string {
  const name = state.routeName.trim();
  if (name.length > 0) return name;
  const label = kindLabels[state.routeKind] as string | undefined;
  if (label === undefined) {
    throw new Error(`Unknown sound route kind from native player: ${String(state.routeKind)}`);
  }
  return label;
}
