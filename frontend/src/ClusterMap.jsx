import { useState, useRef, useMemo, useEffect } from 'react'
import { Canvas, useThree, useFrame } from '@react-three/fiber'
import { OrbitControls } from '@react-three/drei'
import * as THREE from 'three'
import { C, SERIES, FONT, TOOLTIP_BOX } from './theme'

const colorOf = c => SERIES[Number(c) % SERIES.length]

// Nom d'un cluster : le mot le plus pondéré de son nuage de mots. Si un autre
// cluster porte déjà ce mot (cluster de plus petit numéro prioritaire), on prend le suivant.
export function clusterName(keywords, c) {
  const used = new Set()
  const ids = Object.keys(keywords || {}).map(Number).sort((a, b) => a - b)
  for (const id of ids) {
    const words = keywords[String(id)]
    const ranked = Array.isArray(words) ? [...words].sort((a, b) => b.score - a.score) : []
    const pick = ranked.find(w => !used.has(w.word))?.word
    if (id === Number(c)) return pick ?? `Cluster ${c}`
    if (pick) used.add(pick)
  }
  return `Cluster ${c}`
}
// Nuage de mots : placement en spirale d'Archimède, du mot le plus important
// (au centre) au moins important, en évitant les chevauchements. Le viewBox est
// ensuite resserré sur les mots placés, pour un nuage compact et centré.
const CHAR_W = 0.56   // largeur moyenne d'un caractère, en fraction de la taille de police
const PAD = 3

function layoutWords(words) {
  const sorted = [...words].sort((a, b) => b.score - a.score).slice(0, 30)
  if (sorted.length === 0) return { placed: [], viewBox: '0 0 10 10' }
  const max = sorted[0].score
  const min = sorted[sorted.length - 1].score
  const norm = s => (max > min ? (s - min) / (max - min) : 0.5)

  const placed = []
  const collides = r => placed.some(o =>
    r.x0 < o.x1 + PAD && r.x1 > o.x0 - PAD && r.y0 < o.y1 + PAD && r.y1 > o.y0 - PAD)

  sorted.forEach((kw, i) => {
    const n = Math.sqrt(norm(kw.score))
    const fs = Math.round(12 + n * 26)                 // 12 – 38 px
    const vertical = i > 0 && i % 4 === 2              // ~1 mot sur 4 à la verticale
    const tw = kw.word.length * fs * CHAR_W
    const th = fs * 0.9
    const [w, h] = vertical ? [th, tw] : [tw, th]
    for (let t = 0; t < 600; t += 0.12) {
      const cx = 1.5 * 2.2 * t * Math.cos(t)          // spirale étirée en largeur
      const cy = 2.2 * t * Math.sin(t)
      const r = { x0: cx - w / 2, x1: cx + w / 2, y0: cy - h / 2, y1: cy + h / 2 }
      if (!collides(r)) {
        placed.push({ ...r, cx, cy, fs, vertical, n, rank: i, word: kw.word })
        break
      }
    }
  })

  const x0 = Math.min(...placed.map(p => p.x0)) - 4
  const y0 = Math.min(...placed.map(p => p.y0)) - 4
  const x1 = Math.max(...placed.map(p => p.x1)) + 4
  const y1 = Math.max(...placed.map(p => p.y1)) + 4
  return { placed, viewBox: `${x0} ${y0} ${x1 - x0} ${y1 - y0}` }
}



// ── Scène 3D allégée ─────────────────────────────────────────────────────────
// - tous les avis tiennent dans UN seul objet THREE.Points (un seul draw call),
//   dessinés en disques plats par un petit shader ; les liens d'un cluster tiennent
//   dans UN seul objet LineSegments ;
// - rendu à la demande quand la scène est immobile ; rotation lente au repos ;
// - axes normalisés et clusters écartés du centre pour qu'ils ne se collent pas.
const HEIGHT = 560
const RADIUS = 6             // demi-étendue de la scène, en unités monde
const EXPLODE = 1.1          // écartement supplémentaire des clusters (0 = projection brute)
const POINT_SIZE = 0.17      // diamètre d'un point, en unités monde
const FOV = 50
const AUTO_ROTATE_SPEED = 0.3   // ≈ un tour en 3 min 20
const RESUME_AFTER_MS = 2500    // reprise de la rotation après une manipulation
const LABEL_FONT = `600 13px ${FONT}`

