import { mutationOptions, queryOptions, type QueryClient } from '@tanstack/react-query';
import { requestGeneratedOperation } from '../api/generatedOperationClient';
import type { GeneratedApiResponse, LibraryPinOutWire } from '../api/generated/contract';
import {
  decodeLibraryPins,
  libraryPinRef,
  withLibraryPinsOrdered,
  withLibraryPinToggled,
  type LibraryPin,
  type LibraryPinRef,
  type LibraryPinSnapshot,
} from './libraryPinsModel';
import { queryKeys, type QueryScope } from './queryKeys';

export * from './libraryPinsModel';

async function decodedPins<Id extends
  | 'list_pins_api_me_library_pins_get'
  | 'pin_item_api_me_library_pins__kind___item_id__put'
  | 'unpin_item_api_me_library_pins__kind___item_id__delete'
  | 'reorder_pins_api_me_library_pins_order_put'>(
  run: (decode: (value: unknown) => GeneratedApiResponse<Id>) => Promise<unknown>,
  label: string,
): Promise<LibraryPin[]> {
  let decoded: LibraryPin[] | null = null;
  await run((value) => {
    const pins = decodeLibraryPins(value);
    decoded = pins;
    return pins as LibraryPinOutWire[] as GeneratedApiResponse<Id>;
  });
  if (decoded === null) throw new Error(`${label} finished without a decoded body`);
  return decoded;
}

export function getLibraryPins(signal?: AbortSignal): Promise<LibraryPin[]> {
  return decodedPins<'list_pins_api_me_library_pins_get'>(
    (decode) => requestGeneratedOperation('list_pins_api_me_library_pins_get', {
      request: {},
      signal,
      decode,
    }),
    'GET /api/me/library/pins',
  );
}

export function pinLibraryItem(ref: LibraryPinRef): Promise<LibraryPin[]> {
  const checked = libraryPinRef(ref.kind, ref.item_id);
  return decodedPins<'pin_item_api_me_library_pins__kind___item_id__put'>(
    (decode) => requestGeneratedOperation('pin_item_api_me_library_pins__kind___item_id__put', {
      request: { path: { kind: checked.kind, item_id: checked.item_id } },
      decode,
    }),
    'PUT /api/me/library/pins/{kind}/{item_id}',
  );
}

export function unpinLibraryItem(ref: LibraryPinRef): Promise<LibraryPin[]> {
  const checked = libraryPinRef(ref.kind, ref.item_id);
  return decodedPins<'unpin_item_api_me_library_pins__kind___item_id__delete'>(
    (decode) => requestGeneratedOperation('unpin_item_api_me_library_pins__kind___item_id__delete', {
      request: { path: { kind: checked.kind, item_id: checked.item_id } },
      decode,
    }),
    'DELETE /api/me/library/pins/{kind}/{item_id}',
  );
}

export function reorderLibraryPins(order: readonly LibraryPinRef[]): Promise<LibraryPin[]> {
  const pins = order.map((ref) => libraryPinRef(ref.kind, ref.item_id));
  return decodedPins<'reorder_pins_api_me_library_pins_order_put'>(
    (decode) => requestGeneratedOperation('reorder_pins_api_me_library_pins_order_put', {
      request: { body: { pins } },
      decode,
    }),
    'PUT /api/me/library/pins/order',
  );
}

export interface LibraryPinsApi {
  getLibraryPins(signal?: AbortSignal): Promise<LibraryPin[]>;
  pinLibraryItem(ref: LibraryPinRef): Promise<LibraryPin[]>;
  unpinLibraryItem(ref: LibraryPinRef): Promise<LibraryPin[]>;
  reorderLibraryPins(order: readonly LibraryPinRef[]): Promise<LibraryPin[]>;
}

export const defaultLibraryPinsApi: LibraryPinsApi = {
  getLibraryPins,
  pinLibraryItem,
  unpinLibraryItem,
  reorderLibraryPins,
};

export function libraryPinsQueryOptions(scope: QueryScope, api: LibraryPinsApi = defaultLibraryPinsApi) {
  return queryOptions({
    queryKey: queryKeys.library.pins(scope),
    queryFn: ({ signal }) => api.getLibraryPins(signal),
  });
}

// ---------------------------------------------------------------- mutations

export interface LibraryPinToggle {
  ref: LibraryPinRef;
  pinned: boolean;
  /** Shown in the optimistic tile until the server's snapshot arrives. */
  snapshot: LibraryPinSnapshot;
}

