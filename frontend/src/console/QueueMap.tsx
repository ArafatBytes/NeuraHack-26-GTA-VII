import { Canvas, useFrame, useThree } from '@react-three/fiber'
import { Component, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import * as THREE from 'three'
import type { Dma } from './api'
import { BAND_COLOR, BAND_LABEL, f2, shortId, type Band, type QueueItem } from './queue'

/**
 * 2.5D map of the queue. Everything drawn is data: each DMA's polygon from /api/dmas, extruded by its
 * priority and coloured by its confidence band, and each critical site as a pin. There are no map
 * tiles. Positions are projected from lon/lat to metres around the centre of the area (equirectangular,
 * exact enough over ~20 km). The one visual liberty: a DMA is about 550 m wide against a 20 km map, so
 * every footprint is enlarged by the same factor about its own centroid, as far as neighbours stay apart
 * (the factor is reported in the caption).
 */

/* ---------- geometry (shared by the 3D scene and the 2D fallback) ---------- */

const R_EARTH = 6_371_008.8
const SCENE = 12 // the longer side of the map spans this many scene units
const FOOTPRINT = 0.11 // an enlarged footprint should span about this share of the map's longer side...
const GAP = 0.15 // ...unless that makes neighbours overlap: then shrink until this share of a footprint separates them
const HEIGHT = 2.2 // scene units of extrusion at priority 1.0
const MIN_HEIGHT = 0.12 // so a DMA with priority 0 is still a visible slab
const GRID_M = 2_000

type Pt = [number, number] // [east, north] in scene units
type Site = { id: string; name: string; type: string; at: Pt }
type Area = { item: QueueItem; ring: Pt[]; at: Pt; generated: boolean; sites: Site[] }
type Geo = { areas: Area[]; w: number; h: number; k: number; unitM: number; generated: number }

function buildGeo(items: QueueItem[], dmas: Dma[]): Geo | null {
  const byId = new Map(dmas.map((d) => [d.dma_id, d]))
  const rows = items.flatMap((item) => {
    const d = byId.get(item.dma_id)
    return d?.boundary ? [{ item, d, ring: d.boundary.geometry.coordinates[0] }] : []
  })
  if (!rows.length) return null

  const lons = rows.flatMap((r) => r.ring.map((p) => p[0]))
  const lats = rows.flatMap((r) => r.ring.map((p) => p[1]))
  const lon0 = (Math.min(...lons) + Math.max(...lons)) / 2
  const lat0 = (Math.min(...lats) + Math.max(...lats)) / 2
  const mx = (lon: number) => (((lon - lon0) * Math.PI) / 180) * R_EARTH * Math.cos((lat0 * Math.PI) / 180)
  const my = (lat: number) => (((lat - lat0) * Math.PI) / 180) * R_EARTH
  const extentM = Math.max(Math.max(...lons.map(mx)) - Math.min(...lons.map(mx)), Math.max(...lats.map(my)) - Math.min(...lats.map(my)), 1)
  const unitM = extentM / SCENE
  // each ring's box in metres relative to its centroid, the point it is enlarged about
  const boxes = rows.map(({ item, ring }) => {
    const cx = mx(item.centroid[1])
    const cy = my(item.centroid[0])
    const xs = ring.map((p) => mx(p[0]) - cx)
    const ys = ring.map((p) => my(p[1]) - cy)
    return { cx, cy, x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) }
  })
  const widest = Math.max(...boxes.map((b) => Math.max(b.x1 - b.x0, b.y1 - b.y0)))
  // enlarging must never make two DMAs look like they share ground: keep a gap of GAP x the enlarged footprint
  const clash = (k: number) => {
    const g = GAP * k * widest
    return boxes.some((a, i) => boxes.some((b, j) => j > i && a.cx + k * a.x0 < b.cx + k * b.x1 + g && b.cx + k * b.x0 < a.cx + k * a.x1 + g && a.cy + k * a.y0 < b.cy + k * b.y1 + g && b.cy + k * b.y0 < a.cy + k * a.y1 + g))
  }
  let k = Math.min(8, Math.max(1, (FOOTPRINT * extentM) / widest))
  while (k > 1 && clash(k)) k = Math.max(1, k * 0.97)

  const areas = rows.map(({ item, d, ring }) => {
    const c: Pt = [mx(item.centroid[1]), my(item.centroid[0])]
    // scale about the centroid by k, then convert metres to scene units
    const rel = (lon: number, lat: number): Pt => [((mx(lon) - c[0]) * k) / unitM, ((my(lat) - c[1]) * k) / unitM]
    return {
      item,
      ring: ring.map((p) => rel(p[0], p[1])),
      at: [c[0] / unitM, c[1] / unitM] as Pt,
      generated: d.boundary!.generated,
      sites: d.critical_sites.map((s) => ({ id: s.site_id, name: s.name, type: s.site_type, at: rel(s.lon, s.lat) })),
    }
  })
  const xs = areas.flatMap((a) => a.ring.map((p) => a.at[0] + p[0]))
  const ys = areas.flatMap((a) => a.ring.map((p) => a.at[1] + p[1]))
  const w = Math.max(...xs) - Math.min(...xs)
  const h = Math.max(...ys) - Math.min(...ys)
  return { areas, w, h, k, unitM, generated: areas.filter((a) => a.generated).length }
}

