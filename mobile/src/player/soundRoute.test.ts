import { describe, expect, it } from 'vitest';
import { soundRouteLabel } from './soundRoute';

const kinds = {
  speaker: 'Handy-Lautsprecher',
  wired: 'Kabelkopfhörer',
  bluetooth: 'Bluetooth-Gerät',
  usb: 'USB-Audio',
  hdmi: 'HDMI',
  car: 'Auto (Android Auto)',
  other: 'Anderes Ausgabegerät',
};

describe('soundRouteLabel', () => {
  it('uses the device product name', () => {
    expect(soundRouteLabel({ routeKind: 'bluetooth', routeName: ' Pixel Buds Pro ' }, kinds)).toBe(
      'Pixel Buds Pro',
    );
  });

  it('uses the localized kind for built-in routes', () => {
    expect(soundRouteLabel({ routeKind: 'speaker', routeName: '' }, kinds)).toBe('Handy-Lautsprecher');
    expect(soundRouteLabel({ routeKind: 'car', routeName: '' }, kinds)).toBe('Auto (Android Auto)');
  });

  it('fails loudly on a kind the app does not know', () => {
    expect(() => soundRouteLabel({ routeKind: 'satellite' as never, routeName: '' }, kinds)).toThrow(
      /satellite/,
    );
  });
});
