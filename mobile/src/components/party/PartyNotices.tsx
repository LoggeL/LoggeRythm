import React, { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { wave2Strings } from '../../localization/wave2Strings';
import { colors, layout, radii, spacing } from '../../theme';
import AppIcon from '../AppIcon';
import { ActionButton, AppText, FilterChip } from '../ui';

interface PartyNoticeProps {
  testID: string;
  message: string;
  tone: 'danger' | 'info';
  title?: string;
  actionLabel?: string;
  actionBusy?: boolean;
  onAction?: () => void;
}

/** A full-width message row; danger ones are alerts, info ones are plain hints. */
export function PartyNotice({
  testID,
  message,
  tone,
  title,
  actionLabel,
  actionBusy = false,
  onAction,
}: PartyNoticeProps) {
  if ((actionLabel === undefined) !== (onAction === undefined)) {
    throw new Error('Party notice actions require both a label and callback');
  }
  const danger = tone === 'danger';
  return (
    <View
      testID={testID}
      accessibilityRole={danger ? 'alert' : undefined}
      accessibilityLiveRegion={danger ? 'assertive' : 'polite'}
      style={[styles.notice, danger ? styles.noticeDanger : styles.noticeInfo]}
    >
      <View style={styles.noticeCopy}>
        <AppIcon
          name={danger ? 'alert-circle-outline' : 'information-outline'}
          color={danger ? colors.danger : colors.textSecondary}
          size={20}
        />
        <View style={styles.noticeText}>
          {title !== undefined ? <AppText variant="bodyStrong">{title}</AppText> : null}
          <AppText variant="callout" color={danger ? 'danger' : 'secondary'}>{message}</AppText>
        </View>
      </View>
      {actionLabel !== undefined && onAction !== undefined ? (
        <ActionButton
          testID={`${testID}-action`}
          label={actionLabel}
          variant="secondary"
          busy={actionBusy}
          disabled={actionBusy}
          onPress={onAction}
        />
      ) : null}
    </View>
  );
}

export type PartyNoticeEntry = PartyNoticeProps;

/**
 * Shows only the most important notice (the first entry: callers order by
 * priority, dangers first) plus a "+N" expander for the rest, so a stale feed,
 * an error and a hint no longer stack into a wall of banners.
 */
export function PartyNoticeStack({ notices }: { notices: PartyNoticeEntry[] }) {
  const [expanded, setExpanded] = useState(false);
  const ids = new Set(notices.map((notice) => notice.testID));
  if (ids.size !== notices.length) {
    throw new Error(`Party notices need unique testIDs: ${notices.map((n) => n.testID).join(', ')}`);
  }
  if (notices.length === 0) return null;
  const hidden = notices.length - 1;
  const visible = expanded ? notices : notices.slice(0, 1);
  return (
    <View testID="party-notices">
      {visible.map((notice) => <PartyNotice key={notice.testID} {...notice} />)}
      {hidden > 0 ? (
        <View style={styles.noticeToggleRow}>
          <FilterChip
            testID="party-notices-toggle"
            label={expanded ? wave2Strings.party2.noticesLess : wave2Strings.party2.noticesMore(hidden)}
            accessibilityLabel={expanded
              ? wave2Strings.party2.noticesLess
              : wave2Strings.party2.noticesMoreLabel(hidden)}
            icon={expanded ? 'chevron-up' : 'chevron-down'}
            onPress={() => setExpanded(!expanded)}
          />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  notice: {
    marginHorizontal: layout.pagePadding,
    marginTop: spacing.md,
    padding: spacing.md,
    gap: spacing.sm,
    borderRadius: radii.md,
  },
  noticeDanger: { backgroundColor: colors.dangerSubtle },
  noticeInfo: { backgroundColor: colors.fill },
  noticeCopy: { flexDirection: 'row', gap: spacing.sm, alignItems: 'flex-start' },
  noticeText: { flex: 1, minWidth: 0, gap: spacing.xxs },
  noticeToggleRow: {
    flexDirection: 'row',
    paddingHorizontal: layout.pagePadding,
    paddingTop: spacing.xs,
  },
});
