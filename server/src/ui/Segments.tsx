"use client";

/** One choice out of a few, all in view. */
export function Segments<T extends string>({
  labelledBy,
  options,
  value,
  onChange,
}: {
  labelledBy: string;
  options: ReadonlyArray<{ value: T; label: string; title?: string }>;
  /** Null when the things it is about don't agree. */
  value: T | null;
  onChange: (value: T) => void;
}) {
  return (
    <div
      className="segments"
      role="radiogroup"
      aria-labelledby={labelledBy}
      onKeyDown={(event) => {
        const step =
          event.key === "ArrowRight" || event.key === "ArrowDown"
            ? 1
            : event.key === "ArrowLeft" || event.key === "ArrowUp"
              ? -1
              : 0;
        if (step === 0) return;
        event.preventDefault();
        // Moves without choosing. Passing over a choice must not publish a file.
        const buttons = Array.from(event.currentTarget.children);
        const next = buttons.indexOf(event.target as Element) + step;
        (buttons[next] as HTMLElement | undefined)?.focus();
      }}
    >
      {options.map((option, at) => (
        <button
          key={option.value}
          type="button"
          role="radio"
          aria-checked={option.value === value}
          tabIndex={option.value === value || (!value && at === 0) ? 0 : -1}
          className="segment steady"
          data-text={option.label}
          title={option.title}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