const heightOf = (priority: number) => MIN_HEIGHT + Math.max(0, Math.min(1, priority)) * HEIGHT

/* ---------- theme ---------- */

/** The map follows the console's theme, which lives on <html data-theme>. */
function useDark() {
  const [dark, setDark] = useState(() => document.documentElement.dataset.theme === 'dark')
  useEffect(() => {
    const mo = new MutationObserver(() => setDark(document.documentElement.dataset.theme === 'dark'))
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    return () => mo.disconnect()
  }, [])
  return dark
}

/** Three.js needs concrete colours: read the same tokens the rest of the UI uses. */
function readTokens(dark: boolean) {
  const cs = getComputedStyle(document.documentElement)
  const v = (n: string) => cs.getPropertyValue(n).trim()
  return {
    dark,
    band: { high: v('--band-high'), medium: v('--band-medium'), low: v('--band-low') } as Record<Band, string>,
    accent: v('--color-accent'),
    ink: v('--color-ink'),
    panel: v('--color-panel'),
    surface: v('--color-surface'),
    crit: v('--color-crit'),
  }
}

const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches

function webglAvailable() {
  try {
    const c = document.createElement('canvas')
    return !!(c.getContext('webgl2') ?? c.getContext('webgl'))
  } catch {
    return false
  }
}

/* ---------- 3D scene ---------- */

type Tokens = ReturnType<typeof readTokens>
type Hover = { kind: 'dma'; id: string } | { kind: 'site'; id: string; dma: string } | null

