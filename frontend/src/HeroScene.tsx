import { Canvas, useFrame, useThree } from '@react-three/fiber'
import { useMemo, useRef, useState, type RefObject } from 'react'
import * as THREE from 'three'

/**
 * Hero scene: the eight DMAs of the data pack, placed by their real centroids
 * (Data_Pack/samples/dma_master.csv) and sized by population. `risk` and `note` come from
 * the starter rows of dma_metrics.csv. The pipes between them are illustrative: the pack
 * has no network topology.
 */
const DMAS = [
  { id: 'DMA-GUL-014', name: 'Mohammadpur Beribadh', lat: 23.7563, lon: 90.3689, pop: 42000, risk: 0.7, note: 'night flow +18% vs baseline' },
  { id: 'DMA-DHN-003', name: 'Dhanmondi Rd 27 West', lat: 23.7461, lon: 90.3824, pop: 31000, risk: 0, note: 'billing batch on 30 Nov: artifact, not a leak' },
  { id: 'DMA-MDP-007', name: 'Mirpur-10 Block A', lat: 23.8066, lon: 90.3683, pop: 55000, risk: 1, note: 'night flow 15.0 → 23.4 kL/h' },
  { id: 'DMA-UTT-011', name: 'Uttara Sector 7', lat: 23.8748, lon: 90.3985, pop: 38000, risk: 0, note: 'steady' },
  { id: 'DMA-JTR-002', name: 'Jatrabari Kadamtali', lat: 23.7102, lon: 90.4431, pop: 47000, risk: 0, note: 'open suspected-leak work order' },
  { id: 'DMA-BRD-005', name: 'Johnson Road', lat: 23.724, lon: 90.4112, pop: 29000, risk: 0, note: 'steady' },
  { id: 'DMA-MOT-012', name: 'Motijheel Commercial', lat: 23.7308, lon: 90.4175, pop: 12000, risk: 0, note: 'steady' },
  { id: 'DMA-MDP-019', name: 'Mirpur-12 Pallabi', lat: 23.8221, lon: 90.3567, pop: 61000, risk: 0, note: 'steady' },
].map((d) => ({
  ...d,
  // north runs along +x. The two axes are scaled separately so the 18 km × 9 km footprint
  // becomes a compact, near-square model; relative positions are preserved per axis.
  pos: new THREE.Vector3((d.lat - 23.7925) * 46, 0, (d.lon - 90.4) * 80),
  radius: 0.2 + (d.pop / 61000) * 0.22,
  height: 0.14 + d.risk * 1.5,
}))

const EDGES: [number, number][] = [[7, 2], [2, 3], [2, 0], [0, 1], [1, 5], [5, 6], [6, 4], [1, 6]]
const PER_PIPE = 6
// one palette per theme; the canvas is transparent, so `fog` must equal the page background
const PALETTES = {
  dark: { fog: '#03080f', city: '#173f5a', grid: '#12384f', gridFine: '#0a2031', pipe: '#4fd8ff', pipeOpacity: 0.55, dot: '#c8f3ff', calm: '#4fd8ff', warn: '#ffb23e', crit: '#ff6257', sun: '#bfeaff', glow: 0.55 },
  light: { fog: '#f3f6f9', city: '#c3d1de', grid: '#b4c4d3', gridFine: '#d6e0e9', pipe: '#2f97d1', pipeOpacity: 0.9, dot: '#07507f', calm: '#1c8ccb', warn: '#f29d0c', crit: '#e5483b', sun: '#ffffff', glow: 0.25 },
}
type Palette = (typeof PALETTES)['dark']
const riskColor = (r: number, pal: Palette) => (r >= 0.9 ? pal.crit : r > 0 ? pal.warn : pal.calm)

