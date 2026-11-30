"use client";

import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { useMe } from "@/hooks/useAuth";
import type { DownloadTemplateList } from "@/types";

export const DOWNLOAD_TEMPLATES_KEY = ["download-templates"] as const;

/** The signed-in user's download templates; disabled while signed out. */
export function useDownloadTemplates() {
  const { data: me } = useMe();
  return useQuery<DownloadTemplateList>({
    queryKey: DOWNLOAD_TEMPLATES_KEY,
    queryFn: api.downloadTemplates,
    enabled: !!me,
    staleTime: 5 * 60_000,
  });
}
