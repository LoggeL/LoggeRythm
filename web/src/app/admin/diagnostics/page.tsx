import { redirect } from "next/navigation";
import { buildAdminSectionHref } from "@/app/account/_admin/sections";

/** Short URL for the admin diagnostics view inside the unified Profile Administration hub. */
export default function AdminDiagnosticsPage() {
  redirect(buildAdminSectionHref("diagnostics"));
}