// deterministic so the skyline is identical on every load
function mulberry32(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches

const CURVES = EDGES.map(([a, b]) => {
  const p = DMAS[a].pos.clone().setY(0.05)
  const q = DMAS[b].pos.clone().setY(0.05)
  const mid = p.clone().lerp(q, 0.5)
  // bend each main a little so the network does not read as a ruler drawing
  mid.add(new THREE.Vector3(-(q.z - p.z), 0, q.x - p.x).multiplyScalar(0.14))
  return new THREE.QuadraticBezierCurve3(p, mid, q)
})
// buildings keep clear of DMA plates and of the mains, so pipes are never hidden
const KEEP_CLEAR = [...DMAS.map((d) => ({ p: d.pos, r: d.radius + 0.24 })), ...CURVES.flatMap((c) => c.getPoints(14).map((p) => ({ p, r: 0.3 })))]

function City({ pal }: { pal: Palette }) {
  const matrices = useMemo(() => {
    const rand = mulberry32(14)
    const out: THREE.Matrix4[] = []
    const m = new THREE.Object3D()
    while (out.length < 620) {
      const x = (rand() - 0.5) * 21
      const z = (rand() - 0.5) * 15
      const h = 0.06 + rand() ** 3 * 0.8
      if (KEEP_CLEAR.some((k) => Math.hypot(k.p.x - x, k.p.z - z) < k.r)) continue
      m.position.set(x, h / 2, z)
      m.scale.set(0.14 + rand() * 0.2, h, 0.14 + rand() * 0.2)
      m.updateMatrix()
      out.push(m.matrix.clone())
    }
    return out
  }, [])
  return (
    <instancedMesh
      ref={(mesh) => {
        if (!mesh) return
        matrices.forEach((mat, i) => mesh.setMatrixAt(i, mat))
        mesh.instanceMatrix.needsUpdate = true
      }}
      args={[undefined, undefined, matrices.length]}
    >
      <boxGeometry />
      <meshStandardMaterial color={pal.city} roughness={0.8} metalness={0.15} />
    </instancedMesh>
  )
}

function Pipes({ pal }: { pal: Palette }) {
  const flow = useRef<THREE.InstancedMesh>(null)
  const curves = CURVES
  const dummy = useMemo(() => new THREE.Object3D(), [])
  useFrame(({ clock }) => {
    if (!flow.current) return
    const t = reducedMotion() ? 0 : clock.elapsedTime
    curves.forEach((curve, e) => {
      for (let i = 0; i < PER_PIPE; i++) {
        dummy.position.copy(curve.getPointAt((t * 0.11 + i / PER_PIPE + e * 0.13) % 1))
        dummy.updateMatrix()
        flow.current!.setMatrixAt(e * PER_PIPE + i, dummy.matrix)
      }
    })
    flow.current.instanceMatrix.needsUpdate = true
  })
  return (
    <>
      {curves.map((curve, i) => (
        <mesh key={i}>
          <tubeGeometry args={[curve, 24, 0.028, 6]} />
          <meshBasicMaterial color={pal.pipe} transparent opacity={pal.pipeOpacity} />
        </mesh>
      ))}
      <instancedMesh ref={flow} args={[undefined, undefined, curves.length * PER_PIPE]}>
        <sphereGeometry args={[0.045, 8, 8]} />
        <meshBasicMaterial color={pal.dot} />
      </instancedMesh>
    </>
  )
}

function Dma({ d, hovered, onHover, pal }: { d: (typeof DMAS)[number]; hovered: boolean; onHover: (id: string | null) => void; pal: Palette }) {
  const rings = useRef<THREE.Group>(null)
  const color = riskColor(d.risk, pal)
  const geometry = useMemo(() => new THREE.CylinderGeometry(d.radius, d.radius, d.height, 6), [d])
  const edges = useMemo(() => new THREE.EdgesGeometry(geometry), [geometry])

  useFrame(({ clock }) => {
    if (!rings.current || reducedMotion()) return
    rings.current.children.forEach((ring, i) => {
      const k = (clock.elapsedTime * 0.35 + i / 2) % 1
      ring.scale.setScalar(1 + k * 2.6)
      ;((ring as THREE.Mesh).material as THREE.MeshBasicMaterial).opacity = 0.55 * (1 - k)
    })
  })

  return (
    <group position={d.pos}>
      <mesh
        geometry={geometry}
        position-y={d.height / 2}
        onPointerOver={(e) => {
          e.stopPropagation()
          onHover(d.id)
        }}
        onPointerOut={() => onHover(null)}
      >
        <meshStandardMaterial color={color} emissive={color} emissiveIntensity={hovered ? pal.glow * 2 : pal.glow} transparent opacity={d.risk > 0 ? 0.5 : 0.36} roughness={0.4} />
      </mesh>
      <lineSegments geometry={edges} position-y={d.height / 2}>
        <lineBasicMaterial color={color} transparent opacity={0.9} />
      </lineSegments>
      {d.risk > 0 && (
        <group ref={rings} rotation-x={-Math.PI / 2} position-y={0.02}>
          {[0, 1].map((i) => (
            <mesh key={i}>
              <ringGeometry args={[d.radius * 1.02, d.radius * 1.1, 48]} />
              <meshBasicMaterial color={color} transparent opacity={0.5} side={THREE.DoubleSide} depthWrite={false} />
            </mesh>
          ))}
        </group>
      )}
    </group>
  )
}

type Tags = RefObject<(HTMLDivElement | null)[]>
const NAV_CLEARANCE = 84 // px: navbar bottom edge plus a small gap

function Network({ hovered, onHover, tags, pal }: { hovered: string | null; onHover: (id: string | null) => void; tags: Tags; pal: Palette }) {
  const group = useRef<THREE.Group>(null)
  const v = useMemo(() => new THREE.Vector3(), [])
  const width = useThree((s) => s.size.width)
  const compact = width < 900
  // desktop: the network lives in the right half so the copy block (bottom-left) stays clear
  const offset: [number, number, number] = compact ? [0.3, 2.35, 0] : [4.4, -0.1, -0.6]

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

    // pin each HTML tag above its DMA: project the column top to screen pixels
    DMAS.forEach((d, i) => {
      const el = tags.current[i]
      if (!el) return
      group.current!.localToWorld(v.set(d.pos.x, d.height + 0.25, d.pos.z)).project(camera)
      // never let a tag slide under the fixed navbar on short screens
      const y = Math.max(((1 - v.y) / 2) * size.height, NAV_CLEARANCE + el.offsetHeight)
      el.style.transform = `translate(${((v.x + 1) / 2) * size.width}px, ${y}px) translate(-50%, -100%)`
    })
  })

  return (
    <group position={offset} scale={compact ? 0.42 : 1}>
      <group ref={group} rotation-y={turn}>
        <gridHelper args={[44, 88, pal.grid, pal.gridFine]} />
        <City pal={pal} />
        <Pipes pal={pal} />
        {DMAS.map((d) => (
          <Dma key={d.id} d={d} hovered={hovered === d.id} onHover={onHover} pal={pal} />
        ))}
      </group>
    </group>
  )
}

