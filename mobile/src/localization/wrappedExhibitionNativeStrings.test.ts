import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { exhibitionStringsJson } from './wrappedExhibitionStrings';

/**
 * The Kotlin painter tests read the same catalog the app sends to native at runtime. This keeps
 * the JVM resource byte-identical to `exhibitionStringsJson()`; regenerate with
 * `WRITE_NATIVE_STRINGS=1 npx vitest run src/localization/wrappedExhibitionNativeStrings.test.ts`.
 */
const RESOURCE = 'modules/loggerythm-player/android/src/test/resources/wrappedStrings.json';

describe('Hörjahr native strings resource', () => {
  it('matches the TS catalog exactly', () => {
    const expected = exhibitionStringsJson();
    if (process.env.WRITE_NATIVE_STRINGS === '1') writeFileSync(RESOURCE, expected);
    expect(existsSync(RESOURCE), `${RESOURCE} is missing`).toBe(true);
    expect(readFileSync(RESOURCE, 'utf8')).toBe(expected);
  });

  it('uses the same exhibition fixture as the TS tests', () => {
    expect(readFileSync('modules/loggerythm-player/android/src/test/resources/wrappedExhibition.json', 'utf8')).toBe(
      readFileSync('src/test/fixtures/wrappedExhibition.json', 'utf8'),
    );
  });
});
