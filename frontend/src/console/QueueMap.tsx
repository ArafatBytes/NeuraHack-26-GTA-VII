import { Canvas, useFrame, useThree } from '@react-three/fiber'
import { ArrowUp, MapPinOff } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { Component, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import * as THREE from 'three'
import { EASE } from '../shared'
import type { Dma } from './api'
import { BAND_COLOR, BAND_LABEL, f2, human, shortId, type Band, type QueueItem } from './queue'
import { EmptyState, Skeleton } from './ui'

/**
 * 2.5D map of the queue. Everything drawn as data is data: each DMA's polygon from /api/dmas, extruded by its
 * priority and coloured by its confidence band, and each critical site as a pin. The ground plate, soft shadows
 * and grid are neutral scenery: the grid is a scale (one line per 2 km), the plate has no streets or buildings.
 * Positions are projected from lon/lat to metres around the centre of the area (equirectangular, exact enough
 * over ~20 km). The one visual liberty: a DMA is about 550 m wide against a 20 km map, so every footprint is
 * enlarged by the same factor about its own centroid, as far as neighbours stay apart (the factor is in the caption).
 */

/* ---------- geometry (shared by the 3D scene and the 2D fallback) ---------- */

const R_EARTH = 6_371_008.8
const SCENE = 12 // the longer side of the map spans this many scene units
const FOOTPRINT = 0.14 // an enlarged footprint should span about this share of the map's longer side...
const GAP = 0.08 // ...unless that makes neighbours overlap: then shrink until this share of a footprint separates them
const HEIGHT = 2.2 // scene units of extrusion at priority 1.0
const MIN_HEIGHT = 0.12 // so a DMA with priority 0 is still a visible slab
const LIFT = 0.14 // how far the selected DMA rises off the plate
const PIN = 0.62 // pin stem plus head, above the roof
const MARGIN = 0.9 // plate border around the outermost footprint
const GRID_M = 2_000

type Pt = [number, number] // [east, north] in scene units
type Site = { id: string; name: string; type: string; at: Pt }
type Area = { item: QueueItem; ring: Pt[]; at: Pt; generated: boolean; sites: Site[] }
type Geo = { areas: Area[]; w: number; h: number; k: number; unitM: number; generated: number }

const heightOf = (priority: number) => MIN_HEIGHT + Math.max(0, Math.min(1, priority)) * HEIGHT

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
  // centre the drawing on the middle of its bounding box
  const xs = areas.flatMap((a) => a.ring.map((p) => a.at[0] + p[0]))
  const ys = areas.flatMap((a) => a.ring.map((p) => a.at[1] + p[1]))
  const cx = (Math.max(...xs) + Math.min(...xs)) / 2
  const cy = (Math.max(...ys) + Math.min(...ys)) / 2
  for (const a of areas) a.at = [a.at[0] - cx, a.at[1] - cy]
  return { areas, w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys), k, unitM, generated: areas.filter((a) => a.generated).length }
}

