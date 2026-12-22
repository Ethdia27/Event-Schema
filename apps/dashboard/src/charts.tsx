import { type KeyboardEvent, type PointerEvent, useId, useLayoutEffect, useRef, useState } from 'react';
import { Button, compact } from './ui.js';

export interface Series {
  name: string;
  /** A colour token, such as `--series-1`. */
  colour: string;
  values: number[];
}

const LEFT = 44;
const BOTTOM = 22;

function niceMax(value: number): number {
  if (value <= 4) return 4;
  const power = 10 ** Math.floor(Math.log10(value));
  return [1, 1.2, 1.6, 2, 3, 4, 6, 8, 10]
    .map((step) => step * power)
    .find((candidate) => candidate >= value)!;
}

/** Values per day on one axis: columns for one series, lines for several. */
export function DailyChart({
  days,
  series,
  label,
  height = 170,
}: {
  days: string[];
  series: Series[];
  label: string;
  height?: number;
}) {
  const [active, setActive] = useState<number | null>(null);
  const [isTable, setTable] = useState(false);
  const clip = useId();
  // Drawn at its real size, so that text is as large in a narrow card as in a wide one.
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(560);
  useLayoutEffect(() => {
    const observer = new ResizeObserver(([entry]) => setWidth(Math.max(200, entry!.contentRect.width)));
    observer.observe(box.current!);
    return () => observer.disconnect();
  }, []);
  const top = niceMax(Math.max(0, ...series.flatMap((s) => s.values)));
  const plot = { width: width - LEFT, height: height - BOTTOM - 8 };
  const slot = plot.width / days.length;
  const x = (index: number): number => LEFT + slot * (index + 0.5);
  const y = (value: number): number => 8 + plot.height * (1 - value / top);
  const isColumns = series.length === 1;
  const show = (day: string): string =>
    new Date(`${day}T00:00:00Z`).toLocaleDateString('en', {
      month: 'short',
      day: 'numeric',
      timeZone: 'UTC',
    });
  const move = (event: PointerEvent<SVGSVGElement>): void => {
    const position = event.clientX - event.currentTarget.getBoundingClientRect().left - LEFT;
    setActive(Math.min(days.length - 1, Math.max(0, Math.floor(position / slot))));
  };
  const onKey = (event: KeyboardEvent): void => {
    const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
    if (step) setActive((now) => Math.min(days.length - 1, Math.max(0, (now ?? days.length) + step)));
  };
  const ticks = [0, top / 2, top];
  const every = Math.ceil(days.length / Math.max(2, Math.floor(plot.width / 74)));

  return (
    <div className="stack" ref={box}>
      <div className="row">
        {!isColumns && (
          <div className="legend">
            {series.map((s) => (
              <span key={s.name}>
                <i style={{ background: `var(${s.colour})` }} />
                {s.name}
              </span>
            ))}
          </div>
        )}
        <span className="grow" />
        <Button kind="quiet" onClick={() => setTable(!isTable)}>
          {isTable ? 'Show chart' : 'Show table'}
        </Button>
      </div>
      {isTable ? (
        <div className="scroll" style={{ maxHeight: height + 60 }}>
          <table>
            <thead>
              <tr>
                <th>Day (UTC)</th>
                {series.map((s) => (
                  <th key={s.name} className="num">
                    {s.name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {days.map((day, index) => (
                <tr key={day}>
                  <td>{show(day)}</td>
                  {series.map((s) => (
                    <td key={s.name} className="num">
                      {s.values[index]!.toLocaleString('en')}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="chart">
          <svg
            viewBox={`0 0 ${width} ${height}`}
            role="img"
            aria-label={label}
            // biome-ignore lint/a11y/noNoninteractiveTabindex: arrow keys read out the values
            tabIndex={0}
            onPointerMove={move}
            onPointerLeave={() => setActive(null)}
            onKeyDown={onKey}
            onBlur={() => setActive(null)}
          >
            {ticks.map((tick) => (
              <g key={tick}>
                <line
                  x1={LEFT}
                  x2={width}
                  y1={y(tick)}
                  y2={y(tick)}
                  stroke={tick === 0 ? 'var(--edge)' : 'var(--hairline)'}
                />
                <text x={LEFT - 8} y={y(tick) + 4} textAnchor="end">
                  {compact(tick)}
                </text>
              </g>
            ))}
            {days.map((day, index) =>
              index % every === 0 ? (
                <text key={day} x={x(index)} y={height - 5} textAnchor="middle">
                  {show(day)}
                </text>
              ) : null,
            )}
            {active !== null && !isColumns && (
              <line x1={x(active)} x2={x(active)} y1={8} y2={y(0)} stroke="var(--edge)" />
            )}
            {isColumns ? (
              <g clipPath={`url(#${clip})`}>
                <clipPath id={clip}>
                  <rect x={LEFT} y={0} width={plot.width} height={y(0)} />
                </clipPath>
                {series[0]!.values.map((value, index) => {
                  const thickness = Math.min(24, Math.max(2, slot - 2));
                  // Rounded at the top only: the lower corners lie below the baseline and are clipped.
                  return value > 0 ? (
                    <rect
                      key={days[index]}
                      x={x(index) - thickness / 2}
                      y={y(value)}
                      width={thickness}
                      height={y(0) - y(value) + 6}
                      rx={Math.min(4, thickness / 2)}
                      fill={`var(${series[0]!.colour})`}
                      opacity={active === null || active === index ? 1 : 0.55}
                    />
                  ) : null;
                })}
              </g>
            ) : (
              series.map((s) => (
                <g key={s.name}>
                  <polyline
                    points={s.values.map((value, index) => `${x(index)},${y(value)}`).join(' ')}
                    fill="none"
                    stroke={`var(${s.colour})`}
                    strokeWidth={2}
                    strokeLinejoin="round"
                    strokeLinecap="round"
                  />
                  {(active !== null || days.length === 1) && (
                    <circle
                      cx={x(active ?? 0)}
                      cy={y(s.values[active ?? 0]!)}
                      r={4.5}
                      fill={`var(${s.colour})`}
                      stroke="var(--surface)"
                      strokeWidth={2}
                    />
                  )}
                </g>
              ))
            )}
          </svg>
          {active !== null && (
            <div
              className="tooltip"
              role="status"
              style={{
                top: 0,
                ...(active < days.length / 2
                  ? { left: `calc(${(x(active) / width) * 100}% + 12px)` }
                  : { right: `calc(${(1 - x(active) / width) * 100}% + 12px)` }),
              }}
            >
              <span className="muted">{show(days[active]!)}</span>
              {series.map((s) => (
                <span key={s.name}>
                  <strong>{s.values[active]!.toLocaleString('en')}</strong>
                  <span className="muted">{s.name}</span>
                </span>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** The UTC days from `count - 1` days ago until today. */
export function lastDays(count: number): string[] {
  const today = Math.floor(Date.now() / 86_400_000);
  return Array.from({ length: count }, (_, index) =>
    new Date((today - count + 1 + index) * 86_400_000).toISOString().slice(0, 10),
  );
}
export function sumByDay<T extends { day: string }>(
  days: string[],
  rows: readonly T[],
  value: (row: T) => number,
): number[] {
  const sums = new Map(days.map((day) => [day, 0]));
  for (const row of rows) if (sums.has(row.day)) sums.set(row.day, sums.get(row.day)! + value(row));
  return [...sums.values()];
}
