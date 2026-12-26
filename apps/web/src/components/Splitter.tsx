import type { KeyboardEvent, PointerEvent } from "react";

interface SplitterProps {
  readonly label: string;
  /** "vertical" is a line between left and right. */
  readonly orientation: "vertical" | "horizontal";
  readonly value: number;
  readonly min: number;
  readonly max: number;
  readonly onChange: (value: number) => void;
  /** Returns the new value for a place of the pointer in the window. */
  readonly valueAt: (event: PointerEvent<HTMLDivElement>) => number;
  readonly className?: string;
}

const STEPS: Readonly<Record<string, number>> = {
  ArrowLeft: -1,
  ArrowRight: 1,
  // The lower area becomes larger when the line goes up.
  ArrowUp: 1,
  ArrowDown: -1,
};

/** A line between two areas. The owner moves it with the pointer or with the arrow keys. */
export function Splitter({
  label,
  orientation,
  value,
  min,
  max,
  onChange,
  valueAt,
  className = "",
}: SplitterProps) {
  const change = (next: number) => onChange(Math.round(Math.min(max, Math.max(min, next))));
  const isVertical = orientation === "vertical";

  const onKeyDown = (event: KeyboardEvent) => {
    const isOwnKey = isVertical === /Left|Right/.test(event.key);
    const step = STEPS[event.key];
    if (!step || !isOwnKey) return;
    event.preventDefault();
    change(value + (step * (max - min)) / 20);
  };

  return (
    <div
      role="separator"
      tabIndex={0}
      aria-label={label}
      aria-orientation={orientation}
      aria-valuenow={value}
      aria-valuemin={min}
      aria-valuemax={max}
      onKeyDown={onKeyDown}
      onPointerDown={(event) => event.currentTarget.setPointerCapture(event.pointerId)}
      onPointerMove={(event) => {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) change(valueAt(event));
      }}
      className={`shrink-0 touch-none bg-border hover:bg-primary focus-visible:bg-primary ${
        isVertical ? "w-1.5 cursor-col-resize" : "h-1.5 cursor-row-resize"
      } ${className}`}
    />
  );
}
