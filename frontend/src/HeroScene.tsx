import { Canvas, useFrame, useThree } from '@react-three/fiber'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import * as THREE from 'three'

/**
 * Hero scene: a stylized slice of Dhaka with the eight DMAs of the data pack.
 *
 * What is data: DMA ids, names, centroids and every `note` line (rows of dma_master.csv,
 * dma_metrics.csv and work_orders.csv in Data_Pack/samples). Each DMA
 * is snapped from its real centroid to the nearest junction of the street grid.
 * What is illustration: the street grid, buildings, vehicles, river and the routes of the
 * water mains (the pack has no network topology).
 */

const STEP = 1.2 // street grid pitch
const ROAD = 0.38
const XI = [-8, 8] as const // street lines at x = i * STEP
const ZJ = [-4, 6] as const // street lines at z = j * STEP
const RIVER_Z = -6.2
const snap = (v: number) => Math.round(v / STEP) * STEP

const DMAS = [
  { id: 'DMA-GUL-014', name: 'Mohammadpur Beribadh', lat: 23.7563, lon: 90.3689, risk: 0.7, note: 'night flow +18% vs baseline' },
  { id: 'DMA-DHN-003', name: 'Dhanmondi Rd 27 West', lat: 23.7461, lon: 90.3824, risk: 0, note: 'billing batch on 30 Nov: artifact, not a leak' },
  { id: 'DMA-MDP-007', name: 'Mirpur-10 Block A', lat: 23.8066, lon: 90.3683, risk: 1, note: 'night flow 15.0 → 23.4 kL/h' },
  { id: 'DMA-UTT-011', name: 'Uttara Sector 7', lat: 23.8748, lon: 90.3985, risk: 0, note: '38,000 people · 15.1 km of pipe' },
  { id: 'DMA-JTR-002', name: 'Jatrabari Kadamtali', lat: 23.7102, lon: 90.4431, risk: 0, note: 'suspected-leak work order WO-9155 open' },
  { id: 'DMA-BRD-005', name: 'Johnson Road', lat: 23.724, lon: 90.4112, risk: 0, note: '29,000 people · 11.0 km of pipe' },
  { id: 'DMA-MOT-012', name: 'Motijheel Commercial', lat: 23.7308, lon: 90.4175, risk: 0, note: '12,000 people · 8.3 km of pipe' },
  { id: 'DMA-MDP-019', name: 'Mirpur-12 Pallabi', lat: 23.8221, lon: 90.3567, risk: 0, note: '61,000 people · 24.5 km of pipe' },
].map((d) => ({
  ...d,
  // north runs along +x, west (the river side) along -z
  pos: new THREE.Vector3(snap((d.lat - 23.7925) * 46), 0, snap((d.lon - 90.4) * 80)),
  beam: 0.75 + d.risk * 1.35,
}))
type Dma = (typeof DMAS)[number]

// mains follow the streets: [from, to, which axis to travel first]
const MAINS: [number, number, 'x' | 'z'][] = [[7, 2, 'x'], [2, 3, 'x'], [2, 0, 'x'], [0, 1, 'x'], [1, 5, 'x'], [5, 6, 'x'], [6, 4, 'z'], [1, 6, 'x']]
const PIPE_Y = 0.07
const PATHS = MAINS.map(([a, b, first]) => {
  const p = DMAS[a].pos.clone().setY(PIPE_Y)
  const q = DMAS[b].pos.clone().setY(PIPE_Y)
  const corner = first === 'x' ? new THREE.Vector3(q.x, PIPE_Y, p.z) : new THREE.Vector3(p.x, PIPE_Y, q.z)
  const path = new THREE.CurvePath<THREE.Vector3>()
  for (const [s, e] of [[p, corner], [corner, q]]) if (s.distanceTo(e) > 0.01) path.add(new THREE.LineCurve3(s, e))
  return path
})
const SEGMENTS = PATHS.flatMap((p) => p.curves as THREE.LineCurve3[])
const DOTS_PER_MAIN = 5

/* ---------- theme palettes: the canvas is transparent, so `fog` must equal the page background ---------- */