/** One DMA: an extruded polygon that grows to its priority, with its critical-site pins standing on top. */
function Prism({ area, selected, hovered, tokens, onSelect, onHover, heights }: { area: Area; selected: boolean; hovered: boolean; tokens: Tokens; onSelect: (id: string) => void; onHover: (h: Hover) => void; heights: RefObject<Map<string, number>> }) {
  const body = useRef<THREE.Mesh>(null)
  const pins = useRef<THREE.Group>(null)
  const halo = useRef<THREE.Mesh>(null)
  const { item } = area
  const shape = useMemo(() => new THREE.Shape(area.ring.map((p) => new THREE.Vector2(p[0], p[1]))), [area.ring])
  const geom = useMemo(() => new THREE.ExtrudeGeometry(shape, { depth: 1, bevelEnabled: false }), [shape])
  const edges = useMemo(() => new THREE.EdgesGeometry(geom), [geom])
  const haloShape = useMemo(() => new THREE.Shape(area.ring.map((p) => new THREE.Vector2(p[0] * 1.5, p[1] * 1.5))), [area.ring])
  useEffect(() => () => (geom.dispose(), edges.dispose()), [geom, edges])

  const target = heightOf(item.priority)
  const band = tokens.band[item.confidence_band]
  useFrame(({ clock }, dt) => {
    if (!body.current) return
    const cur = heights.current.get(item.dma_id) ?? 0.001
    const next = reducedMotion() ? target : cur + (target - cur) * Math.min(1, dt * 4)
    heights.current.set(item.dma_id, next)
    body.current.scale.z = next
    if (pins.current) pins.current.position.y = next
    if (halo.current) (halo.current.material as THREE.MeshBasicMaterial).opacity = 0.5 + (reducedMotion() ? 0 : Math.sin(clock.elapsedTime * 2.4) * 0.18)
  })

  return (
    <group position={[area.at[0], 0, -area.at[1]]}>
      {selected && (
        // a flat accent slab, larger than the footprint, pulsing slowly: the selected DMA's outline
        <mesh ref={halo} rotation-x={-Math.PI / 2} position-y={0.02}>
          <extrudeGeometry args={[haloShape, { depth: 0.03, bevelEnabled: false }]} />
          <meshBasicMaterial color={tokens.accent} transparent opacity={0.4} depthWrite={false} toneMapped={false} />
        </mesh>
      )}
      <mesh
        ref={body}
        geometry={geom}
        rotation-x={-Math.PI / 2}
        position-y={0.03}
        onClick={(e) => (e.stopPropagation(), onSelect(item.dma_id))}
        onPointerOver={(e) => (e.stopPropagation(), onHover({ kind: 'dma', id: item.dma_id }))}
        onPointerOut={() => onHover(null)}
      >
        {/* ExtrudeGeometry group 0 is the caps, group 1 the sides. The caps are unlit and not tone-mapped, so the top of
            every tower is exactly its legend colour; the lit sides are what make it read as 3D. */}
        <meshBasicMaterial attach="material-0" color={band} toneMapped={false} />
        <meshStandardMaterial attach="material-1" color={band} roughness={0.55} metalness={0.05} emissive={band} emissiveIntensity={selected ? 0.55 : hovered ? 0.35 : 0.08} />
        <lineSegments geometry={edges}>
          <lineBasicMaterial color={selected ? tokens.accent : tokens.ink} transparent opacity={selected ? 1 : 0.45} />
        </lineSegments>
      </mesh>
      <group ref={pins} position-y={0.03}>
        {area.sites.map((s) => (
          <group key={s.id} position={[s.at[0], 0, -s.at[1]]}>
            <mesh position-y={0.22}>
              <cylinderGeometry args={[0.012, 0.012, 0.44, 6]} />
              <meshBasicMaterial color={tokens.ink} />
            </mesh>
            <mesh position-y={0.5}>
              <sphereGeometry args={[0.09, 14, 14]} />
              <meshStandardMaterial color={tokens.crit} emissive={tokens.crit} emissiveIntensity={0.5} />
            </mesh>
            <mesh position-y={0.4} onPointerOver={(e) => (e.stopPropagation(), onHover({ kind: 'site', id: s.id, dma: item.dma_id }))} onPointerOut={() => onHover(null)}>
              <sphereGeometry args={[0.24, 8, 8]} />
              <meshBasicMaterial transparent opacity={0} depthWrite={false} />
            </mesh>
          </group>
        ))}
      </group>
    </group>
  )
}

/** Fits the camera to the map and pins one DOM label above each DMA by projecting its prism top to the screen. */
function Rig({ geo, tags, heights, children }: { geo: Geo; tags: RefObject<(HTMLDivElement | null)[]>; heights: RefObject<Map<string, number>>; children: ReactNode }) {
  const group = useRef<THREE.Group>(null)
  const v = useMemo(() => new THREE.Vector3(), [])
  const { camera, size } = useThree()

  useEffect(() => {
    const cam = camera as THREE.OrthographicCamera
    const sinEl = 0.57 // camera elevation of about 35 degrees (see the Canvas camera position)
    cam.zoom = Math.min(size.width / (geo.w * 1.5 + 1), size.height / (geo.h * sinEl * 1.1 + HEIGHT * 0.82 + 1.5))
    cam.updateProjectionMatrix()
  }, [camera, size, geo])

  useFrame(({ pointer, clock }, dt) => {
    const g = group.current
    if (!g) return
    const still = reducedMotion()
    const k = Math.min(1, dt * 2.5)
    g.rotation.y += ((still ? 0 : pointer.x * 0.28 + Math.sin(clock.elapsedTime * 0.15) * 0.04) - g.rotation.y) * k
    g.rotation.x += ((still ? 0 : -pointer.y * 0.05) - g.rotation.x) * k
    g.updateWorldMatrix(true, false)
    // project every prism top, then keep the labels from sitting on top of each other
    const placed: { x: number; y: number; w: number; h: number }[] = []
    const order = geo.areas.map((a, i) => ({ a, el: tags.current[i] })).filter((t): t is { a: Area; el: HTMLDivElement } => !!t.el)
    const pos = order.map(({ a, el }) => {
      v.set(a.at[0], (heights.current.get(a.item.dma_id) ?? 0.1) + 0.1, -a.at[1]).applyMatrix4(g.matrixWorld).project(camera)
      return { el, x: Math.min(Math.max(((v.x + 1) / 2) * size.width, el.offsetWidth / 2 + 4), size.width - el.offsetWidth / 2 - 4), y: ((1 - v.y) / 2) * size.height }
    })
    pos.sort((p, q) => q.y - p.y) // southernmost (lowest on screen) first; a clash pushes the northern label up
    for (const p of pos) {
      const w = p.el.offsetWidth
      const h = p.el.offsetHeight
      for (const o of placed) if (Math.abs(p.x - o.x) < (w + o.w) / 2 && p.y > o.y - o.h - 2 && p.y - h < o.y + 2) p.y = o.y - o.h - 3
      p.y = Math.max(p.y, h + 4)
      placed.push({ x: p.x, y: p.y, w, h })
      p.el.style.transform = `translate(${p.x}px, ${p.y}px) translate(-50%, -100%)`
      p.el.style.visibility = 'visible'
    }
  })
  return <group ref={group}>{children}</group>
}

