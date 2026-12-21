import { afterEach, describe, expect, it } from 'vitest';
import { activateLocale } from './index';
import { formatDecimal } from './formatDecimal';

describe('formatDecimal', () => {
  afterEach(() => {
    activateLocale('de');
  });

  it('writes the decimal separator of the app language', () => {
    activateLocale('de');
    expect(formatDecimal(44.12, 1)).toBe('44,1');
    expect(formatDecimal(-22.14, 1)).toBe('-22,1');
    expect(formatDecimal(512, 0)).toBe('512');
    activateLocale('en');
    expect(formatDecimal(44.12, 1)).toBe('44.1');
  });
});
