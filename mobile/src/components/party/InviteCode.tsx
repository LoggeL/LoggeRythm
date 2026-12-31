import React, { useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import { toQR } from 'toqr';

/** Draw contiguous black modules together. The margin stays four modules on every display. */
export function qrRuns(url: string) {
  const data = toQR(url);
  const side = Math.sqrt(data.length);
  if (!Number.isInteger(side) || side < 21) throw new Error('Invalid karaoke invitation QR matrix');
  const runs: { x: number; y: number; width: number }[] = [];
  for (let y = 0; y < side; y += 1) {
    let x = 0;
    while (x < side) {
      if (!data[y * side + x]) { x += 1; continue; }
      const start = x;
      while (x < side && data[y * side + x]) x += 1;
      runs.push({ x: start + 4, y: y + 4, width: x - start });
    }
  }
  return { size: side + 8, runs };
}

export const InviteCode = React.memo(function InviteCode({ url, size = 200 }: { url: string; size?: number }) {
  const matrix = useMemo(() => qrRuns(url), [url]);
  const unit = Math.max(1, Math.floor(size / matrix.size));
  return (
    <View testID="karaoke-invite-code" accessible accessibilityLabel={url} accessibilityRole="image"
      style={[styles.sheet, { height: unit * matrix.size, width: unit * matrix.size }]}>
      {matrix.runs.map(({ x, y, width }) => (
        <View key={y * matrix.size + x}
          style={[styles.run, { left: unit * x, top: unit * y, width: unit * width, height: unit }]} />
      ))}
    </View>
  );
});

const styles = StyleSheet.create({
  sheet: { backgroundColor: '#ffffff', alignSelf: 'center' },
  run: { backgroundColor: '#000000', position: 'absolute' },
});
