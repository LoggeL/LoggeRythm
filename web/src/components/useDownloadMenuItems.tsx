"use client";

import type { ReactNode } from "react";
import type { ContextMenuItem } from "@/components/ContextMenu";
import { useDownloadTemplates } from "@/hooks/useDownloadTemplates";
import { downloadChoices } from "@/lib/downloadTemplates";
import { userMessage } from "@/lib/userMessage";

/**
 * Download links for every template of the signed-in user. Until the list has
 * loaded only the default entry is offered (the server applies the default);
 * a failed load is shown as a disabled entry instead of hiding the templates.
 */
export function useDownloadMenuItems(
  base: string,
  hrefFor: (templateId: number | null) => string,
  icon: ReactNode,
  enabled: boolean,
): ContextMenuItem[] {
  const { data, error } = useDownloadTemplates();
  if (!enabled) return [];
  const items: ContextMenuItem[] = downloadChoices(base, data?.templates ?? []).map((choice) => ({
    label: data ? choice.label : base,
    icon,
    href: hrefFor(choice.templateId),
    download: true,
    onClick: () => undefined,
  }));
  if (error) {
    items.push({
      label: `Download-Vorlagen nicht geladen: ${userMessage(error)}`,
      disabled: true,
      onClick: () => undefined,
    });
  }
  return items;
}