const tagText = (it: QueueItem) => `Rank ${it.rank}, ${it.dma_id}, ${it.name}, priority ${f2(it.priority)}, ${BAND_LABEL[it.confidence_band].toLowerCase()} confidence ${f2(it.confidence)}`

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
  const accent = v('--color-accent')
  return {
    dark,
    band: { high: v('--band-high'), medium: v('--band-medium'), low: v('--band-low') } as Record<Band, string>,
    accent,
    ink: v('--color-ink'),
    panel: v('--color-panel'),
    crit: v('--color-crit'),
    // neutral ground: the card colour with a little of the accent in it
    plate: new THREE.Color(v('--color-surface')).lerp(new THREE.Color(accent), dark ? 0.06 : 0.11),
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
const activeDma = (h: Hover) => (h ? (h.kind === 'dma' ? h.id : h.dma) : null)

/** One DMA: an extruded polygon that grows to its priority and rises when selected, with its critical-site pins on top. */
function Prism({ area, selected, hovered, tokens, onSelect, onHover, tops }: { area: Area; selected: boolean; hovered: boolean; tokens: Tokens; onSelect: (id: string) => void; onHover: (h: Hover) => void; tops: RefObject<Map<string, number>> }) {
  const body = useRef<THREE.Mesh>(null)
  const pins = useRef<THREE.Group>(null)
  const halo = useRef<THREE.Mesh>(null)
  const anim = useRef({ h: 0.001, lift: 0, sel: 0 })
  const { item } = area
  const shape = useMemo(() => new THREE.Shape(area.ring.map((p) => new THREE.Vector2(p[0], p[1]))), [area.ring])
  const geom = useMemo(() => new THREE.ExtrudeGeometry(shape, { depth: 1, bevelEnabled: false }), [shape])
  const edges = useMemo(() => new THREE.EdgesGeometry(geom), [geom])
  const haloGeom = useMemo(() => new THREE.ExtrudeGeometry(new THREE.Shape(area.ring.map((p) => new THREE.Vector2(p[0] * 1.7, p[1] * 1.7))), { depth: 0.02, bevelEnabled: false }), [area.ring])
  useEffect(() => () => (geom.dispose(), edges.dispose(), haloGeom.dispose()), [geom, edges, haloGeom])

  const target = heightOf(item.priority)
  const band = tokens.band[item.confidence_band]
  useFrame(({ invalidate }, dt) => {
    const a = anim.current
    const k = reducedMotion() ? 1 : Math.min(1, Math.min(dt, 0.05) * 6)
    const want = { h: target, lift: selected ? LIFT : 0, sel: selected ? 1 : 0 }
    a.h += (want.h - a.h) * k
    a.lift += (want.lift - a.lift) * k
    a.sel += (want.sel - a.sel) * k
    if (Math.abs(want.h - a.h) > 0.002 || Math.abs(want.lift - a.lift) > 0.002 || Math.abs(want.sel - a.sel) > 0.01) invalidate()
    tops.current.set(item.dma_id, a.h + a.lift)
    if (body.current) {
      body.current.scale.z = a.h
      body.current.position.y = 0.03 + a.lift
    }
    if (pins.current) pins.current.position.y = 0.03 + a.h + a.lift
    if (halo.current) {
      halo.current.visible = a.sel > 0.01
      ;(halo.current.material as THREE.MeshBasicMaterial).opacity = 0.5 * a.sel
    }
  })

  return (
    <group position={[area.at[0], 0, -area.at[1]]}>
      {/* the selected DMA's footprint: a flat accent slab, larger than the DMA, that fades in under it */}
      <mesh ref={halo} geometry={haloGeom} rotation-x={-Math.PI / 2} position-y={0.012} visible={false}>
        <meshBasicMaterial color={tokens.accent} transparent opacity={0} depthWrite={false} toneMapped={false} />
      </mesh>
      <mesh
        ref={body}
        geometry={geom}
        castShadow
        rotation-x={-Math.PI / 2}
        position-y={0.03}
        onClick={(e) => (e.stopPropagation(), onSelect(item.dma_id))}
        onPointerOver={(e) => (e.stopPropagation(), onHover({ kind: 'dma', id: item.dma_id }))}
        onPointerOut={() => onHover(null)}
      >
        {/* ExtrudeGeometry group 0 is the caps, group 1 the sides. The caps are unlit and not tone-mapped, so the top of
            every tower is exactly its legend colour; the lit sides are what make it read as 3D. */}
        <meshBasicMaterial attach="material-0" color={band} toneMapped={false} />
        <meshStandardMaterial attach="material-1" color={band} roughness={0.55} metalness={0.05} emissive={band} emissiveIntensity={selected ? 0.5 : hovered ? 0.32 : 0.06} />
        <lineSegments geometry={edges}>
          <lineBasicMaterial color={selected ? tokens.accent : tokens.ink} transparent opacity={selected ? 1 : 0.4} />
        </lineSegments>
      </mesh>
      <group ref={pins}>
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

/**
 * Fits the orthographic camera so the plate, the towers and their pins fill the card, picking the camera elevation
 * that gives the largest map for the card's shape, then pins one DOM tag above each DMA and the hover card above the
 * active tag by projecting each tower top to the screen. Tags that would overlap are moved apart.
 */
function Stage({ geo, pts, world, tags, card, tops, selected, active, inView, onYaw }: { geo: Geo; pts: THREE.Vector3[]; world: RefObject<THREE.Group | null>; tags: RefObject<(HTMLElement | null)[]>; card: RefObject<HTMLDivElement | null>; tops: RefObject<Map<string, number>>; selected: string | null; active: string | null; inView: boolean; onYaw: (yaw: number) => void }) {
  const v = useMemo(() => new THREE.Vector3(), [])
  const { camera, size, invalidate } = useThree()

  useLayoutEffect(() => {
    const cam = camera as THREE.OrthographicCamera
    const padTop = 44 // room for the tags above the tallest tower
    const padBottom = size.width < 520 ? 14 : size.width < 760 ? 74 : 46 // room for the legend, which sits under the card on phones
    const padSide = 16
    let best: { score: number; zoom: number; el: number; yaw: number; x: number; y: number } | null = null
    // a tall map in a wide card is turned a quarter so its long side runs along the card, but only for a clear gain
    for (const yaw of [0, -Math.PI / 2]) {
      const [c, s] = [Math.cos(yaw), Math.sin(yaw)]
      for (const deg of [34, 26, 42, 50]) {
        const el = (deg * Math.PI) / 180
        const sx = pts.map((p) => p.x * c + p.z * s)
        const sy = pts.map((p) => p.y * Math.cos(el) - (-p.x * s + p.z * c) * Math.sin(el)) // screen-up coordinate for this elevation
        const [x0, x1, y0, y1] = [Math.min(...sx), Math.max(...sx), Math.min(...sy), Math.max(...sy)]
        const zoom = Math.min((size.width - 2 * padSide) / (x1 - x0), (size.height - padTop - padBottom) / (y1 - y0))
        const score = zoom * (yaw ? 0.9 : 1) * (deg === 34 ? 1 : 0.96)
        if (!best || score > best.score) best = { score, zoom, el, yaw, x: (x0 + x1) / 2, y: (y0 + y1) / 2 + (padTop - padBottom) / 2 / zoom }
      }
    }
    if (!best) return
    const { zoom, el, x, y, yaw } = best
    if (world.current) {
      world.current.rotation.y = yaw
      world.current.updateMatrixWorld(true)
    }
    onYaw(yaw)
    const t = new THREE.Vector3(x, y * Math.cos(el), -y * Math.sin(el)) // the point that sits at the middle of the card
    cam.position.copy(t).add(new THREE.Vector3(0, Math.sin(el), Math.cos(el)).multiplyScalar(30))
    cam.zoom = zoom
    cam.near = 0.1
    cam.far = 80
    cam.lookAt(t)
    cam.updateProjectionMatrix()
    cam.updateMatrixWorld()
    invalidate()
  }, [camera, size, pts, invalidate, inView, world, onYaw])

  useFrame(() => {
    const els = tags.current
    const rows = geo.areas.flatMap((a, i) => {
      const el = els[i]
      if (!el) return []
      const top = (tops.current.get(a.item.dma_id) ?? 0.1) + 0.03 + (a.sites.length ? PIN + 0.12 : 0.12)
      v.set(a.at[0], top, -a.at[1]).applyMatrix4(world.current!.matrixWorld).project(camera)
      const w = el.offsetWidth
      const h = el.offsetHeight
      return [{ id: a.item.dma_id, el, w, h, x: Math.min(Math.max(((v.x + 1) / 2) * size.width, w / 2 + 4), size.width - w / 2 - 4), y: ((1 - v.y) / 2) * size.height }]
    })
    // the selected tag keeps its true place, the hovered one next, the rest from the southernmost up; a clash moves a tag up or down, whichever is nearer
    const rank = (r: { id: string; y: number }) => (r.id === selected ? -2e6 : r.id === active ? -1e6 : -r.y)
    rows.sort((p, q) => rank(p) - rank(q))
    const placed: typeof rows = []
    for (const p of rows) {
      // a tag stays at its tower unless it would cover a placed one: then it takes the nearest free spot just above or below a placed tag
      const clash = (y: number) => placed.some((o) => Math.abs(p.x - o.x) < (p.w + o.w) / 2 + 3 && y > o.y - o.h - 3 && y - p.h < o.y + 3)
      const spots = [p.y, ...placed.flatMap((o) => [o.y - o.h - 4, o.y + p.h + 4])].filter((y) => y >= p.h + 4 && y <= size.height - 4 && !clash(y))
      const home = p.y
      if (clash(home)) p.y = spots.sort((a, b) => Math.abs(a - home) - Math.abs(b - home))[0] ?? home
      p.y = Math.min(Math.max(p.y, p.h + 4), size.height - 4)
      placed.push(p)
      p.el.style.transform = `translate(${p.x}px, ${p.y}px) translate(-50%, -100%)`
      p.el.style.visibility = 'visible'
    }
    const c = card.current
    const home = placed.find((p) => p.id === active)
    if (c && home) {
      const cw = c.offsetWidth
      const ch = c.offsetHeight
      const x = Math.min(Math.max(home.x, cw / 2 + 4), size.width - cw / 2 - 4)
      const above = home.y - home.h - 8 - ch >= 4
      c.style.transform = above ? `translate(${x}px, ${home.y - home.h - 8}px) translate(-50%, -100%)` : `translate(${x}px, ${Math.min(home.y + 8, size.height - ch - 4)}px) translate(-50%, 0)`
    }
  })
  return null
}

/** The plate under the DMAs: a rounded slab (unlit top, lit sides) with a grid line every GRID_M metres as the scale. */
function Plate({ w, h, cell, tokens }: { w: number; h: number; cell: number; tokens: Tokens }) {
  const geom = useMemo(() => {
    const r = 0.55
    const s = new THREE.Shape()
    s.moveTo(-w / 2 + r, -h / 2)
    s.lineTo(w / 2 - r, -h / 2)
    s.quadraticCurveTo(w / 2, -h / 2, w / 2, -h / 2 + r)
    s.lineTo(w / 2, h / 2 - r)
    s.quadraticCurveTo(w / 2, h / 2, w / 2 - r, h / 2)
    s.lineTo(-w / 2 + r, h / 2)
    s.quadraticCurveTo(-w / 2, h / 2, -w / 2, h / 2 - r)
    s.lineTo(-w / 2, -h / 2 + r)
    s.quadraticCurveTo(-w / 2, -h / 2, -w / 2 + r, -h / 2)
    return new THREE.ExtrudeGeometry(s, { depth: 0.2, bevelEnabled: false })
  }, [w, h])
  const grid = useMemo(() => {
    const pts: number[] = []
    const gx = w / 2 - 0.35
    const gz = h / 2 - 0.35
    for (let x = 0; x <= gx; x += cell) for (const sx of x ? [x, -x] : [0]) pts.push(sx, 0, -gz, sx, 0, gz)
    for (let z = 0; z <= gz; z += cell) for (const sz of z ? [z, -z] : [0]) pts.push(-gx, 0, sz, gx, 0, sz)
    return new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(pts, 3))
  }, [w, h, cell])
  useEffect(() => () => (geom.dispose(), grid.dispose()), [geom, grid])
  const side = tokens.plate.clone().multiplyScalar(tokens.dark ? 0.7 : 0.82)
  return (
    <>
      <mesh geometry={geom} rotation-x={-Math.PI / 2} position-y={-0.2}>
        <meshBasicMaterial attach="material-0" color={tokens.plate} toneMapped={false} />
        <meshStandardMaterial attach="material-1" color={side} roughness={1} />
      </mesh>
      <lineSegments geometry={grid} position-y={0.004}>
        <lineBasicMaterial color={tokens.ink} transparent opacity={tokens.dark ? 0.16 : 0.1} toneMapped={false} />
      </lineSegments>
      <mesh rotation-x={-Math.PI / 2} position-y={0.002} receiveShadow>
        <planeGeometry args={[w, h]} />
        <shadowMaterial opacity={tokens.dark ? 0.5 : 0.17} />
      </mesh>
    </>
  )
}

function Scene3D({ geo, selected, onSelect, hover, onHover, tokens }: { geo: Geo; selected: string | null; onSelect: (id: string) => void; hover: Hover; onHover: (h: Hover) => void; tokens: Tokens }) {
  const { dark } = tokens
  const tags = useRef<(HTMLElement | null)[]>([])
  const card = useRef<HTMLDivElement>(null)
  const tops = useRef(new Map<string, number>())
  const active = activeDma(hover)
  const world = useRef<THREE.Group>(null)
  const [yaw, setYaw] = useState(0)
  // pause rendering while the map is scrolled out of view
  const wrap = useRef<HTMLDivElement>(null)
  const [inView, setInView] = useState(true)
  useEffect(() => {
    const io = new IntersectionObserver(([e]) => setInView(e.isIntersecting))
    io.observe(wrap.current!)
    return () => io.disconnect()
  }, [])
  const pw = geo.w + MARGIN * 2
  const ph = geo.h + MARGIN * 2
  // what the camera must keep in view: the plate corners, and every footprint corner at the top of its tower (and pin)
  const pts = useMemo(
    () => [
      ...[-1, 1].flatMap((sx) => [-1, 1].map((sz) => new THREE.Vector3((sx * pw) / 2, 0, (sz * ph) / 2))),
      ...geo.areas.flatMap((a) => a.ring.map((p) => new THREE.Vector3(a.at[0] + p[0], heightOf(a.item.priority) + LIFT + (a.sites.length ? PIN : 0), -(a.at[1] + p[1])))),
    ],
    [geo, pw, ph],
  )
  const radius = Math.hypot(pw, ph) / 2

  return (
    <div ref={wrap} className="absolute inset-0">
      <Canvas orthographic shadows frameloop={inView ? 'demand' : 'never'} dpr={[1, 1.75]} camera={{ position: [0, 9, 13], zoom: 30, near: 0.1, far: 80 }} gl={{ antialias: true, alpha: true }} style={{ cursor: hover ? 'pointer' : 'auto' }}>
        <hemisphereLight args={['#ffffff', tokens.panel, dark ? 0.9 : 1.5]} />
        <directionalLight
          position={[4, 14, 6]}
          intensity={dark ? 1.4 : 2.1}
          color={dark ? '#b9d4ff' : '#fff6e5'}
          castShadow
          shadow-mapSize={[1024, 1024]}
          shadow-camera-left={-radius}
          shadow-camera-right={radius}
          shadow-camera-top={radius}
          shadow-camera-bottom={-radius}
          shadow-camera-near={1}
          shadow-camera-far={40}
          shadow-bias={-0.0004}
        />
        <group ref={world}>
          <Plate w={pw} h={ph} cell={GRID_M / geo.unitM} tokens={tokens} />
          {geo.areas.map((a) => (
            <Prism key={a.item.dma_id} area={a} selected={selected === a.item.dma_id} hovered={active === a.item.dma_id} tokens={tokens} onSelect={onSelect} onHover={onHover} tops={tops} />
          ))}
        </group>
        <Stage geo={geo} pts={pts} world={world} tags={tags} card={card} tops={tops} selected={selected} active={active} inView={inView} onYaw={setYaw} />
      </Canvas>
      <Compass deg={(-yaw * 180) / Math.PI} />
      {/* tags are plain DOM, positioned every frame by Stage; real buttons, so the map can be driven from the keyboard */}
      <div className="pointer-events-none absolute inset-0 overflow-hidden">
        {geo.areas.map((a, i) => (
          <MapTag
            key={a.item.dma_id}
            area={a}
            selected={selected === a.item.dma_id}
            onSelect={onSelect}
            onHover={onHover}
            setRef={(el) => {
              tags.current[i] = el
            }}
          />
        ))}
        <div ref={card} className="pointer-events-none absolute top-0 left-0 z-20">
          <HoverCard hover={hover} geo={geo} />
        </div>
      </div>
    </div>
  )
}

function MapTag({ area, selected, onSelect, onHover, setRef }: { area: Area; selected: boolean; onSelect: (id: string) => void; onHover: (h: Hover) => void; setRef?: (el: HTMLButtonElement | null) => void }) {
  const { item } = area
  return (
    <button
      ref={setRef}
      type="button"
      aria-pressed={selected}
      aria-label={tagText(item)}
      onClick={() => onSelect(item.dma_id)}
      onMouseEnter={() => onHover({ kind: 'dma', id: item.dma_id })}
      onMouseLeave={() => onHover(null)}
      onFocus={() => onHover({ kind: 'dma', id: item.dma_id })}
      onBlur={() => onHover(null)}
      className={`tag pointer-events-auto absolute top-0 left-0 flex max-w-56 cursor-pointer items-center gap-1.5 rounded-xl px-1.5 py-1 text-left whitespace-nowrap transition-[border-color,box-shadow] duration-200 will-change-transform after:absolute after:-inset-2 after:content-[''] hover:border-accent/50 focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none ${selected ? 'z-10 ring-2 ring-accent' : ''}`}
      style={{ visibility: 'hidden' }}
    >
      <span className={`grid size-6 shrink-0 place-items-center rounded-lg font-mono text-[12px] leading-none font-bold ${selected ? 'bg-brand' : 'bg-ink/10 text-ink'}`}>{item.rank}</span>
      <span className="min-w-0 pr-1">
        <span className={`font-mono text-[11.5px] font-semibold tracking-[0.04em] text-ink ${selected ? 'block' : 'hidden sm:block'}`}>{shortId(item.dma_id)}</span>
        {selected && <span className="hidden max-w-44 truncate sm:block text-[12px] leading-tight text-ink/65">{item.name}</span>}
      </span>
    </button>
  )
}

/** North arrow. The map turns a quarter when that makes it larger, so the arrow turns with it. */
function Compass({ deg }: { deg: number }) {
  return (
    <p className="glass pointer-events-none absolute top-3 right-3 flex h-9 items-center gap-1 rounded-full pr-3 pl-2.5 font-mono text-[12px] font-bold text-ink/75" aria-label={deg ? 'North is to the right' : 'North is up'}>
      <ArrowUp className="size-4 transition-transform duration-300" style={{ transform: `rotate(${deg}deg)` }} aria-hidden="true" />N
    </p>
  )
}

/** Name, rank, priority, confidence band and pattern of the DMA under the pointer or focus (or the critical site under it). */
function HoverCard({ hover, geo }: { hover: Hover; geo: Geo }) {
  const area = hover && geo.areas.find((a) => a.item.dma_id === activeDma(hover))
  const site = hover?.kind === 'site' ? area?.sites.find((s) => s.id === hover.id) : null
  const it = area && area.item
  return (
    <AnimatePresence>
      {it && (
        <motion.div key={hover!.kind + activeDma(hover)} initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ duration: 0.18, ease: EASE }} className="glass w-60 rounded-2xl px-3.5 py-3 text-left">
          {site ? (
            <>
              <p className="label flex items-center gap-1.5">
                <span className="size-2 rounded-full" style={{ background: 'var(--color-crit)' }} />
                Critical site
              </p>
              <p className="mt-1 text-[14px] leading-snug font-semibold text-ink">{site.name}</p>
              <p className="mt-1 text-[13px] text-ink/65">
                {human(site.type)} in <span className="font-mono text-[12px]">{it.dma_id}</span>
              </p>
            </>
          ) : (
            <>
              <p className="label">
                Rank {it.rank} · {it.dma_id}
              </p>
              <p className="mt-1 text-[14px] leading-snug font-semibold text-ink">{it.name}</p>
              <dl className="mt-2 grid grid-cols-[auto_1fr] items-baseline gap-x-3 gap-y-1 text-[13px]">
                <dt className="text-ink/60">Priority</dt>
                <dd className="font-mono text-[12.5px] font-semibold text-ink">{f2(it.priority)}</dd>
                <dt className="text-ink/60">Confidence</dt>
                <dd className="flex items-center gap-1.5 text-ink">
                  <span className="size-2.5 shrink-0 rounded-sm border border-ink/25" style={{ background: BAND_COLOR[it.confidence_band] }} />
                  {BAND_LABEL[it.confidence_band]}
                  <span className="font-mono text-[12.5px] text-ink/65">{f2(it.confidence)}</span>
                </dd>
                <dt className="text-ink/60">Pattern</dt>
                <dd className="leading-snug text-ink">{it.pattern_label}</dd>
              </dl>
            </>
          )}
        </motion.div>
      )}
    </AnimatePresence>
  )
}

