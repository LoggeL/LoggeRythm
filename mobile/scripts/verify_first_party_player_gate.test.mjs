import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { hermesCompilerPath, scanExtractedApk } from './verify_first_party_player_gate.mjs';

function scanHermesStrings(...values) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'player-gate-test-'));
  try {
    const assets = path.join(root, 'apk', 'assets');
    fs.mkdirSync(assets, { recursive: true });
    const source = path.join(root, 'source.js');
    const bundle = path.join(assets, 'index.android.bundle');
    fs.writeFileSync(source, `print(${values.map((value) => JSON.stringify(value)).join(', ')});`);
    execFileSync(hermesCompilerPath(), ['-emit-binary', '-out', bundle, source]);
    const { findings } = scanExtractedApk(path.join(root, 'apk'));
    return {
      bytes: fs.readFileSync(bundle),
      bundleFindings: findings.filter((finding) => finding.startsWith('assets/index.android.bundle:')),
    };
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

it('does not join adjacent Hermes strings into a forbidden dependency name', () => {
  const { bytes, bundleFindings } = scanHermesStrings('OfflineTrack', 'Player service');
  expect(bytes.includes('TrackPlayer')).toBe(true);
  expect(bundleFindings).toEqual([]);
});

it('identifies forbidden names inside both ASCII and UTF-16 Hermes strings', () => {
  const { bundleFindings } = scanHermesStrings('nested/@rntp/player/index', 'Gerät mit TrackPlayer');
  expect(bundleFindings).toEqual([
    'assets/index.android.bundle: content contains @rntp/player',
    'assets/index.android.bundle: content contains TrackPlayer',
  ]);
});
