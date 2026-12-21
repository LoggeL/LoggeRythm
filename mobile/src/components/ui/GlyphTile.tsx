import React from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { colors, layout, radii } from '../../theme';
import AppIcon, { type AppIconName } from '../AppIcon';

export type GlyphTileTone = 'neutral' | 'accent' | 'danger';

export interface GlyphTileProps {
  icon: AppIconName;
  /** neutral = sheet actions, accent = profile sections, danger = destructive. */
  tone?: GlyphTileTone;
  style?: StyleProp<ViewStyle>;
}

const glyphColor: Record<GlyphTileTone, string> = {
  neutral: colors.textPrimary,
  accent: colors.accent,
  danger: colors.danger,
};

/** The 40dp rounded tile that leads a settings or bottom-sheet row. Decorative. */
export function GlyphTile({ icon, tone = 'neutral', style }: GlyphTileProps) {
  return (
    <View accessible={false} style={[styles.tile, styles[tone], style]}>
      <AppIcon name={icon} color={glyphColor[tone]} size={22} />
    </View>
  );
}

const styles = StyleSheet.create({
  tile: {
    width: layout.artwork.xs,
    height: layout.artwork.xs,
    borderRadius: radii.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  neutral: { backgroundColor: colors.fill },
  accent: { backgroundColor: colors.accentSubtle },
  danger: { backgroundColor: colors.dangerSubtle },
});