// Arbre couvrant minimal (Prim) : relie chaque bulle à sa plus proche voisine du
// même cluster, sans boucle. Donne la « constellation » de chaque cluster.
function mstSegments(idx, pos) {
  const n = idx.length
  if (n < 2) return []
  const inTree = new Uint8Array(n)
  const dist = new Float64Array(n).fill(Infinity)
  const from = new Int32Array(n).fill(-1)
  dist[0] = 0
  const segs = []
  for (let it = 0; it < n; it++) {
    let u = -1, best = Infinity
    for (let i = 0; i < n; i++) if (!inTree[i] && dist[i] < best) { best = dist[i]; u = i }
    inTree[u] = 1
    if (from[u] >= 0) segs.push([idx[from[u]], idx[u]])
    const pu = pos[idx[u]]
    for (let i = 0; i < n; i++) {
      if (inTree[i]) continue
      const q = pos[idx[i]]
      const d = (q[0] - pu[0]) ** 2 + (q[1] - pu[1]) ** 2 + (q[2] - pu[2]) ** 2
      if (d < dist[i]) { dist[i] = d; from[i] = u }
    }
  }
  return segs
}

function layout3D(points) {
  const n = points.length
  const axes = ['x', 'y', 'z']
  // Chaque axe ramené à la même dispersion : le nuage n'est plus aplati
  const mean = axes.map(a => points.reduce((s, p) => s + p[a], 0) / n)
  const std = axes.map((a, k) => Math.sqrt(points.reduce((s, p) => s + (p[a] - mean[k]) ** 2, 0) / n) || 1)
  const norm = points.map(p => axes.map((a, k) => (p[a] - mean[k]) / std[k]))

  const members = {}
  points.forEach((p, i) => (members[p.cluster] ??= []).push(i))
  const centerOf = (idx, arr) => [0, 1, 2].map(k => idx.reduce((s, i) => s + arr[i][k], 0) / idx.length)

  const exploded = norm.slice()
  Object.values(members).forEach(idx => {
    const c = centerOf(idx, norm)
    idx.forEach(i => { exploded[i] = norm[i].map((v, k) => v + c[k] * EXPLODE) })
  })
  const ext = Math.max(...exploded.map(q => Math.max(...q.map(Math.abs)))) || 1
  const pos = exploded.map(q => q.map(v => (v / ext) * RADIUS))

  const clusters = Object.entries(members).map(([c, idx]) => {
    const center = centerOf(idx, pos)
    // Rayon « utile » du cluster : 85e centile des distances au centre
    const d = idx.map(i => Math.hypot(pos[i][0] - center[0], pos[i][1] - center[1], pos[i][2] - center[2])).sort((a, b) => a - b)
    return { cluster: Number(c), center, radius: d[Math.floor(d.length * 0.85)] ?? 0 }
  })
  const segs = Object.values(members).flatMap(idx => mstSegments(idx, pos))
  return { pos, clusters, segs }
}

const VERT = /* glsl */`
  attribute vec3 aColor;
  attribute float aAlpha;
  uniform float uSize;
  uniform float uScale;
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    vColor = aColor;
    vAlpha = aAlpha;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_PointSize = uSize * uScale / -mv.z;
    gl_Position = projectionMatrix * mv;
  }
`
const FRAG = /* glsl */`
  uniform vec3 uHalo;
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    float d = length(gl_PointCoord - 0.5);
    if (d > 0.5) discard;
    vec3 col = d < 0.44 ? vColor : uHalo;      // disque plat + liseré clair fin
    gl_FragColor = vec4(col, vAlpha * smoothstep(0.5, 0.47, d));
  }
`