const PALETTES = {
  light: {
    fog: '#f5f8fc', ground: '#e6eedd', road: '#a9b4bf', river: '#86cdf0', farBank: '#cfe6b4', bund: '#c2ab84',
    pipe: '#0b7bd6', dot: '#ffffff', calm: '#0b7bd6', warn: '#f59e0b', crit: '#ef4444', roof: '#e9edf1',
    ambient: 1.25, sun: 2.4, sunColor: '#fff6e5', night: 0, drop: '#38bdf8',
  },
  dark: {
    fog: '#03080f', ground: '#0a1820', road: '#16242f', river: '#0d3d63', farBank: '#0d2219', bund: '#2a2418',
    pipe: '#4fd8ff', dot: '#eafaff', calm: '#4fd8ff', warn: '#ffb23e', crit: '#ff6257', roof: '#3a4a59',
    ambient: 0.75, sun: 1.2, sunColor: '#9fc4ff', night: 0.68, drop: '#7dd3fc',
  },
}
type Palette = (typeof PALETTES)['light']
const NIGHT = new THREE.Color('#0b2136')
const riskColor = (r: number, pal: Palette) => (r >= 0.9 ? pal.crit : r > 0 ? pal.warn : pal.calm)

// painted-plaster colours you see on Dhaka apartment blocks, plus bare concrete
const WALLS = ['#f6dfa9', '#f1b49a', '#b7e0cf', '#a9d0ee', '#f5c6c6', '#f3ecdc', '#e5c98f', '#cfd8e0', '#ffd9a0', '#c9e3a9', '#e8a9a0', '#d6c7ea']
const GLASS = ['#9ccdf0', '#b9dff5', '#8fc0e4', '#cfe8f7'] // curtain-wall towers of the commercial district
const GREENS = ['#3f9b5b', '#2f8a4c', '#58b06a', '#7dbb5c', '#4aa66a']
const KRISHNACHURA = '#e4572e' // the red flame trees that line Dhaka's avenues
const VEHICLES = [
  { size: [0.38, 0.17, 0.15], colors: ['#d9382d', '#2e9e5b', '#1f6fd1'] }, // buses
  { size: [0.16, 0.13, 0.12], colors: ['#1f8f4d', '#22a55b'] }, // CNG auto-rickshaws
  { size: [0.14, 0.12, 0.1], colors: ['#e23d6d', '#f4b400', '#3b82f6', '#8b5cf6', '#f97316'] }, // cycle rickshaws
  { size: [0.22, 0.09, 0.12], colors: ['#f4f6f8', '#c9d1d9', '#39424d'] }, // cars
] as const

