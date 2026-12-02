/**
 * Rolling digits (tabular figures). Each digit is a column holding two runs of 0–9; the
 * reveal translates the column to its final digit in the second run, so every digit
 * turns over once before it lands. TextLayer drives the columns with the Web
 * Animations API (1200 ms settle, staggered 40 ms from the right).
 */
const DIGITS = "01234567890123456789";

export function isOdometerDigit(ch: string): boolean {
  return ch >= "0" && ch <= "9";
}

export interface OdometerProps {
  text: string;
  /** Line box height in px (ascent + descent). */
  lineHeight: number;
}

export default function Odometer({ text, lineHeight }: OdometerProps) {
  const chars = Array.from(text);
  const digitCount = chars.filter(isOdometerDigit).length;
  let seen = 0;
  return (
    <>
      {chars.map((ch, i) => {
        if (!isOdometerDigit(ch)) {
          return (
            <span key={i} data-anim="odo-static" className="inline-block align-top" style={{ height: lineHeight }}>
              {ch}
            </span>
          );
        }
        const fromRight = digitCount - 1 - seen;
        seen += 1;
        return (
          <span key={i} className="relative inline-block overflow-hidden align-top" style={{ height: lineHeight }}>
            {/* Invisible sizer keeps the column exactly one tabular digit wide. */}
            <span className="invisible">{ch}</span>
            <span
              data-anim="odo"
              data-digit={ch}
              data-from-right={fromRight}
              className="absolute left-0 top-0 flex flex-col"
              // Resting state is the landed digit (reduced motion shows it at once).
              style={{ transform: `translateY(${-(10 + Number(ch)) * lineHeight}px)` }}
            >
              {Array.from(DIGITS).map((d, k) => (
                <span key={k} className="block" style={{ height: lineHeight }}>
                  {d}
                </span>
              ))}
            </span>
          </span>
        );
      })}
    </>
  );
}