function PointCloud({ points, pos, selected, onHover, onPick }) {
  const { size, gl } = useThree()
  const geometry = useMemo(() => {
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos.flat(), 3))
    const col = new THREE.Color()
    const colors = points.flatMap(p => col.set(colorOf(p.cluster)).toArray())
    g.setAttribute('aColor', new THREE.Float32BufferAttribute(colors, 3))
    g.setAttribute('aAlpha', new THREE.Float32BufferAttribute(new Float32Array(points.length).fill(1), 1))
    return g
  }, [points, pos])

  // Sélection : seul l'attribut d'opacité change, la géométrie reste en place
  useMemo(() => {
    const a = geometry.getAttribute('aAlpha')
    points.forEach((p, i) => { a.array[i] = selected === null || Number(p.cluster) === selected ? 1 : 0.1 })
    a.needsUpdate = true
  }, [geometry, points, selected])

  const material = useMemo(() => new THREE.ShaderMaterial({
    vertexShader: VERT,
    fragmentShader: FRAG,
    transparent: true,
    uniforms: {
      uSize: { value: POINT_SIZE },
      uScale: { value: 1 },
      uHalo: { value: new THREE.Color(C.scene) },
    },
  }), [])
  material.uniforms.uScale.value = (size.height * gl.getPixelRatio()) / (2 * Math.tan((FOV * Math.PI) / 360))
  material.depthWrite = selected === null

  return (
    <points
      geometry={geometry}
      material={material}
      renderOrder={1}
      onPointerMove={e => { e.stopPropagation(); onHover(e.index) }}
      onPointerOut={() => onHover(null)}
      onClick={e => { e.stopPropagation(); onPick(Number(points[e.index].cluster)) }}
    />
  )
}

function Links({ points, pos, segs, selected }) {
  const geometry = useMemo(() => {
    const g = new THREE.BufferGeometry()
    const arr = new Float32Array(segs.length * 6)
    segs.forEach(([a, b], s) => { arr.set(pos[a], s * 6); arr.set(pos[b], s * 6 + 3) })
    g.setAttribute('position', new THREE.BufferAttribute(arr, 3))
    g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(segs.length * 6), 3))
    return g
  }, [pos, segs])

  // Couleur du cluster, fondue dans la matière quand un autre cluster est sélectionné
  useMemo(() => {
    const attr = geometry.getAttribute('color')
    const bg = new THREE.Color(C.scene), col = new THREE.Color()
    segs.forEach(([a], s) => {
      const c = Number(points[a].cluster)
      col.set(colorOf(c))
      if (selected !== null && c !== selected) col.lerp(bg, 0.92)
      attr.array.set(col.toArray(), s * 6)
      attr.array.set(col.toArray(), s * 6 + 3)
    })
    attr.needsUpdate = true
  }, [geometry, segs, points, selected])

  return (
    <lineSegments geometry={geometry}>
      <lineBasicMaterial vertexColors transparent opacity={0.5} depthWrite={false} />
    </lineSegments>
  )
}

// ── Titres déportés ──────────────────────────────────────────────────────────
// À chaque image : une ligne diagonale part du centre du cluster jusqu'à un coude,
// puis un trait horizontal souligne le titre. Le coude est placé hors du cluster,
// et la position retenue est la première (diagonale × distance) dont le titre ne
// recouvre aucune bulle, aucun autre titre et ne sort pas du cadre.
let measureCtx = null
function textWidth(t) {
  measureCtx ??= document.createElement('canvas').getContext('2d')
  measureCtx.font = LABEL_FONT
  return measureCtx.measureText(t).width
}

