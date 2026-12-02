import React, { useState } from 'react';
import { AppText, ActionButton } from '../ui';
import { hiddenStrings } from '../../hidden/hiddenStrings';
import { hiddenCounts, useHiddenItems, useHiddenScope } from '../../hidden/queries';
import { ProfileGroup } from '../profile/ProfileGroup';
import HiddenItemsSheet from './HiddenItemsSheet';

export type HiddenItemsSummary =
  | { status: 'loading' }
  | { status: 'error' }
  | { status: 'ready'; tracks: number; artists: number };

export function hiddenSummaryText(summary: HiddenItemsSummary): string {
  const copy = hiddenStrings.manage;
  switch (summary.status) {
    case 'loading':
      return copy.summaryLoading;
    case 'error':
      return copy.summaryFailed;
    case 'ready':
      return copy.summary(summary.tracks, summary.artists);
  }
}

interface HiddenItemsPanelViewProps {
  summary: HiddenItemsSummary;
  onOpen: () => void;
}

/** Settings row „Ausgeblendete Inhalte" with its „N Titel, M Künstler" summary. */
export function HiddenItemsPanelView({ summary, onOpen }: HiddenItemsPanelViewProps) {
  const copy = hiddenStrings.manage;
  return (
    <ProfileGroup
      testID="profile-hidden-items"
      icon="eye-off-outline"
      title={copy.title}
      description={copy.description}
      trailing={
        <ActionButton
          testID="profile-hidden-items-open"
          label={copy.open}
          accessibilityLabel={copy.openLabel}
          variant="secondary"
          onPress={onOpen}
        />
      }
    >
      <AppText
        testID="profile-hidden-items-summary"
        variant="callout"
        color={summary.status === 'error' ? 'danger' : 'secondary'}
      >
        {hiddenSummaryText(summary)}
      </AppText>
    </ProfileGroup>
  );
}

export default function HiddenItemsPanel() {
  const scope = useHiddenScope();
  const hidden = useHiddenItems(scope);
  const [open, setOpen] = useState(false);
  const summary: HiddenItemsSummary = hidden.isPending
    ? { status: 'loading' }
    : hidden.isError
      ? { status: 'error' }
      : { status: 'ready', ...hiddenCounts(hidden.data) };
  return (
    <>
      <HiddenItemsPanelView summary={summary} onOpen={() => setOpen(true)} />
      <HiddenItemsSheet visible={open} onClose={() => setOpen(false)} />
    </>
  );
}
