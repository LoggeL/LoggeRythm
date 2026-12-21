import React, { type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import { layout, spacing } from '../../theme';
import type { AppIconName } from '../AppIcon';
import { AppText, Surface, SwitchRow } from '../ui';
import { GlyphTile } from '../ui/GlyphTile';

/** Makes the group's header itself the on/off setting. */
export interface ProfileGroupToggle {
  testID: string;
  accessibilityLabel: string;
  value: boolean;
  disabled?: boolean;
  busy?: boolean;
  onValueChange: (next: boolean) => void;
}

export interface ProfileGroupProps {
  icon: AppIconName;
  title: string;
  description?: string;
  /** Control aligned with the title row (e.g. a refresh IconButton). */
  trailing?: ReactNode;
  /** For a group that is one setting: the whole header row toggles it. Excludes `trailing`. */
  toggle?: ProfileGroupToggle;
  /** danger tints the glyph for destructive groups. */
  tone?: 'default' | 'danger';
  testID?: string;
  children?: ReactNode;
}

/**
 * ProfileGroup is the one container for a profile section: a Surface whose
 * header is a settings row — glyph, label (announced as a header),
 * description and an optional trailing control — followed by the section's
 * content. Every profile section uses it so the screen reads as one list of
 * consistent rows.
 */
export function ProfileGroup({
  icon,
  title,
  description,
  trailing,
  toggle,
  tone = 'default',
  testID,
  children,
}: ProfileGroupProps) {
  if (toggle !== undefined && trailing !== undefined) {
    throw new Error(`ProfileGroup "${title}" cannot have both a toggle and a trailing control`);
  }
  const glyphTone = tone === 'danger' ? 'danger' : 'accent';
  return (
    <Surface testID={testID} padded style={styles.group}>
      {toggle !== undefined ? (
        <SwitchRow {...toggle} label={title} hint={description} icon={icon} iconTone={glyphTone} />
      ) : (
        <View style={styles.header}>
          <GlyphTile icon={icon} tone={glyphTone} />
          <View style={styles.copy}>
            <AppText variant="bodyStrong" accessibilityRole="header">{title}</AppText>
            {description ? <AppText variant="callout" color="secondary">{description}</AppText> : null}
          </View>
          {trailing}
        </View>
      )}
      {children}
    </Surface>
  );
}

const styles = StyleSheet.create({
  group: { gap: layout.stackGap },
  header: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  copy: { flex: 1, minWidth: 0, gap: spacing.xxs / 2 },
});