/* ---------- 2D fallback: the same geometry from above, as SVG ---------- */

function MapSvg({ geo, selected, active, onSelect, onHover }: { geo: Geo; selected: string | null; active: string | null; onSelect: (id: string) => void; onHover: (h: Hover) => void }) {
  // a map taller than it is wide is turned a quarter (north to the right), as in the 3D view, so it fills a wide card
  const turn = geo.h > geo.w
  const at = (x: number, y: number): Pt => (turn ? [y, x] : [x, -y])
  const [W, H] = turn ? [geo.h, geo.w] : [geo.w, geo.h]
  const pad = 1.2
  const padY = 1.9 // room for the labels under the footprints and for the legend
  const box = useRef<SVGSVGElement>(null)
  const [px, setPx] = useState(0) // CSS pixels per map unit, so text stays the same size on screen at any card size
  useEffect(() => {
    const el = box.current!
    const ro = new ResizeObserver(() => setPx(Math.min(el.clientWidth / (W + pad * 2), el.clientHeight / (H + padY * 2))))
    ro.observe(el)
    return () => ro.disconnect()
  }, [W, H])
  const u = (n: number) => (px ? n / px : 0)
  return (
    <svg ref={box} viewBox={`${-W / 2 - pad} ${-H / 2 - padY} ${W + pad * 2} ${H + padY * 2}`} className="absolute inset-0 size-full" role="img" aria-label="Top-down map of the DMAs, coloured by confidence band">
      {geo.areas.map((a) => {
        const sel = selected === a.item.dma_id
        const on = sel || active === a.item.dma_id
        const c = at(a.at[0], a.at[1])
        const d = a.ring.map((p, i) => `${i ? 'L' : 'M'}${at(a.at[0] + p[0], a.at[1] + p[1]).join(',')}`).join('') + 'Z'
        return (
          <g
            key={a.item.dma_id}
            role="button"
            tabIndex={0}
            aria-pressed={sel}
            aria-label={tagText(a.item)}
            onClick={() => onSelect(a.item.dma_id)}
            onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), onSelect(a.item.dma_id))}
            onPointerEnter={() => onHover({ kind: 'dma', id: a.item.dma_id })}
            onPointerLeave={() => onHover(null)}
            onFocus={() => onHover({ kind: 'dma', id: a.item.dma_id })}
            onBlur={() => onHover(null)}
            className="cursor-pointer"
            style={{ outline: 'none' }} /* the page-wide focus ring is sized in map units here; focus shows as the accent stroke instead */
          >
            <path d={d} fill={BAND_COLOR[a.item.confidence_band]} fillOpacity={0.9} stroke={on ? 'var(--color-accent)' : 'var(--color-ink)'} strokeOpacity={on ? 1 : 0.4} strokeWidth={u(on ? 3 : 1)} />
            {px > 0 && (
              // drawn at pixel size and scaled down: browsers space fractional SVG font sizes badly
              <g transform={`translate(${c[0]} ${c[1]}) scale(${1 / px})`} fontFamily="var(--font-mono)" fill="var(--color-ink)" textAnchor="middle" dominantBaseline="central" stroke="var(--color-surface)" strokeWidth={4} paintOrder="stroke">
                <text y={-10} fontSize={13} fontWeight={700}>
                  {a.item.rank}
                </text>
                <text y={14} fontSize={11.5} fontWeight={on ? 700 : 500}>
                  {shortId(a.item.dma_id)} · {f2(a.item.priority)}
                </text>
              </g>
            )}
            {a.sites.map((s) => {
              const q = at(a.at[0] + s.at[0], a.at[1] + s.at[1])
              return <circle key={s.id} cx={q[0]} cy={q[1]} r={u(4.5)} fill="var(--color-crit)" stroke="var(--color-surface)" strokeWidth={u(1.5)} onPointerEnter={() => onHover({ kind: 'site', id: s.id, dma: a.item.dma_id })} />
            })}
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

function Legend({ webgl, className }: { webgl: boolean; className: string }) {
  return (
    <div className={`${className} flex-wrap items-center gap-x-4 gap-y-1 rounded-xl px-3 py-1.5 text-[12.5px] text-ink/75`}>
      <span>
        <span className="label mr-1.5">{webgl ? 'Height' : 'View'}</span>
        {webgl ? 'priority' : 'from above'}
      </span>
      <span className="flex items-center gap-x-2.5">
        <span>
          <span className="label mr-1.5">Colour</span>
          confidence
        </span>
        {(['high', 'medium', 'low'] as Band[]).map((b) => (
          <span key={b} className="flex items-center gap-1.5">
            <span className="size-2.5 rounded-sm border border-ink/25" style={{ background: BAND_COLOR[b] }} />
            {BAND_LABEL[b]}
          </span>
        ))}
      </span>
      <span className="flex items-center gap-1.5">
        <span className="size-2.5 rounded-full" style={{ background: 'var(--color-crit)' }} />
        Critical site
      </span>
      {webgl && <span>Grid line every 2 km</span>}
    </div>
  )
}

export default function QueueMap({ items, dmas, selected, onSelect, className = '' }: { items: QueueItem[]; dmas: Dma[] | null; selected: string | null; onSelect: (dmaId: string) => void; className?: string }) {
  const dark = useDark()
  // the CSS tokens change when the theme does, so `dark` is the cache key
  const tokens = useMemo(() => readTokens(dark), [dark])
  const geo = useMemo(() => (dmas ? buildGeo(items, dmas) : null), [items, dmas])
  const [webgl, setWebgl] = useState(webglAvailable)
  const [hover, setHover] = useState<Hover>(null)

  const caption = geo && `Positions are to scale. Footprints are enlarged ×${geo.k.toFixed(1)} so they stay visible. ${geo.generated} of ${geo.areas.length} outlines are generated squares, not organizer polygons.`
  return (
    <div role="group" aria-label="Map of the DMAs">
      <div className={`card relative overflow-hidden rounded-3xl ${className}`}>
        <div className="absolute inset-0" style={{ background: 'radial-gradient(ellipse 80% 70% at 50% 40%, color-mix(in srgb, var(--color-accent) 9%, transparent), transparent 75%)' }} />
        {!geo ? (
          dmas ? (
            <div className="absolute inset-0 grid place-items-center p-4">
              <EmptyState icon={MapPinOff} title="No DMA boundaries to draw">
                The DMA list from the API has no boundary for any DMA in the queue.
              </EmptyState>
            </div>
          ) : (
            <Skeleton className="absolute inset-4 rounded-2xl" />
          )
        ) : webgl ? (
          <SceneBoundary onFail={() => setWebgl(false)}>
            <Scene3D geo={geo} selected={selected} onSelect={onSelect} hover={hover} onHover={setHover} tokens={tokens} />
          </SceneBoundary>
        ) : (
          <>
            <MapSvg geo={geo} selected={selected} active={activeDma(hover)} onSelect={onSelect} onHover={setHover} />
            <div className="pointer-events-none absolute top-3 left-3">
              <HoverCard hover={hover} geo={geo} />
            </div>
          </>
        )}

        {geo && (
          <>
            {!webgl && <Compass deg={geo.h > geo.w ? 90 : 0} />}
            <Legend webgl={webgl} className="glass pointer-events-none absolute bottom-3 left-3 hidden max-w-[calc(100%-1.5rem)] sm:flex" />
          </>
        )}
      </div>
      {geo && <Legend webgl={webgl} className="card mt-2.5 flex sm:hidden" />}
      {caption && <p className="mt-2.5 px-1 text-[12.5px] leading-snug text-ink/60">{caption}</p>}
    </div>
  )
}
