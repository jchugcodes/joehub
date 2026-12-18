import { iconPaths } from "../lib/icons.mjs";

/**
 * The app's 24px line icons at 1.8 stroke with round ends. The glyphs live in lib/icons.mjs.
 * `stroke` is the design system's prop name; `strokeWidth` is the older one, and both work.
 */
export function Icon({
  name,
  size = 22,
  stroke,
  strokeWidth,
  className,
}: {
  name: string;
  size?: number;
  stroke?: number;
  strokeWidth?: number;
  className?: string;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={stroke ?? strokeWidth ?? 1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      data-icon={name}
      className={className}
    >
      {iconPaths(name).map((d: string) => (
        <path key={d} d={d} />
      ))}
    </svg>
  );
}
