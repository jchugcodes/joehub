import { MARK_PATH, MARK_VIEWBOX, WORDMARK_ASPECT, WORDMARK_DOT, WORDMARK_STROKE, WORDMARK_STROKES, WORDMARK_VIEWBOX } from "../lib/brand.mjs";

/** The v10 tile mark in the brand fill. Decorative unless it gets a label. */
export function BrandMark({ size = 24, label, className = "" }: { size?: number; label?: string; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox={MARK_VIEWBOX}
      className={`shrink-0 text-brand ${className}`.trim()}
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      focusable="false"
      data-brand="mark"
    >
      <path d={MARK_PATH} fill="currentColor" />
    </svg>
  );
}

/**
 * "joehub" with the rounded-square o, in the current text color.
 * With no height it sizes to the surrounding text (1em tall, sitting on the baseline), so it can
 * replace the word "joehub" inside a line of text without changing the layout.
 */
export function Wordmark({ height, className = "", label = "joehub" }: { height?: number; className?: string; label?: string }) {
  const sized = typeof height === "number";
  return (
    <svg
      width={sized ? Math.round(height * WORDMARK_ASPECT * 10) / 10 : undefined}
      height={sized ? height : undefined}
      viewBox={WORDMARK_VIEWBOX}
      className={className || undefined}
      style={sized ? undefined : { display: "inline-block", height: "1em", width: "auto", verticalAlign: "-0.24em" }}
      role="img"
      aria-label={label}
      focusable="false"
      fill="none"
      stroke="currentColor"
      strokeWidth={WORDMARK_STROKE}
      strokeLinecap="round"
      strokeLinejoin="round"
      data-brand="wordmark"
    >
      {WORDMARK_STROKES.map((d) => (
        <path key={d} d={d} />
      ))}
      <circle cx={WORDMARK_DOT.cx} cy={WORDMARK_DOT.cy} r={WORDMARK_DOT.r} fill="currentColor" stroke="none" />
    </svg>
  );
}