function LabelLayout({ layout, names, labelRefs, panelOpen }) {
  const memo = useRef({})            // dernier placement retenu, pour la stabilité
  const v = useMemo(() => new THREE.Vector3(), [])

  useFrame(({ camera, size }) => {
    const W = size.width, H = size.height
    const toScreen = p => {
      v.set(p[0], p[1], p[2]).project(camera)
      return [(v.x + 1) / 2 * W, (1 - v.y) / 2 * H]
    }

    // Bulles projetées à l'écran, rangées dans une grille pour des tests rapides
    const CELL = 24
    const grid = new Map()
    const step = Math.max(1, Math.ceil(layout.pos.length / 3000))
    for (let i = 0; i < layout.pos.length; i += step) {
      const [x, y] = toScreen(layout.pos[i])
      const k = `${Math.floor(x / CELL)},${Math.floor(y / CELL)}`
      const cell = grid.get(k)
      cell ? cell.push(x, y) : grid.set(k, [x, y])
    }
    const PR = 5    // rayon d'une bulle à l'écran, marge comprise
    const hitsPoint = (x0, y0, x1, y1) => {
      for (let gx = Math.floor((x0 - PR) / CELL); gx <= Math.floor((x1 + PR) / CELL); gx++) {
        for (let gy = Math.floor((y0 - PR) / CELL); gy <= Math.floor((y1 + PR) / CELL); gy++) {
          const cell = grid.get(`${gx},${gy}`)
          if (!cell) continue
          for (let j = 0; j < cell.length; j += 2) {
            const x = cell[j], y = cell[j + 1]
            if (x > x0 - PR && x < x1 + PR && y > y0 - PR && y < y1 + PR) return true
          }
        }
      }
      return false
    }

    const boxes = panelOpen ? [[W - 380, 0, W, H]] : []
    const hitsBox = (x0, y0, x1, y1) => boxes.some(b => x0 < b[2] && x1 > b[0] && y0 < b[3] && y1 > b[1])

    const g = toScreen([0, 0, 0])
    const focal = (H / 2) / Math.tan((FOV * Math.PI) / 360)

    for (const cl of layout.clusters) {
      const refs = labelRefs.current[cl.cluster]
      if (!refs?.line || !refs?.text || !refs?.group) continue
      const c = toScreen(cl.center)
      const depth = camera.position.distanceTo(v.set(...cl.center)) || 1
      const rs = (cl.radius * focal) / depth
      const tw = textWidth(names[cl.cluster] ?? '')

      let dx = c[0] - g[0], dy = c[1] - g[1]
      const sx = dx >= 0 ? 1 : -1, sy = dy >= 0 ? 1 : -1
      const quads = [[sx, sy], [sx, -sy], [-sx, sy], [-sx, -sy]]

      const tryPlace = (qi, k) => {
        const [qx, qy] = quads[qi]
        const L = rs + 18 + k * 22
        const ex = c[0] + qx * L * Math.SQRT1_2, ey = c[1] + qy * L * Math.SQRT1_2
        const ux = ex + qx * (tw + 8)
        const x0 = Math.min(ex, ux), x1 = Math.max(ex, ux), y0 = ey - 20, y1 = ey + 2
        if (x0 < 4 || x1 > W - 4 || y0 < 4 || y1 > H - 4) return null
        if (hitsBox(x0, y0, x1, y1) || hitsPoint(x0, y0, x1, y1)) return null
        return { ex, ey, ux, qx, box: [x0, y0, x1, y1] }
      }

      // Le placement précédent est gardé tant qu'il reste valable : pas de saut à chaque image
      const prev = memo.current[cl.cluster]
      let best = prev ? tryPlace(prev.qi, prev.k) : null
      if (best) best.key = prev
      for (let qi = 0; qi < 4 && !best; qi++) {
        for (let k = 0; k < 8 && !best; k++) {
          const r = tryPlace(qi, k)
          if (r) best = { ...r, key: { qi, k } }
        }
      }
      if (!best) {
        // Aucun emplacement libre : diagonale principale, au plus loin, ramenée dans le cadre
        const [qx, qy] = quads[0]
        const L = rs + 18 + 7 * 22
        const ex = Math.min(W - tw - 16, Math.max(tw + 16, c[0] + qx * L * Math.SQRT1_2))
        const ey = Math.min(H - 6, Math.max(26, c[1] + qy * L * Math.SQRT1_2))
        best = { ex, ey, ux: ex + qx * (tw + 8), qx, box: [ex, ey - 20, ex, ey], key: null }
      }
      memo.current[cl.cluster] = best.key
      boxes.push([best.box[0] - 6, best.box[1] - 4, best.box[2] + 6, best.box[3] + 4])

      refs.line.setAttribute('points', `${c[0]},${c[1]} ${best.ex},${best.ey} ${best.ux},${best.ey}`)
      refs.text.setAttribute('x', best.qx > 0 ? best.ex + 4 : best.ex - 4)
      refs.text.setAttribute('y', best.ey - 6)
      refs.text.setAttribute('text-anchor', best.qx > 0 ? 'start' : 'end')
      refs.group.style.visibility = 'visible'
    }
  })
  return null
}

function AutoRotateControls({ autoRotate, onStart, onEnd }) {
  return (
    <OrbitControls
      makeDefault
      enableDamping dampingFactor={0.08}
      minDistance={4} maxDistance={40}
      autoRotate={autoRotate} autoRotateSpeed={AUTO_ROTATE_SPEED}
      onStart={onStart} onEnd={onEnd}
    />
  )
}

