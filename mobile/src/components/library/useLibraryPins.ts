import { useCallback } from 'react';
import { AccessibilityInfo } from 'react-native';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  createLibraryPinOrderMutationOptions,
  createLibraryPinToggleMutationOptions,
  isLibraryItemPinned,
  libraryPinFailureMessage,
  libraryPinsQueryOptions,
  type LibraryPinRef,
  type LibraryPinSnapshot,
  type LibraryPinToggle,
} from '../../data';
import { libraryStrings } from '../../screens/libraryStrings';

/** The failure text of a pin toggle: the server's 409/404 message verbatim, else generic. */
export function libraryPinToggleFailureMessage(error: unknown, toggle: LibraryPinToggle): string {
  return libraryPinFailureMessage(
    error,
    toggle.pinned ? libraryStrings.pins.pinFailed : libraryStrings.pins.unpinFailed,
  );
}

export function useLibraryPins(scope: string) {
  return useQuery(libraryPinsQueryOptions(scope));
}

export interface UseLibraryPinToggleInput {
  scope: string;
  /** null while the target is not known yet (detail still loading). */
  target: { ref: LibraryPinRef; snapshot: LibraryPinSnapshot } | null;
  /** Receives the failure message, or null once a toggle succeeds. */
  onResult: (message: string | null) => void;
}

/**
 * The pin state of one library item and the optimistic toggle. While the
 * pins load the toggle is unavailable; a failed load is exposed as `failed`
 * with `retry`, never guessed as "not pinned".
 */
export function useLibraryPinToggle({ scope, target, onResult }: UseLibraryPinToggleInput) {
  const queryClient = useQueryClient();
  const pins = useLibraryPins(scope);
  const mutation = useMutation(
    createLibraryPinToggleMutationOptions({
      queryClient,
      scope,
      onMutationSuccess: (toggle) => {
        onResult(null);
        AccessibilityInfo.announceForAccessibility(
          toggle.pinned
            ? libraryStrings.pins.pinned(toggle.snapshot.title)
            : libraryStrings.pins.unpinned(toggle.snapshot.title),
        );
      },
      onMutationError: (error, toggle) => onResult(libraryPinToggleFailureMessage(error, toggle)),
    }),
  );
  const pinned = target !== null && isLibraryItemPinned(pins.data, target.ref);
  const ready = target !== null && pins.data !== undefined;
  const failed = pins.data === undefined && pins.error !== null;
  const { mutate } = mutation;
  const { refetch } = pins;
  const toggle = useCallback(() => {
    if (target === null || pins.data === undefined) {
      throw new Error('A pin toggle ran before the pin state or its target was loaded');
    }
    onResult(null);
    mutate({ ref: target.ref, snapshot: target.snapshot, pinned: !pinned });
  }, [mutate, onResult, pinned, pins.data, target]);
  const retry = useCallback(() => void refetch(), [refetch]);
  return {
    pinned,
    ready,
    failed,
    loading: pins.isFetching,
    busy: mutation.isPending,
    toggle,
    retry,
  };
}

export type LibraryPinToggleState = ReturnType<typeof useLibraryPinToggle>;

export function useLibraryPinOrder(scope: string, onResult: (message: string | null) => void) {
  const queryClient = useQueryClient();
  return useMutation(
    createLibraryPinOrderMutationOptions({
      queryClient,
      scope,
      onMutationSuccess: () => {
        onResult(null);
        AccessibilityInfo.announceForAccessibility(libraryStrings.pins.sortSaved);
      },
      onMutationError: (error) =>
        onResult(libraryPinFailureMessage(error, libraryStrings.pins.sortFailed)),
    }),
  );
}