interface PinsSnapshot {
  pins: LibraryPin[] | undefined;
}

export interface LibraryPinMutationDependencies<Variables> {
  queryClient: QueryClient;
  scope: QueryScope;
  api?: LibraryPinsApi;
  /** `variables` is what the failed mutation tried to apply. */
  onMutationError?: (error: unknown, variables: Variables) => void;
  onMutationSuccess?: (variables: Variables) => void;
}

export function libraryPinsMutationKey(scope: QueryScope) {
  return [...queryKeys.library.pins(scope), 'mutation'] as const;
}

/**
 * The one TanStack mutation scope of the account's pin list. Pin toggles and reorders run in it,
 * and so does every mutation the server answers by changing the pins (an album unsave unpins it):
 * mutations in one scope run one after another, so a pin PUT never races an unsave DELETE.
 */
export function libraryPinsMutationScope(scope: QueryScope): { id: string } {
  return { id: JSON.stringify(libraryPinsMutationKey(scope)) };
}

/**
 * Optimistic pin/unpin: the Library block and every pin toggle flip at once;
 * a failure restores the snapshot and reports through `onMutationError`.
 */
export function createLibraryPinToggleMutationOptions({
  queryClient,
  scope,
  api = defaultLibraryPinsApi,
  onMutationError,
  onMutationSuccess,
}: LibraryPinMutationDependencies<LibraryPinToggle>) {
  const listKey = queryKeys.library.pins(scope);
  const mutationKey = libraryPinsMutationKey(scope);
  return mutationOptions<LibraryPin[], unknown, LibraryPinToggle, PinsSnapshot>({
    mutationKey,
    // Pins share one ordered list: serialise every pin change of the account.
    scope: libraryPinsMutationScope(scope),
    mutationFn: ({ ref, pinned }) =>
      pinned ? api.pinLibraryItem(ref) : api.unpinLibraryItem(ref),
    onMutate: async ({ ref, pinned, snapshot }) => {
      await queryClient.cancelQueries({ queryKey: listKey });
      const previous = queryClient.getQueryData<LibraryPin[]>(listKey);
      queryClient.setQueryData<LibraryPin[]>(listKey, (current) =>
        current === undefined ? undefined : withLibraryPinToggled(current, ref, pinned, snapshot),
      );
      return { pins: previous };
    },
    onError: (error, variables, snapshot) => {
      if (snapshot !== undefined) queryClient.setQueryData(listKey, snapshot.pins);
      onMutationError?.(error, variables);
    },
    onSuccess: (pins, variables) => {
      queryClient.setQueryData(listKey, pins);
      onMutationSuccess?.(variables);
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: listKey }),
  });
}

/** „Angeheftete sortieren“: optimistic reorder with rollback. */
export function createLibraryPinOrderMutationOptions({
  queryClient,
  scope,
  api = defaultLibraryPinsApi,
  onMutationError,
  onMutationSuccess,
}: LibraryPinMutationDependencies<readonly LibraryPinRef[]>) {
  const listKey = queryKeys.library.pins(scope);
  const mutationKey = libraryPinsMutationKey(scope);
  return mutationOptions<LibraryPin[], unknown, readonly LibraryPinRef[], PinsSnapshot>({
    mutationKey,
    scope: libraryPinsMutationScope(scope),
    mutationFn: (order) => api.reorderLibraryPins(order),
    onMutate: async (order) => {
      await queryClient.cancelQueries({ queryKey: listKey });
      const previous = queryClient.getQueryData<LibraryPin[]>(listKey);
      queryClient.setQueryData<LibraryPin[]>(listKey, (current) =>
        current === undefined ? undefined : withLibraryPinsOrdered(current, order),
      );
      return { pins: previous };
    },
    onError: (error, order, snapshot) => {
      if (snapshot !== undefined) queryClient.setQueryData(listKey, snapshot.pins);
      onMutationError?.(error, order);
    },
    onSuccess: (pins, order) => {
      queryClient.setQueryData(listKey, pins);
      onMutationSuccess?.(order);
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: listKey }),
  });
}

/**
 * Removing an item from the library (delete, leave, unsave, unfollow) also
 * unpins it on the server; this refreshes the pins so the block follows.
 */
export function invalidateLibraryPins(queryClient: QueryClient, scope: QueryScope): Promise<void> {
  return queryClient.invalidateQueries({ queryKey: queryKeys.library.pins(scope) });
}
