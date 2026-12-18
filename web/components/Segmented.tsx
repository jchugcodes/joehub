/** A switch between two to four views of the same thing. Four short words is the limit on a phone. */
export function Segmented<T extends string>({ options, value, onChange, label }: { options: readonly T[]; value: T; onChange: (next: T) => void; label: string }) {
  return (
    <div className="ds-seg font-outfit" role="radiogroup" aria-label={label}>
      {options.map((option) => (
        <button key={option} type="button" role="radio" aria-checked={option === value} className="ds-focus" onClick={() => onChange(option)} data-seg={option}>
          {option}
        </button>
      ))}
    </div>
  );
}