/** Ground grid with one line every GRID_M metres, so the map has a scale. */
function Grid({ w, h, cell, color }: { w: number; h: number; cell: number; color: string }) {
  const geom = useMemo(() => {
    const pts: number[] = []
    for (let x = 0; x <= w / 2; x += cell) for (const sx of x ? [x, -x] : [0]) pts.push(sx, 0, -h / 2, sx, 0, h / 2)
    for (let z = 0; z <= h / 2; z += cell) for (const sz of z ? [z, -z] : [0]) pts.push(-w / 2, 0, sz, w / 2, 0, sz)
    return new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(pts, 3))
  }, [w, h, cell])
  useEffect(() => () => geom.dispose(), [geom])
  return (
    <lineSegments geometry={geom}>
      <lineBasicMaterial color={color} transparent opacity={0.13} toneMapped={false} />
    </lineSegments>
  )
}

function Scene3D({ geo, selected, onSelect, hover, onHover, tokens }: { geo: Geo; selected: string | null; onSelect: (id: string) => void; hover: Hover; onHover: (h: Hover) => void; tokens: Tokens }) {
  const { dark } = tokens
  const tags = useRef<(HTMLDivElement | null)[]>([])
  const heights = useRef(new Map<string, number>())
  // pause rendering while the map is scrolled out of view
  const wrap = useRef<HTMLDivElement>(null)
  const [inView, setInView] = useState(true)
  useEffect(() => {
    const io = new IntersectionObserver(([e]) => setInView(e.isIntersecting))
    io.observe(wrap.current!)
    return () => io.disconnect()
  }, [])
  const gw = geo.w * 1.35 + 2
  const gh = geo.h * 1.1 + 2

  return (
    <div ref={wrap} className="absolute inset-0">
      <Canvas
        orthographic
        frameloop={inView ? 'always' : 'never'}
        dpr={[1, 1.75]}
        camera={{ position: [0, 9, 12.9], zoom: 30, near: 0.1, far: 80 }}
        gl={{ antialias: true, alpha: true }}
        onCreated={({ camera }) => camera.lookAt(0, 0, 0)}
        style={{ cursor: hover ? 'pointer' : 'auto' }}
      >
        <hemisphereLight args={['#ffffff', tokens.panel, dark ? 0.9 : 1.5]} />
        <directionalLight position={[6, 12, 8]} intensity={dark ? 1.4 : 2.1} color={dark ? '#b9d4ff' : '#fff6e5'} />
        <Rig geo={geo} tags={tags} heights={heights}>
          <mesh rotation-x={-Math.PI / 2} position-y={-0.01}>
            <planeGeometry args={[gw, gh]} />
            <meshBasicMaterial color={tokens.surface} transparent opacity={0.9} toneMapped={false} />
          </mesh>
          <Grid w={gw} h={gh} cell={GRID_M / geo.unitM} color={tokens.ink} />
          {geo.areas.map((a) => (
            <Prism key={a.item.dma_id} area={a} selected={selected === a.item.dma_id} hovered={hover?.kind === 'dma' && hover.id === a.item.dma_id} tokens={tokens} onSelect={onSelect} onHover={onHover} heights={heights} />
          ))}
        </Rig>
      </Canvas>
      {/* rank labels are plain DOM, positioned every frame by Rig; they are click targets too (a tower is narrow on a
          phone), while the queue list stays the keyboard and screen-reader way to select */}
      <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
        {geo.areas.map((a, i) => (
          <MapTag key={a.item.dma_id} area={a} selected={selected === a.item.dma_id} onSelect={onSelect} setRef={(el) => {
              tags.current[i] = el
            }} />
        ))}
      </div>
    </div>
  )
}

