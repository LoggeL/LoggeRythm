import { useQuery, type QueryClient } from '@tanstack/react-query';
import { ApiError } from '../../api/error';
import { useAuth } from '../../auth/AuthContext';
import { getCurrentApiBase } from '../../config';
import { musicCacheScope } from '../../data';
import { getFriends, getInbox, getInboxUnreadCount } from './api';

/** Not persisted: queryPersistence only keeps allowlisted `music` domains. */
export const socialQueryKeys = {
  root: (scope: string) => ['music', 'social', scope] as const,
  friends: (scope: string) => [...socialQueryKeys.root(scope), 'friends'] as const,
  inbox: (scope: string) => [...socialQueryKeys.root(scope), 'inbox'] as const,
  unread: (scope: string) => [...socialQueryKeys.root(scope), 'inbox-unread'] as const,
};

const UNREAD_POLL_MS = 60_000;

/** Account scope of the signed-in user, or null while signed out. */
export function useSocialScope(): string | null {
  const { user } = useAuth();
  return user === null ? null : musicCacheScope(getCurrentApiBase(), user.id);
}

function requireScope(scope: string | null): string {
  if (scope === null) throw new Error('Social queries require a signed-in account');
  return scope;
}

export function useFriends(scope: string | null, enabled: boolean) {
  return useQuery({
    queryKey: socialQueryKeys.friends(scope ?? 'signed-out'),
    queryFn: ({ signal }) => {
      requireScope(scope);
      return getFriends(signal);
    },
    enabled: enabled && scope !== null,
  });
}

export function useInbox(scope: string | null, enabled: boolean) {
  return useQuery({
    queryKey: socialQueryKeys.inbox(scope ?? 'signed-out'),
    queryFn: ({ signal }) => {
      requireScope(scope);
      return getInbox(signal);
    },
    enabled: enabled && scope !== null,
  });
}

/** Unread "Gesendet an dich" count for the avatar badge; polls while mounted. */
export function useInboxUnreadCount(scope: string | null) {
  return useQuery({
    queryKey: socialQueryKeys.unread(scope ?? 'signed-out'),
    queryFn: ({ signal }) => {
      requireScope(scope);
      return getInboxUnreadCount(signal);
    },
    enabled: scope !== null,
    refetchInterval: UNREAD_POLL_MS,
  });
}

export function setInboxUnreadCount(
  queryClient: QueryClient,
  scope: string,
  unread: number,
): void {
  queryClient.setQueryData(socialQueryKeys.unread(scope), unread);
}

export async function invalidateSocial(queryClient: QueryClient, scope: string): Promise<void> {
  await queryClient.invalidateQueries({ queryKey: socialQueryKeys.root(scope) });
}

/** Server reason for a refused send/follow (German detail), else a status line. */
export function socialFailureMessage(error: unknown, fallback: string): string {
  if (!(error instanceof ApiError)) return fallback;
  if (error.status >= 400 && error.status < 500) {
    try {
      const parsed = JSON.parse(error.body) as { detail?: unknown };
      if (typeof parsed.detail === 'string' && parsed.detail.trim() !== '') return parsed.detail;
    } catch {
      // Not JSON: report the status below.
    }
  }
  if (error.status === 0) return fallback;
  return `${fallback} (HTTP ${error.status})`;
}