export default function HeroScene({ dark }: { dark: boolean }) {
  const pal = dark ? PALETTES.dark : PALETTES.light
  const [hovered, setHovered] = useState<string | null>(null)
  const tags = useRef<(HTMLDivElement | null)[]>([])
  return (
    <div className="relative size-full">
      <Canvas
        dpr={[1, 1.75]}
        camera={{ position: [0, 8.6, 11], fov: 34 }}
        gl={{ antialias: true, alpha: true }}
        onCreated={({ camera }) => camera.lookAt(0, 0, 0)}
        style={{ cursor: hovered ? 'pointer' : 'auto' }}
        aria-label="3D model of eight district metering areas connected by water mains, two of them flagged as suspected loss"
        role="img"
      >
        <fog attach="fog" args={[pal.fog, 11, 27]} />
        <ambientLight intensity={dark ? 0.9 : 1.5} />
        <directionalLight position={[4, 9, 6]} intensity={dark ? 1.6 : 2.2} color={pal.sun} />
        <Network hovered={hovered} onHover={setHovered} tags={tags} pal={pal} />
      </Canvas>

      {/* DMA tags are plain DOM, positioned every frame by Network */}
      <div className="pointer-events-none absolute inset-0 overflow-hidden">
        {DMAS.map((d, i) => {
          const isHovered = hovered === d.id
          return (
            <div
              key={d.id}
              ref={(el) => {
                tags.current[i] = el
              }}
              className="glass absolute top-0 left-0 rounded-md px-2.5 py-1.5 whitespace-nowrap will-change-transform"
              style={{ display: d.risk > 0 || isHovered ? 'block' : 'none', zIndex: isHovered ? 2 : 1 }}
            >
              <div className="flex items-center gap-1.5 font-mono text-[10px] tracking-[0.12em] text-ink/90">
                <span className="size-1.5 rounded-full" style={{ background: riskColor(d.risk, pal) }} />
                {d.id}
              </div>
              <div className={`mt-0.5 text-[11px] text-ink/60 ${isHovered ? 'block' : 'hidden md:block'}`}>{isHovered ? `${d.name} · ${d.note}` : d.note}</div>
            </div>
          )
        })}
      </div>
    </div>
  )
}