function MapTag({ area, selected, onSelect, setRef }: { area: Area; selected: boolean; onSelect: (id: string) => void; setRef?: (el: HTMLDivElement | null) => void }) {
  const { item } = area
  return (
    <div
      ref={setRef}
      onClick={() => onSelect(item.dma_id)}
      className={`tag pointer-events-auto absolute top-0 left-0 flex cursor-pointer items-center gap-1.5 rounded-lg px-2 py-1 whitespace-nowrap will-change-transform ${selected ? 'z-10 ring-2 ring-accent' : ''}`}
      style={{ visibility: 'hidden' }}
    >
      <span className="bg-brand grid size-5 place-items-center rounded-md text-[11px] leading-none font-bold">{item.rank}</span>
      <span className="hidden font-mono text-[10.5px] font-medium tracking-[0.06em] text-ink sm:inline">{shortId(item.dma_id)}</span>
    </div>
  )
}

/* ---------- 2D fallback: the same geometry from above, as SVG ---------- */

function MapSvg({ geo, selected, onSelect, onHover }: { geo: Geo; selected: string | null; onSelect: (id: string) => void; onHover: (h: Hover) => void }) {
  const pad = 1.4
  const minX = Math.min(...geo.areas.flatMap((a) => a.ring.map((p) => a.at[0] + p[0]))) - pad
  const maxY = Math.max(...geo.areas.flatMap((a) => a.ring.map((p) => a.at[1] + p[1]))) + pad
  const W = geo.w + pad * 2
  const H = geo.h + pad * 2
  return (
    <svg viewBox={`${minX} ${-maxY} ${W} ${H}`} className="absolute inset-0 size-full" role="img" aria-label="Top-down map of the DMAs, coloured by confidence band">
      {geo.areas.map((a) => {
        const sel = selected === a.item.dma_id
        const d = a.ring.map((p, i) => `${i ? 'L' : 'M'}${a.at[0] + p[0]},${-(a.at[1] + p[1])}`).join('') + 'Z'
        return (
          <g key={a.item.dma_id} onClick={() => onSelect(a.item.dma_id)} onPointerEnter={() => onHover({ kind: 'dma', id: a.item.dma_id })} onPointerLeave={() => onHover(null)} className="cursor-pointer">
            <path d={d} fill={BAND_COLOR[a.item.confidence_band]} fillOpacity={0.85} stroke={sel ? 'var(--color-accent)' : 'var(--color-ink)'} strokeOpacity={sel ? 1 : 0.4} strokeWidth={sel ? 0.12 : 0.04} />
            <text x={a.at[0]} y={-a.at[1]} textAnchor="middle" dominantBaseline="central" fontSize="0.34" fontWeight="700" fill="var(--color-ink)" fontFamily="var(--font-mono)" stroke="var(--color-surface)" strokeWidth="0.09" paintOrder="stroke">
              #{a.item.rank}
            </text>
            <text x={a.at[0]} y={-a.at[1] + 0.5} textAnchor="middle" fontSize="0.26" fill="var(--color-ink)" fontFamily="var(--font-mono)" stroke="var(--color-surface)" strokeWidth="0.08" paintOrder="stroke">
              {shortId(a.item.dma_id)} · {f2(a.item.priority)}
            </text>
            {a.sites.map((s) => (
              <circle key={s.id} cx={a.at[0] + s.at[0]} cy={-(a.at[1] + s.at[1])} r="0.1" fill="var(--color-crit)" stroke="var(--color-surface)" strokeWidth="0.04" onPointerEnter={() => onHover({ kind: 'site', id: s.id, dma: a.item.dma_id })} />
            ))}
          </g>
        )
      })}
    </svg>
  )
}

/* ---------- shell ---------- */