function WordCloudPanel({ cluster, name, words, description, onClose }) {
  const { placed, viewBox } = useMemo(() => layoutWords(words), [words])
  const color = colorOf(cluster)

  return (
    <div style={{
      position: 'absolute', top: 20, right: 20,
      background: C.scene,
      borderRadius: 16,
      boxShadow: 'var(--relief-2)',
      padding: '18px 20px',
      width: 340,
      maxWidth: 'calc(100% - 40px)',
      maxHeight: 'calc(100% - 40px)',
      overflowY: 'auto',
      zIndex: 10,
      animation: 'extrusion var(--duree-base) var(--courbe-matiere) both',
    }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
        <span style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 15, fontWeight: 700 }}>
          <span className="legend-dot" style={{ background: color }} />
          {name}
        </span>
        <button className="icon-btn" onClick={onClose} aria-label="Fermer">×</button>
      </div>

      {/* Nuage de mots, posé dans un creux */}
      <div className="well" style={{ padding: '14px 12px', background: C.creux }}>
        <svg viewBox={viewBox} width="100%" style={{ display: 'block', maxHeight: 210 }}>
          {placed.map((p, i) => (
            <text
              key={i}
              x={p.cx} y={p.cy}
              textAnchor="middle"
              dominantBaseline="central"
              transform={p.vertical ? `rotate(-90,${p.cx},${p.cy})` : undefined}
              style={{
                fontSize: `${p.fs}px`,
                fontFamily: FONT,
                fontWeight: p.n > 0.6 ? 800 : p.n > 0.3 ? 600 : 400,
                letterSpacing: p.n > 0.6 ? '-0.04em' : 0,
                fill: p.rank === 0 ? C.acier : C.encre,
                fillOpacity: p.rank === 0 ? 1 : 0.45 + p.n * 0.55,
                userSelect: 'none',
              }}
            >
              {p.word}
            </text>
          ))}
        </svg>
      </div>

      {description ? (
        <div style={{ marginTop: 16, fontSize: 14, color: C.encre, lineHeight: 1.55, whiteSpace: 'pre-line' }}>
          {description.split(/(Synthèse\s*:|Avis\s*:)/).map((part, i) =>
            /^(Synthèse|Avis)\s*:$/.test(part)
              ? <strong key={i} style={{ fontWeight: 700 }}>{part}</strong>
              : <span key={i} style={{ color: C.texte2 }}>{part}</span>
          )}
        </div>
      ) : (
        <div style={{ marginTop: 16, fontSize: 13, color: C.texte2 }}>
          Synthèse en cours de génération par le LLM…
        </div>
      )}
    </div>
  )
}

function PointTooltip({ point, name, pos }) {
  const stars = n => '★'.repeat(Math.max(1, Math.min(5, Math.round(n))))
  return (
    <div style={{
      ...TOOLTIP_BOX,
      position: 'absolute',
      left: Math.max(8, Math.min(pos.x + 14, pos.containerW - 290)),
      top: pos.y,
      transform: 'translateY(-110%)',
      maxWidth: 280,
      pointerEvents: 'none',
      zIndex: 20,
    }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, fontWeight: 700, marginBottom: 6 }}>
        <span className="legend-dot" style={{ background: colorOf(point.cluster) }} />
        {name}
        <span className="mono" style={{ fontWeight: 400, fontSize: 12 }}>{point.asin}</span>
      </div>
      <div style={{ fontSize: 13, lineHeight: 1.5, marginBottom: 8 }}>
        « {point.text} »
      </div>
      <div style={{ fontSize: 12, color: C.texte2, display: 'flex', gap: 16 }}>
        <span>Réel <span style={{ color: C.encre }}>{stars(point.overall)}</span></span>
        <span>Prédit <span style={{ color: C.acier }}>{stars(point.overall_predict)}</span></span>
      </div>
    </div>
  )
}



