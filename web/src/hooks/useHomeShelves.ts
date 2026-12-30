import { useQueries, useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { userMessage } from "@/lib/userMessage";
import { useStrings } from "@/hooks/useStrings";
import { catalogStrings } from "./catalogStrings";

export type ShelfGroup = "charts" | "mixes" | "because";

export function shelfOptions(group: ShelfGroup, key: string, owner: string | null) {
  return {
    queryKey: [group === "charts" ? "chart-shelf" : "home-shelf", owner, group, key],
    queryFn: () => api.sectionItems(group, key),
    staleTime: 60 * 60_000,
  };
}

export function useHomeShelves(group: ShelfGroup, owner: string | null, enabled = true) {
  const s = useStrings(catalogStrings);
  const index = useQuery({
    queryKey: [group === "charts" ? "chart-index" : "home-shelf-index", owner, group],
    queryFn: () => api.sectionKeys(group),
    enabled: enabled && (group === "charts" || owner !== null),
  });
  const keys = index.data ?? [];
  const sections = useQueries({ queries: keys.map((key) => ({ ...shelfOptions(group, key, owner), enabled })) });
  const needsTop = group === "mixes" && index.isSuccess &&
    sections.every((section) => section.isSuccess && section.data?.length === 0);
  const top = useQuery({ ...shelfOptions("mixes", "top", owner), enabled: enabled && needsTop });
  const active = needsTop ? [...sections, top] : sections;
  const rows = active.flatMap((section) => section.data ?? []);
  const queries = [index, ...active];
  const errors = queries.flatMap((query, i) => query.error ? [new Error(`${i === 0 ? s.overview : (keys[i - 1] ?? s.topHits)}: ${userMessage(query.error)}`)] : []);
  const complete = index.isSuccess && active.every((section) => section.isSuccess);
  const data = rows.length || complete ? rows : undefined;
  return {
    data, isSuccess: complete, isError: errors.length > 0,
    error: errors.length ? new Error(errors.map((error) => error.message).join(" · ")) : null,
    isLoading: data === undefined && queries.some((query) => query.isLoading),
    isFetching: queries.some((query) => query.isFetching),
    refetch: () => Promise.all((errors.length ? queries.filter((q) => q.isError) : queries).map((q) => q.refetch())),
  };
}