/** If the WebGL context cannot be created or the scene throws, fall back to the SVG. */
class SceneBoundary extends Component<{ onFail: () => void; children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  componentDidCatch() {
    this.props.onFail()
  }
  render() {
    return this.state.failed ? null : this.props.children
  }
}

export default function QueueMap({ items, dmas, selected, onSelect, className = '' }: { items: QueueItem[]; dmas: Dma[] | null; selected: string | null; onSelect: (dmaId: string) => void; className?: string }) {
  const dark = useDark()
  // the CSS tokens change when the theme does, so `dark` is the cache key
  const tokens = useMemo(() => readTokens(dark), [dark])
  const geo = useMemo(() => (dmas ? buildGeo(items, dmas) : null), [items, dmas])
  const [webgl, setWebgl] = useState(webglAvailable)
  const [hover, setHover] = useState<Hover>(null)

  const hoverText = (() => {
    if (!geo || !hover) return null
    if (hover.kind === 'dma') {
      const it = items.find((i) => i.dma_id === hover.id)
      return it && `#${it.rank} ${it.dma_id} · ${it.name} · priority ${f2(it.priority)} · ${BAND_LABEL[it.confidence_band].toLowerCase()} confidence ${f2(it.confidence)}`
    }
    const s = geo.areas.find((a) => a.item.dma_id === hover.dma)?.sites.find((x) => x.id === hover.id)
    return s && `Critical site: ${s.name} (${s.type.replace(/_/g, ' ')}) in ${hover.dma}`
  })()

  const caption = geo && `Positions to scale. Footprints enlarged ×${geo.k.toFixed(1)} for legibility. ${geo.generated} of ${geo.areas.length} outlines are generated squares, not organizer polygons.`
  return (
    <div>
      <div className={`card relative overflow-hidden rounded-3xl ${className}`}>
        <div className="absolute inset-0" style={{ background: 'radial-gradient(ellipse 80% 70% at 50% 40%, color-mix(in srgb, var(--color-accent) 8%, transparent), transparent 75%)' }} />
        {!geo ? (
          <div className="absolute inset-0 grid place-items-center font-mono text-[11px] text-ink/50">{dmas ? 'No DMA boundaries to draw' : 'Loading DMA boundaries…'}</div>
        ) : webgl ? (
          <SceneBoundary onFail={() => setWebgl(false)}>
            <Scene3D geo={geo} selected={selected} onSelect={onSelect} hover={hover} onHover={setHover} tokens={tokens} />
          </SceneBoundary>
        ) : (
          <MapSvg geo={geo} selected={selected} onSelect={onSelect} onHover={setHover} />
        )}

        <div className="pointer-events-none absolute top-3 left-3 flex max-w-[calc(100%-4.5rem)] flex-col gap-1.5">
          <p className="label glass hidden rounded-lg px-2.5 py-1 text-[10.5px] tracking-[0.1em] sm:block">{webgl ? 'Height = priority' : 'Top-down view (WebGL unavailable)'} · colour = confidence</p>
          {hoverText && <p className="glass rounded-lg px-2.5 py-1 text-[12px] font-medium text-ink">{hoverText}</p>}
        </div>
        <p className="glass pointer-events-none absolute top-3 right-3 grid size-9 place-items-center rounded-full font-mono text-[11px] font-bold text-ink/70" title="North is up" aria-label="North is up">
          N
        </p>
        <div className="pointer-events-none absolute right-3 bottom-3 left-3 flex flex-wrap items-end justify-between gap-2">
          <div className="glass flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg px-2.5 py-1.5 text-[11px] text-ink/75">
            {(['high', 'medium', 'low'] as Band[]).map((b) => (
              <span key={b} className="flex items-center gap-1.5">
                <span className="size-2.5 rounded-sm border border-ink/25" style={{ background: BAND_COLOR[b] }} />
                {BAND_LABEL[b]}
              </span>
            ))}
            <span className="flex items-center gap-1.5">
              <span className="size-2.5 rounded-full" style={{ background: 'var(--color-crit)' }} />
              Critical site
            </span>
          </div>
          {caption && <p className="glass hidden max-w-[26rem] rounded-lg px-2.5 py-1.5 text-[10.5px] leading-snug text-ink/60 sm:block">{caption}</p>}
        </div>
      </div>
      {caption && <p className="mt-2 text-[11px] leading-snug text-ink/55 sm:hidden">{caption}</p>}
    </div>
  )
}
