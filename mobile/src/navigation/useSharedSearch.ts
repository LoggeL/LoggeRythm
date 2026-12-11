import { useEffect, useState } from 'react';
import { type SharedSearch, validSharedSearch } from '../navigationLinks';
import { dismissSpotifyImportRequest, getSpotifyImportRequestForScope } from '../share/spotifyImport';

/**
 * One fresh search per incoming link, even when the previous search used the
 * same term. Acknowledging the navigation params must not clear the input.
 */
export function useSharedSearch(
  params: Partial<SharedSearch> | undefined,
  accountScope: string,
  acknowledge: () => void,
): { serial: number; search?: SharedSearch } {
  const [request, setRequest] = useState<{ serial: number; search?: SharedSearch }>({ serial: 0 });
  const linked = params !== undefined && (params.q !== undefined || params.track !== undefined);
  if (linked && request.search !== params) {
    if (!validSharedSearch(params)) throw new Error('Invalid shared search parameters');
    setRequest({ serial: request.serial + 1, search: params });
  }

  useEffect(() => {
    if (!linked) return;
    const previousImport = getSpotifyImportRequestForScope(accountScope);
    if (previousImport !== null) dismissSpotifyImportRequest(previousImport.id);
    acknowledge();
  }, [accountScope, acknowledge, linked, params]);
  return request;
}
