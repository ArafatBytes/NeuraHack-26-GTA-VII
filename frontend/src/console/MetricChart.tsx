import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { fmtDayYear, fmtNum, fmtStamp, PROV_COLOR, PROV_LABEL, provOf, SOURCE_LABEL, type Metric, type Prov } from './api'

export const METRICS = [
  { key: 'night_flow_kl_h', label: 'Night flow', unit: 'kL/h', get: (m: Metric) => m.night_flow_kl_h },
  { key: 'inflow_kl', label: 'Inflow', unit: 'kL/day', get: (m: Metric) => m.inflow_kl ?? null },
  { key: 'metered_consumption_kl', label: 'Metered consumption', unit: 'kL/day', get: (m: Metric) => m.metered_consumption_kl },
  {
    key: 'apparent_loss',
    label: 'Apparent loss',
    unit: 'kL/day',
    get: (m: Metric) => (m.inflow_kl != null && m.metered_consumption_kl != null ? m.inflow_kl - m.metered_consumption_kl : null),
  },
] as const
export type MetricDef = (typeof METRICS)[number]

type Pt = { t: number; v: number; m: Metric; prov: Prov; flagged: boolean }

const H = 300
const PAD = { l: 52, r: 16, t: 34, b: 34 }

/** Round tick values for an axis: 1, 2, 2.5 or 5 × a power of ten. */
function niceTicks(lo: number, hi: number, count = 5) {
  if (lo === hi) [lo, hi] = [lo - 1, hi + 1]
  const raw = (hi - lo) / count
  const pow = 10 ** Math.floor(Math.log10(raw))
  const step = [1, 2, 2.5, 5, 10].map((k) => k * pow).find((s) => s >= raw) ?? raw
  // the first and last ticks must enclose the data, or marks are drawn outside the plot
  const start = Math.floor(lo / step) * step
  const end = Math.ceil(hi / step) * step
  const ticks: number[] = []
  for (let v = start; v <= end + step * 1e-6; v += step) ticks.push(Number(v.toFixed(6)))
  return ticks
}

/**
 * One metric over time for one DMA. Line colour follows provenance (the same three colours as
 * the source bars); rows that carry a data-quality flag get a labelled ring.
 */
export default function MetricChart({ rows, metric }: { rows: Metric[]; metric: MetricDef }) {
  const wrap = useRef<HTMLDivElement>(null)
  const [w, setW] = useState(760)
  useLayoutEffect(() => {
    const ro = new ResizeObserver(([e]) => setW(Math.max(240, Math.round(e.contentRect.width))))
    ro.observe(wrap.current!)
    return () => ro.disconnect()
  }, [])
  const pts: Pt[] = useMemo(
    () =>
      rows
        .map((m) => ({ m, v: metric.get(m) }))
        .filter((p): p is { m: Metric; v: number } => p.v != null)
        .map(({ m, v }) => ({ t: Date.parse(m.ts), v, m, prov: provOf(m.source), flagged: m.data_quality_flags.some((f) => f !== 'ok') })),
    [rows, metric],
  )
  return (
    <div ref={wrap}>
      {pts.length ? <Plot pts={pts} metric={metric} w={w} /> : <p className="py-16 text-center text-[14px] text-ink/60">No rows with {metric.label.toLowerCase()} for this DMA. Pick another metric.</p>}
    </div>
  )
}

