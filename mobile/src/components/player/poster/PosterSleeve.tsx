import React from 'react';
import { Image, StyleSheet, View } from 'react-native';
import { usableHiResCover } from '../coverUrl';

const RASTER = require('../../../../assets/poster-raster.png') as number;
/** The web sleeve's background between the raster dots. */
const SLEEVE_STOCK = '#0b0a0d';
const OUTLINE = 6;

export interface PosterSleeveProps {
  coverUri: string | null | undefined;
  size: number;
  /** While music plays the cover is printed as a dot raster. */
  playing: boolean;
  outline: string;
}

export const PosterSleeve = React.memo(function PosterSleeve({
  coverUri,
  size,
  playing,
  outline,
}: PosterSleeveProps) {
  const uri = usableHiResCover(coverUri, 600);
  return (
    <View
      testID="poster-sleeve"
      accessible={false}
      importantForAccessibility="no-hide-descendants"
      style={[styles.sleeve, { width: size, height: size, borderColor: outline }]}
    >
      {uri !== null ? (
        <Image source={{ uri }} resizeMode="cover" resizeMethod="resize" fadeDuration={0} style={styles.fill} />
      ) : null}
      {uri !== null && playing ? (
        <Image
          testID="poster-sleeve-raster"
          source={RASTER}
          resizeMode="stretch"
          fadeDuration={0}
          style={styles.fill}
        />
      ) : null}
    </View>
  );
});

const styles = StyleSheet.create({
  sleeve: {
    backgroundColor: SLEEVE_STOCK,
    borderWidth: OUTLINE,
    transform: [{ rotate: '2.2deg' }],
  },
  fill: { position: 'absolute', top: 0, left: 0, width: '100%', height: '100%' },
});