export default function ClusterMap({ points, keywords = {}, descriptions = {}, selectedCluster = null, onSelectCluster = () => {} }) {
  const [hovered, setHovered] = useState(null)
  const [interacting, setInteracting] = useState(false)
  const [tooltipPos, setTooltipPos] = useState({ x: 0, y: 0, containerW: 0 })
  const containerRef = useRef(null)
  const labelRefs = useRef({})
  const resumeTimer = useRef(null)

  const layout = useMemo(() => (points?.length ? layout3D(points) : null), [points])
  const names = useMemo(() => {
    const out = {}
    layout?.clusters.forEach(c => { out[c.cluster] = clusterName(keywords, c.cluster) })
    return out
  }, [layout, keywords])

  const reducedMotion = useMemo(
    () => typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches,
    [],
  )
  useEffect(() => () => clearTimeout(resumeTimer.current), [])

  if (!points || points.length === 0) {
    return (
      <div className="empty" style={{ height: HEIGHT, display: 'flex', flexDirection: 'column', justifyContent: 'center', gap: 6 }}>
        <strong style={{ color: C.encre }}>En attente de données clustérisées</strong>
        Le DAG kmeans_pipeline doit avoir tourné au moins une fois.
      </div>
    )
  }

  // Rotation lente tant que personne ne manipule ni ne survole la scène
  const autoRotate = !reducedMotion && !interacting && hovered === null
  const onStart = () => { clearTimeout(resumeTimer.current); setInteracting(true) }
  const onEnd = () => {
    clearTimeout(resumeTimer.current)
    resumeTimer.current = setTimeout(() => setInteracting(false), RESUME_AFTER_MS)
  }

  const pick = c => onSelectCluster(selectedCluster === c ? null : c)
  const selectedWords = selectedCluster !== null ? (keywords[String(selectedCluster)] ?? []) : null

  const handleMouseMove = (e) => {
    const rect = containerRef.current?.getBoundingClientRect()
    if (!rect) return
    setTooltipPos({ x: e.clientX - rect.left, y: e.clientY - rect.top, containerW: rect.width })
  }

  return (
    <div
      ref={containerRef}
      onMouseMove={handleMouseMove}
      style={{ position: 'relative', height: HEIGHT, background: C.scene, borderRadius: 10, overflow: 'hidden' }}
    >
      <Canvas
        frameloop={autoRotate ? 'always' : 'demand'}
        dpr={[1, 1.5]}
        camera={{ position: [0, 0, 15], fov: FOV }}
        raycaster={{ params: { Points: { threshold: POINT_SIZE * 0.6 } } }}
        style={{ cursor: hovered !== null ? 'crosshair' : 'grab' }}
      >
        <color attach="background" args={[C.scene]} />
        <Links points={points} pos={layout.pos} segs={layout.segs} selected={selectedCluster} />
        <PointCloud
          points={points}
          pos={layout.pos}
          selected={selectedCluster}
          onHover={setHovered}
          onPick={pick}
        />
        <LabelLayout layout={layout} names={names} labelRefs={labelRefs} panelOpen={selectedCluster !== null} />
        <AutoRotateControls autoRotate={autoRotate} onStart={onStart} onEnd={onEnd} />
      </Canvas>

      {/* Titres : ligne diagonale depuis le centre, puis titre souligné. Positions
          écrites à chaque image par LabelLayout, sans re-rendu React. */}
      <svg width="100%" height={HEIGHT} style={{ position: 'absolute', inset: 0, pointerEvents: 'none', zIndex: 2 }}>
        {layout.clusters.map(cl => {
          const isSel = cl.cluster === selectedCluster
          const faded = selectedCluster !== null && !isSel
          return (
            <g
              key={cl.cluster}
              ref={el => { (labelRefs.current[cl.cluster] ??= {}).group = el }}
              style={{ visibility: 'hidden', opacity: faded ? 0.3 : 1, transition: 'opacity var(--duree-courte) var(--courbe-matiere)' }}
            >
              <polyline
                ref={el => { (labelRefs.current[cl.cluster] ??= {}).line = el }}
                fill="none"
                stroke={isSel ? C.acier : C.encre}
                strokeWidth={1}
                strokeOpacity={0.7}
              />
              <text
                ref={el => { (labelRefs.current[cl.cluster] ??= {}).text = el }}
                onClick={() => pick(cl.cluster)}
                style={{
                  font: LABEL_FONT,
                  fill: isSel ? C.acier : C.encre,
                  pointerEvents: 'auto',
                  cursor: 'pointer',
                  userSelect: 'none',
                }}
              >
                {names[cl.cluster]}
              </text>
            </g>
          )
        })}
      </svg>

      {hovered !== null && points[hovered] && (
        <PointTooltip point={points[hovered]} name={names[points[hovered].cluster]} pos={tooltipPos} />
      )}

      {selectedCluster !== null && selectedWords && (
        <WordCloudPanel
          cluster={selectedCluster}
          name={names[selectedCluster] ?? clusterName(keywords, selectedCluster)}
          words={selectedWords}
          description={descriptions[String(selectedCluster)] ?? null}
          onClose={() => onSelectCluster(null)}
        />
      )}
    </div>
  )
}
