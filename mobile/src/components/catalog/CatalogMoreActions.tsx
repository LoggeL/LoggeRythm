import React, { useState } from 'react';
import { StyleSheet } from 'react-native';
import { catalogStrings } from '../../screens/catalogStrings';
import { spacing } from '../../theme';
import { LibraryPinActionRow, type LibraryPinControlState } from '../library/LibraryPins';
import { SheetActionRow } from '../library/SheetActionRow';
import { BottomSheet, IconButton } from '../ui';

export interface CatalogActionsSheetProps {
  id: 'album' | 'artist';
  visible: boolean;
  onClose: () => void;
  /** Album title or artist name; the heading of the sheet. */
  title: string;
  pin: LibraryPinControlState;
  /** Why the item cannot be pinned yet (not saved, not followed); null once it can. */
  pinBlockedHint: string | null;
  onShare: () => void;
}

/** The ⋯ sheet of an album or artist page: pin and share. */
export function CatalogActionsSheet({
  id,
  visible,
  onClose,
  title,
  pin,
  pinBlockedHint,
  onShare,
}: CatalogActionsSheetProps) {
  // Success and failure are reported on the page, so the sheet gets out of the way.
  const pinState: LibraryPinControlState = {
    ...pin,
    toggle: () => {
      onClose();
      pin.toggle();
    },
  };
  return (
    <BottomSheet
      visible={visible}
      onClose={onClose}
      closeLabel={catalogStrings.common.closeActions}
      title={title}
      testID={`${id}-actions-sheet`}
      contentStyle={styles.sheet}
    >
      <LibraryPinActionRow
        testID={`${id}-pin`}
        state={pinState}
        blockedHint={pinBlockedHint ?? undefined}
      />
      <SheetActionRow
        testID={`${id}-share`}
        icon="share-variant"
        label={catalogStrings.common.share}
        onPress={() => {
          onClose();
          onShare();
        }}
      />
    </BottomSheet>
  );
}

export interface CatalogMoreActionsProps extends Omit<CatalogActionsSheetProps, 'visible' | 'onClose'> {
  /** The title is still loading: there is nothing to share or pin yet. */
  disabled?: boolean;
}

/** The ⋯ button of a detail hero together with its sheet. */
export const CatalogMoreActions = React.memo(function CatalogMoreActions({
  disabled = false,
  ...sheet
}: CatalogMoreActionsProps) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <IconButton
        testID={`${sheet.id}-more`}
        icon="dots-horizontal"
        variant="tonal"
        accessibilityLabel={catalogStrings.common.moreActions(sheet.title)}
        disabled={disabled}
        onPress={() => setOpen(true)}
      />
      <CatalogActionsSheet {...sheet} visible={open} onClose={() => setOpen(false)} />
    </>
  );
});

const styles = StyleSheet.create({
  sheet: { gap: spacing.xxs, paddingBottom: spacing.md },
});