// deterministic so the city is identical on every load
function mulberry32(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches

/* ---------- city layout (computed once) ---------- */

// `color: ''` means "use the theme's road colour"; `y` overrides the default of resting on the ground
type Box = { x: number; z: number; w: number; h: number; d: number; color: string; y?: number }
type Tree = { x: number; z: number; s: number; color: string }

const SPECIAL: Record<string, 'park' | 'lake' | 'mosque' | 'tank'> = { '-2,-1': 'lake', '2,1': 'park', '-5,0': 'park', '0,3': 'park', '4,-3': 'park', '0,-1': 'mosque', '-1,-3': 'tank', '3,0': 'tank' }
const MOT = DMAS[6].pos

const CITY = (() => {
  const rand = mulberry32(2026)
  const pick = <T,>(xs: readonly T[]) => xs[Math.floor(rand() * xs.length)]
  const buildings: Box[] = []
  const tanks: Box[] = []
  const trees: Tree[] = []
  const tree = (x: number, z: number) => trees.push({ x, z, s: 0.75 + rand() * 0.6, color: rand() < 0.1 ? KRISHNACHURA : pick(GREENS) })

  for (let i = XI[0]; i < XI[1]; i++)
    for (let j = ZJ[0]; j < ZJ[1]; j++) {
      const cx = (i + 0.5) * STEP
      const cz = (j + 0.5) * STEP
      const kind = SPECIAL[`${i},${j}`]
      if (kind === 'park') for (let k = 0; k < 9; k++) tree(cx + (rand() - 0.5) * 0.8, cz + (rand() - 0.5) * 0.8)
      if (kind === 'lake')
        for (let k = 0; k < 7; k++) {
          const a = (k / 7) * Math.PI * 2
          tree(cx + Math.cos(a) * 0.41, cz + Math.sin(a) * 0.41)
        }
      if (kind) continue
      const downtown = Math.hypot(cx - MOT.x, cz - MOT.z) < 1.5 // Motijheel: taller, glassier
      for (const ox of [-0.19, 0.19])
        for (const oz of [-0.19, 0.19]) {
          const x = cx + ox
          const z = cz + oz
          if (rand() < 0.16) {
            tree(x + (rand() - 0.5) * 0.1, z + (rand() - 0.5) * 0.1)
            if (rand() < 0.5) tree(x + 0.12, z - 0.1)
            continue
          }
          const h = downtown ? 0.5 + rand() * 0.75 : 0.13 + rand() ** 2.2 * 0.5
          const w = 0.22 + rand() * 0.1
          const d = 0.22 + rand() * 0.1
          buildings.push({ x, z, w, h, d, color: downtown ? pick(GLASS) : pick(WALLS) })
          // rooftop water tanks: black or blue, the signature of a Dhaka skyline
          if (!downtown && rand() < 0.55) tanks.push({ x: x + (rand() - 0.5) * w * 0.4, z: z + (rand() - 0.5) * d * 0.4, w: 0.055, h: 0.075, d: 0.055, y: h + 0.0375, color: rand() < 0.6 ? '#20262d' : '#2b6fc2' })
        }
    }
  // an avenue of trees along the embankment
  for (let x = XI[0] * STEP; x < XI[1] * STEP; x += 0.34) tree(x + rand() * 0.1, RIVER_Z + 1.02 + rand() * 0.08)

  const lenX = (XI[1] - XI[0]) * STEP
  const lenZ = (ZJ[1] - ZJ[0]) * STEP
  const midX = ((XI[0] + XI[1]) / 2) * STEP
  const midZ = ((ZJ[0] + ZJ[1]) / 2) * STEP
  const roads: Box[] = []
  for (let i = XI[0]; i <= XI[1]; i++) roads.push({ x: i * STEP, z: midZ, w: ROAD, h: 0.02, d: lenZ + ROAD, color: '' })
  for (let j = ZJ[0]; j <= ZJ[1]; j++) roads.push({ x: midX, z: j * STEP, w: lenX + ROAD, h: 0.02, d: ROAD, color: '' })

  const vehicles = Array.from({ length: 34 }, () => {
    const type = pick(VEHICLES)
    const alongX = rand() < 0.5
    return {
      alongX,
      line: (alongX ? ZJ[0] + Math.floor(rand() * (ZJ[1] - ZJ[0] + 1)) : XI[0] + Math.floor(rand() * (XI[1] - XI[0] + 1))) * STEP,
      dir: rand() < 0.5 ? 1 : -1,
      speed: 0.25 + rand() * 0.4,
      phase: rand(),
      size: type.size,
      color: pick(type.colors),
    }
  })
  const treeTops: Box[] = trees.map((t) => ({ x: t.x, z: t.z, w: 0.1 * t.s, h: 0.16 * t.s, d: 0.1 * t.s, y: 0.1 + 0.08 * t.s, color: t.color }))
  const trunks: Box[] = trees.map((t) => ({ x: t.x, z: t.z, w: 0.014, h: 0.1, d: 0.014, color: '#7a5a3a' }))
  return { buildings, tanks, treeTops, trunks, roads, vehicles, lenX, lenZ, midX, midZ }
})()

/** Window grid for building walls. `lit` is the night version, used as an emissive map. */
function windowTexture(lit: boolean) {
  const c = document.createElement('canvas')
  c.width = 64
  c.height = 96
  const g = c.getContext('2d')!
  const rand = mulberry32(7)
  g.fillStyle = lit ? '#000' : '#fff'
  g.fillRect(0, 0, 64, 96)
  for (let r = 0; r < 6; r++)
    for (let col = 0; col < 4; col++) {
      g.fillStyle = lit ? (rand() < 0.38 ? '#ffd27a' : '#0a1420') : 'rgba(52, 84, 116, 0.5)'
      g.fillRect(6 + col * 14, 7 + r * 15, 9, 9)
    }
  const t = new THREE.CanvasTexture(c)
  t.colorSpace = THREE.SRGBColorSpace
  return t
}

/* ---------- instanced city pieces ---------- */

type Shape = 'box' | 'cylinder' | 'blob'

/** One draw call for many coloured boxes, cylinders or tree crowns. Colours are re-tinted when the theme changes. */
function Instances({ items, pal, material, shape = 'box', nightTint = 1 }: { items: Box[]; pal: Palette; material: THREE.Material | THREE.Material[]; shape?: Shape; nightTint?: number }) {
  const ref = useRef<THREE.InstancedMesh>(null)
  useLayoutEffect(() => {
    const mesh = ref.current!
    const o = new THREE.Object3D()
    const c = new THREE.Color()
    items.forEach((b, i) => {
      o.position.set(b.x, b.y ?? b.h / 2, b.z)
      o.scale.set(b.w, b.h, b.d)
      if (shape === 'blob') o.rotation.y = i
      o.updateMatrix()
      mesh.setMatrixAt(i, o.matrix)
      mesh.setColorAt(i, b.color ? c.set(b.color).lerp(NIGHT, pal.night * nightTint) : c.set(pal.road))
    })
    mesh.instanceMatrix.needsUpdate = true
    mesh.instanceColor!.needsUpdate = true
  }, [items, pal, shape, nightTint])
  return (
    <instancedMesh ref={ref} args={[undefined, undefined, items.length]} material={material}>
      {shape === 'box' ? <boxGeometry /> : shape === 'cylinder' ? <cylinderGeometry args={[1, 1, 1, 10]} /> : <icosahedronGeometry args={[1, 0]} />}
    </instancedMesh>
  )
}

function City({ pal, dark }: { pal: Palette; dark: boolean }) {
  const wall = useMemo(() => windowTexture(false), [])
  const lit = useMemo(() => windowTexture(true), [])
  const mats = useMemo(() => {
    const side = new THREE.MeshStandardMaterial({ map: wall, roughness: 0.85, emissive: dark ? '#ffffff' : '#000000', emissiveMap: dark ? lit : null, emissiveIntensity: 0.9 })
    const roof = new THREE.MeshStandardMaterial({ color: pal.roof, roughness: 1 })
    return {
      // box faces: +x, -x, +y (roof), -y, +z, -z
      building: [side, side, roof, roof, side, side],
      flat: new THREE.MeshStandardMaterial({ roughness: 0.9 }),
      leaf: new THREE.MeshStandardMaterial({ roughness: 0.9, flatShading: true }),
    }
  }, [wall, lit, dark, pal])
  return (
    <>
      <Instances items={CITY.roads} pal={pal} material={mats.flat} />
      <Instances items={CITY.buildings} pal={pal} material={mats.building} />
      <Instances items={CITY.tanks} pal={pal} material={mats.flat} shape="cylinder" />
      <Instances items={CITY.trunks} pal={pal} material={mats.flat} shape="cylinder" />
      <Instances items={CITY.treeTops} pal={pal} material={mats.leaf} shape="blob" nightTint={0.8} />
    </>
  )
}

function Traffic({ pal }: { pal: Palette }) {
  const ref = useRef<THREE.InstancedMesh>(null)
  const o = useMemo(() => new THREE.Object3D(), [])
  useLayoutEffect(() => {
    const c = new THREE.Color()
    CITY.vehicles.forEach((v, i) => ref.current!.setColorAt(i, c.set(v.color).lerp(NIGHT, pal.night * 0.5)))
    ref.current!.instanceColor!.needsUpdate = true
  }, [pal])
  useFrame(({ clock }) => {
    const t = reducedMotion() ? 0 : clock.elapsedTime
    CITY.vehicles.forEach((v, i) => {
      const len = v.alongX ? CITY.lenX : CITY.lenZ
      const along = (((v.phase + (t * v.speed * v.dir) / len) % 1) + 1) % 1
      const s = (along - 0.5) * len + (v.alongX ? CITY.midX : CITY.midZ)
      const lane = v.line + (v.alongX ? -v.dir : v.dir) * 0.075 // opposite directions keep to opposite lanes
      o.position.set(v.alongX ? s : lane, 0.03 + v.size[1] / 2, v.alongX ? lane : s)
      o.rotation.y = v.alongX ? 0 : Math.PI / 2
      o.scale.set(v.size[0], v.size[1], v.size[2])
      o.updateMatrix()
      ref.current!.setMatrixAt(i, o.matrix)
    })
    ref.current!.instanceMatrix.needsUpdate = true
  })
  return (
    <instancedMesh ref={ref} args={[undefined, undefined, CITY.vehicles.length]}>
      <boxGeometry />
      <meshStandardMaterial roughness={0.5} />
    </instancedMesh>
  )
}

/** Ground, the river on the western edge with its embankment (beribadh), a lake and country boats. */
function Landscape({ pal }: { pal: Palette }) {
  const boats = useRef<THREE.Group>(null)
  useFrame(({ clock }) => {
    if (!boats.current || reducedMotion()) return
    boats.current.children.forEach((b, i) => {
      b.position.x = ((i * 5.3 + clock.elapsedTime * (0.12 + i * 0.03)) % 19) - 9.5
      b.position.y = 0.05 + Math.sin(clock.elapsedTime * 1.3 + i) * 0.008
    })
  })
  const flat = { 'rotation-x': -Math.PI / 2 }
  return (
    <>
      <mesh {...flat} position={[0, 0, RIVER_Z + 20.75]}>
        <planeGeometry args={[60, 40]} />
        <meshStandardMaterial color={pal.ground} roughness={1} />
      </mesh>
      <mesh {...flat} position={[0, 0.005, RIVER_Z]}>
        <planeGeometry args={[60, 1.9]} />
        <meshStandardMaterial color={pal.river} roughness={0.25} metalness={0.2} />
      </mesh>
      <mesh {...flat} position={[0, 0, RIVER_Z - 10.9]}>
        <planeGeometry args={[60, 20]} />
        <meshStandardMaterial color={pal.farBank} roughness={1} />
      </mesh>
      <mesh position={[0, 0.04, RIVER_Z + 0.98]}>
        <boxGeometry args={[60, 0.08, 0.22]} />
        <meshStandardMaterial color={pal.bund} roughness={1} />
      </mesh>
      {/* the lake beside the Dhanmondi DMA */}
      <mesh {...flat} position={[-1.5 * STEP, 0.012, -0.5 * STEP]}>
        <circleGeometry args={[0.36, 28]} />
        <meshStandardMaterial color={pal.river} roughness={0.25} metalness={0.2} />
      </mesh>
      <group ref={boats}>
        {[0, 1, 2, 3].map((i) => (
          <group key={i} position={[i * 4 - 6, 0.05, RIVER_Z + (i % 2 ? 0.35 : -0.3)]}>
            <mesh scale={[0.5, 0.05, 0.11]}>
              <boxGeometry />
              <meshStandardMaterial color="#5b3a22" roughness={0.9} />
            </mesh>
            <mesh position={[0, 0.055, 0]} rotation-z={Math.PI / 2}>
              <cylinderGeometry args={[0.055, 0.055, 0.2, 10, 1, false, 0, Math.PI]} />
              <meshStandardMaterial color="#d9b26a" roughness={0.9} side={THREE.DoubleSide} />
            </mesh>
          </group>
        ))}
      </group>
    </>
  )
}

/** A neighbourhood mosque and two overhead water tanks: landmarks every Dhaka ward has. */
function Landmarks({ pal }: { pal: Palette }) {
  const white = pal.night ? '#5d6f80' : '#fbfbf7'
  const steel = pal.night ? '#48596a' : '#9aa7b3'
  const cell = (i: number, j: number): [number, number, number] => [(i + 0.5) * STEP, 0, (j + 0.5) * STEP]
  return (
    <>
      <group position={cell(0, -1)}>
        <mesh position-y={0.12}>
          <boxGeometry args={[0.56, 0.24, 0.44]} />
          <meshStandardMaterial color={white} roughness={0.8} />
        </mesh>
        <mesh position-y={0.24}>
          <sphereGeometry args={[0.15, 20, 12, 0, Math.PI * 2, 0, Math.PI / 2]} />
          <meshStandardMaterial color="#1f9e8f" roughness={0.5} />
        </mesh>
        {[-0.3, 0.3].map((x) => (
          <group key={x} position={[x, 0, 0.2]}>
            <mesh position-y={0.3}>
              <cylinderGeometry args={[0.022, 0.028, 0.6, 8]} />
              <meshStandardMaterial color={white} roughness={0.8} />
            </mesh>
            <mesh position-y={0.64}>
              <coneGeometry args={[0.035, 0.1, 8]} />
              <meshStandardMaterial color="#1f9e8f" roughness={0.5} />
            </mesh>
          </group>
        ))}
      </group>
      {[cell(-1, -3), cell(3, 0)].map((p, k) => (
        <group key={k} position={p}>
          {[[-0.11, -0.11], [0.11, -0.11], [-0.11, 0.11], [0.11, 0.11]].map(([x, z]) => (
            <mesh key={`${x},${z}`} position={[x, 0.3, z]}>
              <boxGeometry args={[0.03, 0.6, 0.03]} />
              <meshStandardMaterial color={steel} />
            </mesh>
          ))}
          <mesh position-y={0.72}>
            <cylinderGeometry args={[0.2, 0.17, 0.24, 18]} />
            <meshStandardMaterial color={white} roughness={0.6} />
          </mesh>
          <mesh position-y={0.72}>
            <cylinderGeometry args={[0.202, 0.19, 0.07, 18]} />
            <meshStandardMaterial color={pal.pipe} roughness={0.5} />
          </mesh>
          <mesh position-y={0.89}>
            <coneGeometry args={[0.21, 0.1, 18]} />
            <meshStandardMaterial color={steel} />
          </mesh>
        </group>
      ))}
    </>
  )
}

/* ---------- water network ---------- */

function Mains({ pal }: { pal: Palette }) {
  const flow = useRef<THREE.InstancedMesh>(null)
  const o = useMemo(() => new THREE.Object3D(), [])
  useFrame(({ clock }) => {
    if (!flow.current) return
    const t = reducedMotion() ? 0 : clock.elapsedTime
    PATHS.forEach((path, e) => {
      for (let i = 0; i < DOTS_PER_MAIN; i++) {
        o.position.copy(path.getPointAt((t * 0.13 + i / DOTS_PER_MAIN + e * 0.13) % 1))
        o.updateMatrix()
        flow.current!.setMatrixAt(e * DOTS_PER_MAIN + i, o.matrix)
      }
    })
    flow.current.instanceMatrix.needsUpdate = true
  })
  return (
    <>
      {SEGMENTS.map((s, i) => {
        const alongX = Math.abs(s.v2.x - s.v1.x) > 0.01
        const len = s.v1.distanceTo(s.v2) + 0.1
        return (
          <mesh key={i} position={s.v1.clone().lerp(s.v2, 0.5)} scale={alongX ? [len, 0.05, 0.1] : [0.1, 0.05, len]}>
            <boxGeometry />
            <meshBasicMaterial color={pal.pipe} />
          </mesh>
        )
      })}
      <instancedMesh ref={flow} args={[undefined, undefined, PATHS.length * DOTS_PER_MAIN]}>
        <sphereGeometry args={[0.06, 10, 10]} />
        <meshBasicMaterial color={pal.dot} />
      </instancedMesh>
    </>
  )
}

const ZONE = 0.5
const DROPS = 18

function DmaMarker({ d, hovered, onHover, pal }: { d: Dma; hovered: boolean; onHover: (id: string | null) => void; pal: Palette }) {
  const rings = useRef<THREE.Group>(null)
  const gem = useRef<THREE.Mesh>(null)
  const drops = useRef<THREE.InstancedMesh>(null)
  const o = useMemo(() => new THREE.Object3D(), [])
  const color = riskColor(d.risk, pal)

  useFrame(({ clock }) => {
    const still = reducedMotion()
    const t = still ? 0.4 : clock.elapsedTime
    if (gem.current && !still) gem.current.rotation.y = t * 0.9
    rings.current?.children.forEach((ring, i) => {
      const k = (t * 0.35 + i / 2) % 1
      ring.scale.setScalar(1 + k * 1.9)
      ;((ring as THREE.Mesh).material as THREE.MeshBasicMaterial).opacity = 0.6 * (1 - k)
    })
    if (drops.current) {
      // a small fountain: each droplet follows a ballistic arc out of the street
      for (let i = 0; i < DROPS; i++) {
        const k = (t * 0.8 + i / DROPS) % 1
        const a = i * 2.399
        o.position.set(Math.cos(a) * 0.3 * k, 0.06 + 2.6 * k * (1 - k) * (0.5 + d.risk * 0.5), Math.sin(a) * 0.3 * k)
        o.scale.setScalar(1 - k * 0.6)
        o.updateMatrix()
        drops.current.setMatrixAt(i, o.matrix)
      }
      drops.current.instanceMatrix.needsUpdate = true
    }
  })

  return (
    <group position={d.pos}>
      {/* zone footprint */}
      <mesh rotation-x={-Math.PI / 2} position-y={0.045}>
        <circleGeometry args={[ZONE, 6]} />
        <meshBasicMaterial color={color} transparent opacity={hovered ? 0.4 : d.risk > 0 ? 0.28 : 0.16} depthWrite={false} />
      </mesh>
      <mesh rotation-x={-Math.PI / 2} position-y={0.05}>
        <ringGeometry args={[ZONE * 0.93, ZONE, 6]} />
        <meshBasicMaterial color={color} transparent opacity={0.95} depthWrite={false} />
      </mesh>
      {/* beacon */}
      <mesh position-y={d.beam / 2}>
        <cylinderGeometry args={[0.016, 0.016, d.beam, 6]} />
        <meshBasicMaterial color={color} transparent opacity={0.75} />
      </mesh>
      <mesh ref={gem} position-y={d.beam + 0.1} scale={d.risk > 0 ? 1.8 : 1.25}>
        <octahedronGeometry args={[0.1, 0]} />
        <meshStandardMaterial color={color} emissive={color} emissiveIntensity={hovered ? 1.2 : 0.6} roughness={0.3} flatShading />
      </mesh>
      {d.risk > 0 && (
        <>
          <group ref={rings} rotation-x={-Math.PI / 2} position-y={0.06}>
            {[0, 1].map((i) => (
              <mesh key={i}>
                <ringGeometry args={[ZONE * 0.98, ZONE * 1.05, 48]} />
                <meshBasicMaterial color={color} transparent opacity={0.5} side={THREE.DoubleSide} depthWrite={false} />
              </mesh>
            ))}
          </group>
          <instancedMesh ref={drops} args={[undefined, undefined, DROPS]}>
            <sphereGeometry args={[0.032, 8, 8]} />
            <meshBasicMaterial color={pal.drop} />
          </instancedMesh>
        </>
      )}
      {/* generous invisible hover target */}
      <mesh
        position-y={(d.beam + 0.3) / 2}
        onPointerOver={(e) => {
          e.stopPropagation()
          onHover(d.id)
        }}
        onPointerOut={() => onHover(null)}
      >
        <cylinderGeometry args={[ZONE, ZONE, d.beam + 0.3, 8]} />
        <meshBasicMaterial transparent opacity={0} depthWrite={false} />
      </mesh>
    </group>
  )
}

/* ---------- composition ---------- */

type Tags = RefObject<(HTMLDivElement | null)[]>
const NAV_CLEARANCE = 84 // px: navbar bottom edge plus a small gap

function World({ hovered, onHover, tags, pal, dark }: { hovered: string | null; onHover: (id: string | null) => void; tags: Tags; pal: Palette; dark: boolean }) {
  const group = useRef<THREE.Group>(null)
  const v = useMemo(() => new THREE.Vector3(), [])
  const width = useThree((s) => s.size.width)
  const compact = width < 900
  // desktop: the network lives in the right half so the copy block (bottom-left) stays clear
  const offset: [number, number, number] = compact ? [-0.2, 2.95, 0] : [5.5, -0.1, -0.6]
  // desktop swings the southern arm toward the camera, away from the headline;
  // phones lay the network flat across the band above the copy
  const turn = compact ? -0.5 : 0.6

  useFrame(({ clock, pointer, camera, size }, dt) => {
    if (!group.current) return
    const still = reducedMotion()
    const targetY = turn + (still ? 0 : Math.sin(clock.elapsedTime * 0.12) * 0.07 + pointer.x * 0.16)
    const targetX = still ? 0 : -pointer.y * 0.05
    const k = Math.min(1, dt * 2.5)
    group.current.rotation.y += (targetY - group.current.rotation.y) * k
    group.current.rotation.x += (targetX - group.current.rotation.x) * k

    // pin each HTML tag above its DMA beacon: project the beacon top to screen pixels
    DMAS.forEach((d, i) => {
      const el = tags.current[i]
      if (!el) return
      group.current!.localToWorld(v.set(d.pos.x, d.beam + 0.32, d.pos.z)).project(camera)
      // never let a tag slide under the fixed navbar on short screens
      const y = Math.max(((1 - v.y) / 2) * size.height, NAV_CLEARANCE + el.offsetHeight)
      const half = el.offsetWidth / 2 + 8
      const x = Math.min(Math.max(((v.x + 1) / 2) * size.width, half), size.width - half)
      el.style.transform = `translate(${x}px, ${y}px) translate(-50%, -100%)`
    })
  })

  return (
    <group position={offset} scale={compact ? 0.36 : 1}>
      <group ref={group} rotation-y={turn}>
        <Landscape pal={pal} />
        <City pal={pal} dark={dark} />
        <Landmarks pal={pal} />
        <Traffic pal={pal} />
        <Mains pal={pal} />
        {DMAS.map((d) => (
          <DmaMarker key={d.id} d={d} hovered={hovered === d.id} onHover={onHover} pal={pal} />
        ))}
      </group>
    </group>
  )
}

export default function HeroScene({ dark }: { dark: boolean }) {
  const pal = dark ? PALETTES.dark : PALETTES.light
  const [hovered, setHovered] = useState<string | null>(null)
  const tags = useRef<(HTMLDivElement | null)[]>([])
  // stop rendering frames while the hero is scrolled out of view
  const wrap = useRef<HTMLDivElement>(null)
  const [inView, setInView] = useState(true)
  useEffect(() => {
    const io = new IntersectionObserver(([e]) => setInView(e.isIntersecting))
    io.observe(wrap.current!)
    return () => io.disconnect()
  }, [])
  return (
    <div ref={wrap} className="relative size-full">
      <Canvas
        frameloop={inView ? 'always' : 'never'}
        dpr={[1, 1.75]}
        camera={{ position: [0, 10.8, 9.6], fov: 34 }}
        gl={{ antialias: true, alpha: true }}
        onCreated={({ camera }) => camera.lookAt(0, 0, 0)}
        style={{ cursor: hovered ? 'pointer' : 'auto' }}
        aria-label="3D model of a Dhaka neighbourhood with eight district metering areas joined by water mains; two are flagged as suspected loss"
        role="img"
      >
        <fog attach="fog" args={[pal.fog, 13, 29]} />
        <hemisphereLight args={['#ffffff', pal.ground, pal.ambient]} />
        <directionalLight position={[6, 10, 4]} intensity={pal.sun} color={pal.sunColor} />
        <World hovered={hovered} onHover={setHovered} tags={tags} pal={pal} dark={dark} />
      </Canvas>

      {/* DMA tags are plain DOM, positioned every frame by World */}
      <div className="pointer-events-none absolute inset-0 overflow-hidden">
        {DMAS.map((d, i) => {
          const isHovered = hovered === d.id
          return (
            <div
              key={d.id}
              ref={(el) => {
                tags.current[i] = el
              }}
              className="tag absolute top-0 left-0 rounded-lg px-2.5 py-1.5 whitespace-nowrap will-change-transform"
              style={{ display: d.risk > 0 || isHovered ? 'block' : 'none', zIndex: isHovered ? 2 : 1 }}
            >
              <div className="flex items-center gap-1.5 font-mono text-[10.5px] font-medium tracking-[0.08em] text-ink">
                <span className="size-2 rounded-full" style={{ background: riskColor(d.risk, pal) }} />
                {d.id}
              </div>
              <div className={`mt-0.5 text-[11.5px] text-ink/65 ${isHovered ? 'block' : 'hidden md:block'}`}>{isHovered ? `${d.name} · ${d.note}` : d.note}</div>
            </div>
          )
        })}
      </div>
    </div>
  )
}