function Plot({ pts, metric, w }: { pts: Pt[]; metric: MetricDef; w: number }) {
  const [hover, setHover] = useState<number | null>(null)
  const tMin = pts[0].t
  const tMax = pts[pts.length - 1].t
  const vals = pts.map((p) => p.v)
  const lo = Math.min(...vals, metric.key === 'apparent_loss' ? 0 : Infinity)
  const hi = Math.max(...vals)
  const span = hi - lo || Math.abs(hi) || 1
  const ticks = niceTicks(lo - span * 0.08, hi + span * 0.08)
  const y0 = ticks[0]
  const y1 = ticks[ticks.length - 1]
  const x = (t: number) => PAD.l + ((t - tMin) / (tMax - tMin || 1)) * (w - PAD.l - PAD.r)
  const y = (v: number) => PAD.t + (1 - (v - y0) / (y1 - y0)) * (H - PAD.t - PAD.b)

  // each segment takes the provenance of the point it arrives at, so the hand-over is visible
  const paths: Record<Prov, string> = { starter: '', generated: '', other: '' }
  pts.forEach((p, i) => {
    if (i === 0) return
    const a = pts[i - 1]
    paths[p.prov] += `M${x(a.t).toFixed(1)},${y(a.v).toFixed(1)}L${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`
  })
  const present = (['starter', 'generated', 'other'] as Prov[]).filter((k) => pts.some((p) => p.prov === k))
  const firstReal = pts.find((p) => p.prov !== 'generated')
  const xTicks = (() => {
    const n = Math.max(2, Math.floor((w - PAD.l - PAD.r) / 110))
    return Array.from({ length: n + 1 }, (_, i) => tMin + ((tMax - tMin) * i) / n)
  })()
  const dayFmt = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })

  const pick = (e: PointerEvent<SVGRectElement>) => {
    const r = e.currentTarget.getBoundingClientRect()
    const px = ((e.clientX - r.left) / r.width) * (w - PAD.l - PAD.r) + PAD.l
    let best = 0
    pts.forEach((p, i) => Math.abs(x(p.t) - px) < Math.abs(x(pts[best].t) - px) && (best = i))
    setHover(best)
  }
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'ArrowLeft') setHover((h) => Math.max(0, (h ?? pts.length) - 1))
    else if (e.key === 'ArrowRight') setHover((h) => Math.min(pts.length - 1, (h ?? -1) + 1))
    else return
    e.preventDefault()
  }
  const hp = hover != null ? pts[hover] : null

  return (
    <div>
      {/* legend: always present for two or more series; line keys mirror the marks */}
      <div className="mb-3 flex flex-wrap items-center gap-x-5 gap-y-2 text-[13px] text-ink/70">
        {present.map((k) => (
          <span key={k} className="flex items-center gap-2">
            <span className="h-[3px] w-5 rounded-full" style={{ background: PROV_COLOR[k] }} />
            {PROV_LABEL[k]}
          </span>
        ))}
        {pts.some((p) => p.flagged) && (
          <span className="flex items-center gap-2">
            <span className="size-3 rounded-full border-2" style={{ borderColor: 'var(--color-warn)' }} />
            Data-quality flag
          </span>
        )}
        <span className="text-ink/60 sm:ml-auto">Tap the chart or use the arrow keys to read a row</span>
      </div>

      <div className="relative">
        <svg
          width={w}
          height={H}
          role="img"
          aria-label={`${metric.label} for ${pts[0].m.dma_id}, ${pts.length} rows from ${fmtDayYear(pts[0].m.ts)} to ${fmtDayYear(pts[pts.length - 1].m.ts)}. Use the arrow keys to read each row.`}
          tabIndex={0}
          onKeyDown={onKey}
          onFocus={() => setHover((h) => h ?? pts.length - 1)}
          onBlur={() => setHover(null)}
          className="block outline-none focus-visible:rounded-lg focus-visible:ring-2 focus-visible:ring-accent"
        >
          {ticks.map((t) => (
            <g key={t}>
              <line x1={PAD.l} x2={w - PAD.r} y1={y(t)} y2={y(t)} stroke="currentColor" strokeOpacity={t === 0 && lo < 0 ? 0.35 : 0.08} />
              <text x={PAD.l - 10} y={y(t)} dy="0.32em" textAnchor="end" fontSize="11.5" className="fill-ink/60 tabular-nums" fontFamily="var(--font-mono)">
                {fmtNum(t, 3)}
              </text>
            </g>
          ))}
          <text x={PAD.l} y={14} fontSize="11.5" className="fill-ink/60" fontFamily="var(--font-mono)">
            {metric.unit}
          </text>
          {xTicks.map((t, i) => (
            <text key={i} x={x(t)} y={H - 10} textAnchor={i === 0 ? 'start' : i === xTicks.length - 1 ? 'end' : 'middle'} fontSize="11.5" className="fill-ink/60" fontFamily="var(--font-mono)">
              {dayFmt.format(new Date(t))}
            </text>
          ))}

          {firstReal && (
            <g>
              <line x1={x(firstReal.t)} x2={x(firstReal.t)} y1={PAD.t - 8} y2={H - PAD.b} stroke="currentColor" strokeOpacity="0.25" />
              <text x={x(firstReal.t) - 6} y={PAD.t - 12} textAnchor="end" fontSize="11.5" className="fill-ink/60" fontFamily="var(--font-mono)">
                {w < 420 ? "organizer rows" : `organizer rows from ${dayFmt.format(new Date(firstReal.t))}`} ›
              </text>
            </g>
          )}

          {present.map((k) => (
            <path key={k} d={paths[k]} fill="none" stroke={PROV_COLOR[k]} strokeWidth="2.25" strokeLinecap="round" strokeLinejoin="round" />
          ))}

          {pts.map((p, i) =>
            p.prov !== 'generated' || p.flagged ? (
              <circle key={i} cx={x(p.t)} cy={y(p.v)} r="4" fill={PROV_COLOR[p.prov]} stroke="var(--color-surface)" strokeWidth="2" />
            ) : null,
          )}
          {pts.map((p, i) =>
            p.flagged ? (
              <g key={`f${i}`}>
                <circle cx={x(p.t)} cy={y(p.v)} r="8" fill="none" stroke="var(--color-warn)" strokeWidth="2" />
                <text
                  x={Math.min(Math.max(x(p.t), PAD.l + 60), w - PAD.r)}
                  y={y(p.v) + (p.v > (y0 + y1) / 2 ? 24 : -14)}
                  textAnchor={x(p.t) > w - PAD.r - 60 ? 'end' : 'middle'}
                  fontSize="11.5" fontWeight="600" className="fill-ink/80" fontFamily="var(--font-mono)">
                  {p.m.data_quality_flags.join(' | ')}
                </text>
              </g>
            ) : null,
          )}

          {hp && (
            <g pointerEvents="none">
              <line x1={x(hp.t)} x2={x(hp.t)} y1={PAD.t} y2={H - PAD.b} stroke="currentColor" strokeOpacity="0.35" />
              <circle cx={x(hp.t)} cy={y(hp.v)} r="5.5" fill={PROV_COLOR[hp.prov]} stroke="var(--color-surface)" strokeWidth="2" />
            </g>
          )}
          <rect x={PAD.l} y={PAD.t} width={w - PAD.l - PAD.r} height={H - PAD.t - PAD.b} fill="transparent" onPointerDown={pick} onPointerMove={pick} onPointerLeave={() => setHover(null)} style={{ touchAction: "pan-y" }} />
        </svg>

        {hp && (
          <div
            className="tag pointer-events-none absolute z-10 w-56 rounded-xl px-3.5 py-3"
            style={{ left: Math.min(Math.max(x(hp.t) - 112, 0), w - 224), top: Math.max(0, y(hp.v) - 118) }}
            role="status"
          >
            <p className="font-display text-[20px] leading-none font-semibold">
              {fmtNum(hp.v, 2)} <span className="font-mono text-[12px] font-medium text-ink/60">{metric.unit}</span>
            </p>
            <p className="mt-1.5 text-[12.5px] text-ink/65">{fmtStamp(hp.m.ts)}</p>
            <p className="mt-2 flex items-center gap-2 text-[12.5px] text-ink/75">
              <span className="h-0.5 w-4 rounded-full" style={{ background: PROV_COLOR[hp.prov] }} />
              {SOURCE_LABEL[hp.m.source] ?? hp.m.source}
            </p>
            <p className="mt-1 font-mono text-[11.5px] text-ink/65">flags: {hp.m.data_quality_flags.join(', ')}</p>
          </div>
        )}
      </div>
    </div>
  )
}
