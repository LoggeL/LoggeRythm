/** Stable kebab-case reason codes (native rejections, diagnostics). Free text never matches. */
const REASON_CODE = /^[a-z0-9]+(-[a-z0-9]+)*$/;

export function reasonCodeOf(value: unknown): string | null {
  return typeof value === 'string' && REASON_CODE.test(value) ? value : null;
}
