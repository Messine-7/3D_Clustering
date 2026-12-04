import { useState, useRef, useMemo, useEffect } from 'react'
import { Canvas, useThree, useFrame } from '@react-three/fiber'
import { OrbitControls } from '@react-three/drei'
import * as THREE from 'three'
import { C, CLUSTER_SERIES, FONT, TOOLTIP_BOX } from './theme'

export const colorOf = c => CLUSTER_SERIES[Number(c) % CLUSTER_SERIES.length]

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
// - axes normalisés, puis clusters séparés les uns des autres sans chevauchement.
const HEIGHT = 680           // hauteur totale ; le titre et les étiquettes sont posés devant, en haut
const RADIUS = 6             // demi-étendue de la scène, en unités monde
const SEP_MARGIN = 1.1       // espace entre deux clusters, en multiple de la somme de leurs rayons
const CLUSTER_SCALE = 0.25   // rayon d'un cluster = CLUSTER_SCALE × racine cubique de son nombre d'avis
const PACK = 1.5             // écart initial des centres, en rayons moyens (la séparation corrige ensuite)
const SEP_COVER = 0.9        // part des avis d'un cluster contenue dans sa sphère d'encombrement
// Diamètre d'une bulle = POINT_LINK_RATIO × longueur médiane des liens. Un lien
// n'est visible que s'il est plus long que les bulles qu'il relie : à 1, la moitié
// des liens dépassent, la constellation se lit et les bulles restent détachées.
const POINT_LINK_RATIO = 0.4
const FOV = 50
const AUTO_ROTATE_SPEED = 0.3   // ≈ un tour en 3 min 20
const HOLD_MS = 200              // clic maintenu au-delà de ce délai : la rotation s'arrête
const LABEL_FONT = `600 13px ${FONT}`
const PANEL_SPACE = 360         // largeur du panneau de cluster (340) + sa marge droite (20)
const LABEL_EASE = 6           // vitesse de glissement des titres (plus bas = plus doux)

// Graphe des 3 plus proches voisins : chaque bulle est reliée par 3 branches aux
// bulles les plus proches de son cluster (une arête partagée n'est tracée qu'une fois).
const NEIGHBORS = 3

function knnSegments(idx, pos) {
  const n = idx.length
  const k = Math.min(NEIGHBORS, n - 1)
  if (k < 1) return []
  const seen = new Set()
  const segs = []
  const bestD = new Float64Array(k), bestJ = new Int32Array(k)
  for (let a = 0; a < n; a++) {
    bestD.fill(Infinity); bestJ.fill(-1)
    const pa = pos[idx[a]]
    for (let b = 0; b < n; b++) {
      if (b === a) continue
      const q = pos[idx[b]]
      const d = (q[0] - pa[0]) ** 2 + (q[1] - pa[1]) ** 2 + (q[2] - pa[2]) ** 2
      if (d >= bestD[k - 1]) continue
      let m = k - 1                          // insertion triée dans les k meilleurs
      while (m > 0 && bestD[m - 1] > d) { bestD[m] = bestD[m - 1]; bestJ[m] = bestJ[m - 1]; m-- }
      bestD[m] = d; bestJ[m] = b
    }
    for (let m = 0; m < k; m++) {
      const b = bestJ[m]
      if (b < 0) continue
      const key = a < b ? a * n + b : b * n + a
      if (seen.has(key)) continue
      seen.add(key)
      segs.push([idx[a], idx[b], bestD[m]])
    }
  }
  // Un avis isolé loin de son cluster tracerait un long trait à travers la vue :
  // on ne garde que les liens jusqu'à 3 fois la longueur médiane du cluster.
  const d2 = segs.map(s => s[2]).sort((x, y) => x - y)
  const maxD2 = (d2[Math.floor(d2.length / 2)] ?? 0) * 9
  return segs.filter(s => s[2] <= maxD2).map(([i, j]) => [i, j])
}

// Épaisseur des clusters : UMAP produit souvent des clusters plats ou en aiguille
// (axe le plus fin à 10-30 % du plus long), qui disparaissent quand la scène tourne
// et les présente par la tranche. Chaque cluster est étiré le long de ses axes
// principaux vers une forme plus ronde : écart-type de chaque axe multiplié par
// (moyenne géométrique / écart-type)^ROUNDING. 0 = forme d'origine, 1 = boule ;
// à 0,5 un rapport 0,1 devient 0,32 et 0,3 devient 0,55 : la forme reste lisible.
const ROUNDING = 0.5

// Axes principaux d'une matrice symétrique 3×3 (méthode de Jacobi) :
// renvoie les valeurs propres et les vecteurs propres (en colonnes de V).
function eigenSym3(M) {
  const A = M.map(r => r.slice())
  const V = [[1, 0, 0], [0, 1, 0], [0, 0, 1]]
  for (let sweep = 0; sweep < 30; sweep++) {
    if (Math.abs(A[0][1]) + Math.abs(A[0][2]) + Math.abs(A[1][2]) < 1e-12) break
    for (const [p, q] of [[0, 1], [0, 2], [1, 2]]) {
      if (Math.abs(A[p][q]) < 1e-15) continue
      const th = (A[q][q] - A[p][p]) / (2 * A[p][q])
      const t = (th >= 0 ? 1 : -1) / (Math.abs(th) + Math.sqrt(th * th + 1))
      const c = 1 / Math.sqrt(t * t + 1), sn = t * c
      for (let k = 0; k < 3; k++) { const a = A[k][p], b = A[k][q]; A[k][p] = c * a - sn * b; A[k][q] = sn * a + c * b }
      for (let k = 0; k < 3; k++) { const a = A[p][k], b = A[q][k]; A[p][k] = c * a - sn * b; A[q][k] = sn * a + c * b }
      for (let k = 0; k < 3; k++) { const a = V[k][p], b = V[k][q]; V[k][p] = c * a - sn * b; V[k][q] = sn * a + c * b }
    }
  }
  return { values: [A[0][0], A[1][1], A[2][2]], V }
}

// Écarts au centre d'un cluster, arrondis le long de ses axes principaux
function roundedOffsets(idx, arr, c) {
  const off = idx.map(i => [0, 1, 2].map(k => arr[i][k] - c[k]))
  if (idx.length < 4 || ROUNDING <= 0) return off
  const cov = [0, 1, 2].map(a => [0, 1, 2].map(b => off.reduce((s, o) => s + o[a] * o[b], 0) / off.length))
  const { values, V } = eigenSym3(cov)
  const sd = values.map(v => Math.sqrt(Math.max(v, 1e-12)))
  const g = Math.cbrt(sd[0] * sd[1] * sd[2])
  const f = sd.map(x => (g / x) ** ROUNDING)
  return off.map(o => {
    const proj = [0, 1, 2].map(j => (o[0] * V[0][j] + o[1] * V[1][j] + o[2] * V[2][j]) * f[j])
    return [0, 1, 2].map(k => proj[0] * V[k][0] + proj[1] * V[k][1] + proj[2] * V[k][2])
  })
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

  // Séparation des clusters : chaque cluster est une sphère (rayon couvrant 90 %
  // de ses avis). Les sphères qui se chevauchent sont repoussées l'une de l'autre
  // jusqu'à ne plus se toucher ; chaque cluster est déplacé d'un bloc, sa forme
  // interne est conservée. Un cluster générique, au centre du nuage, ne reste donc
  // plus noyé au milieu des autres.
  //
  // Avant cela, trois corrections de lisibilité :
  // - épaisseur : chaque cluster est arrondi le long de ses axes principaux (ROUNDING) ;
  // - taille : chaque cluster est remis à l'échelle pour que son rayon suive la
  //   racine cubique de son nombre d'avis (densité de bulles homogène, liens visibles) ;
  // - rapprochement : les centres sont ramenés vers le milieu en gardant leur
  //   direction ; la séparation ci-dessous écarte ensuite juste ce qu'il faut.
  const groups = Object.values(members).map(idx => {
    const c = centerOf(idx, norm)
    const off = roundedOffsets(idx, norm, c)
    const d = off.map(o => Math.hypot(...o)).sort((a, b) => a - b)
    const r0 = d[Math.floor((d.length - 1) * SEP_COVER)] || 0.1
    const r = CLUSTER_SCALE * Math.cbrt(idx.length)
    return { idx, off, orig: c, s: r / r0, c: c.slice(), r }
  })
  const meanR = groups.reduce((s, g) => s + g.r, 0) / (groups.length || 1)
  const spread = Math.max(...groups.map(g => Math.hypot(...g.orig))) || 1
  groups.forEach(g => { g.c = g.orig.map(v => (v / spread) * meanR * PACK) })
  for (let it = 0; it < 300; it++) {
    let moved = false
    for (let a = 0; a < groups.length; a++) {
      for (let b = a + 1; b < groups.length; b++) {
        const A = groups[a], B = groups[b]
        let dir = [0, 1, 2].map(k => B.c[k] - A.c[k])
        let d = Math.hypot(...dir)
        const need = (A.r + B.r) * SEP_MARGIN
        if (d >= need) continue
        if (d < 1e-6) { dir = [Math.cos(a + b), Math.sin(a + b), 0.3]; d = Math.hypot(...dir) }
        // Le plus gros cluster bouge moins que le petit
        const wA = B.idx.length / (A.idx.length + B.idx.length), wB = 1 - wA
        const push = (need - d) / d
        for (let k = 0; k < 3; k++) { A.c[k] -= dir[k] * push * wA; B.c[k] += dir[k] * push * wB }
        moved = true
      }
    }
    if (!moved) break
  }
  const exploded = norm.slice()
  groups.forEach(g => {
    g.idx.forEach((i, m) => { exploded[i] = g.off[m].map((v, k) => g.c[k] + v * g.s) })
  })
  // Recentrage : le nuage reste au centre de la rotation
  const gc = [0, 1, 2].map(k => exploded.reduce((s, q) => s + q[k], 0) / n)
  exploded.forEach((q, i) => { exploded[i] = q.map((v, k) => v - gc[k]) })
  const ext = Math.max(...exploded.map(q => Math.max(...q.map(Math.abs)))) || 1
  const pos = exploded.map(q => q.map(v => (v / ext) * RADIUS))

  const clusters = Object.entries(members).map(([c, idx]) => {
    const center = centerOf(idx, pos)
    // Rayon « utile » du cluster : 85e centile des distances au centre
    const d = idx.map(i => Math.hypot(pos[i][0] - center[0], pos[i][1] - center[1], pos[i][2] - center[2])).sort((a, b) => a - b)
    return { cluster: Number(c), center, radius: d[Math.floor(d.length * 0.85)] ?? 0 }
  })
  const segs = Object.values(members).flatMap(idx => knnSegments(idx, pos))
  const len = segs.map(([a, b]) => Math.hypot(pos[a][0] - pos[b][0], pos[a][1] - pos[b][1], pos[a][2] - pos[b][2]))
    .sort((x, y) => x - y)
  const pointSize = POINT_LINK_RATIO * (len[Math.floor(len.length / 2)] || 0.05)
  return { pos, clusters, segs, pointSize }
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
    #include <colorspace_fragment>
  }
`

function PointCloud({ points, pos, pointSize, selected, onHover, onPick }) {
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
      uSize: { value: pointSize },
      uScale: { value: 1 },
      uHalo: { value: new THREE.Color(C.scene) },
    },
  }), [])
  material.uniforms.uSize.value = pointSize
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
      <lineBasicMaterial vertexColors transparent opacity={0.7} depthWrite={false} />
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

// Décale le rendu vers le bas de la moitié du bandeau posé en haut (titre + étiquettes) :
// le nuage reste centré dans la zone libre, sans réduire le champ ni la taille du canvas.
// Quand le panneau du cluster est ouvert, le rendu glisse aussi vers la gauche de la
// moitié de la largeur du panneau : le nuage reste centré dans l'espace visible.
// Le volet des étiquettes, à gauche, le fait glisser vers la droite de la même façon.
function ViewShift({ top, right, left = 0 }) {
  const cur = useRef({ x: 0, y: -top / 2 })
  const { invalidate } = useThree()
  useEffect(() => { invalidate() }, [top, right, left, invalidate])
  useFrame(({ camera, size }, delta) => {
    const tx = (right - left) / 2, ty = -top / 2
    const k = 1 - Math.exp(-Math.min(delta, 0.1) * 8)
    const c = cur.current
    c.x += (tx - c.x) * k
    c.y += (ty - c.y) * k
    if (Math.abs(tx - c.x) < 0.5) c.x = tx
    if (Math.abs(ty - c.y) < 0.5) c.y = ty
    camera.setViewOffset(size.width, size.height, c.x, c.y, size.width, size.height)
    camera.updateProjectionMatrix()
    if (c.x !== tx || c.y !== ty) invalidate()
  })
  return null
}

// Double-clic : la cible de l'orbite revient en douceur au centre du nuage, et la
// caméra reprend sa distance d'origine (l'angle de vue courant est conservé).
const HOME_DISTANCE = 15
function Recenter({ trigger }) {
  const { camera, controls, invalidate } = useThree()
  const active = useRef(false)
  useEffect(() => { if (trigger > 0) { active.current = true; invalidate() } }, [trigger, invalidate])
  const dir = useMemo(() => new THREE.Vector3(), [])
  const goal = useMemo(() => new THREE.Vector3(), [])
  useFrame((_, delta) => {
    if (!active.current || !controls) return
    const k = 1 - Math.exp(-Math.min(delta, 0.1) * 6)
    dir.subVectors(camera.position, controls.target).normalize()
    controls.target.lerp(goal.set(0, 0, 0), k)
    const dist = camera.position.distanceTo(controls.target)
    camera.position.copy(controls.target).addScaledVector(dir, dist + (HOME_DISTANCE - dist) * k)
    controls.update()
    if (controls.target.length() < 0.01 && Math.abs(dist - HOME_DISTANCE) < 0.01) active.current = false
    else invalidate()
  })
  return null
}

function LabelLayout({ layout, names, labelRefs, panelOpen, panelTop, reservedTop, avoid = [] }) {
  const memo = useRef({})            // dernier placement retenu, pour la stabilité
  const v = useMemo(() => new THREE.Vector3(), [])

  useFrame(({ camera, size, invalidate }, delta) => {
    const W = size.width, H = size.height
    const k = 1 - Math.exp(-Math.min(delta, 0.1) * LABEL_EASE)   // facteur de lissage, indépendant du framerate
    let moving = false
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

    // Zones interdites aux titres : bandeau du titre, volet des étiquettes, panneau
    // du cluster. Un titre ne s'y pose jamais, même faute de meilleure place.
    const forbidden = [[0, 0, W, reservedTop], ...avoid]
    if (panelOpen) forbidden.push([W - 380, panelTop, W, H])
    const hitsForbidden = (x0, y0, x1, y1) => forbidden.some(b => x0 < b[2] && x1 > b[0] && y0 < b[3] && y1 > b[1])
    const boxes = forbidden.slice()                      // + titres déjà placés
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

      const tryPlace = (qx, qy, L) => {
        const ex = c[0] + qx * L * Math.SQRT1_2, ey = c[1] + qy * L * Math.SQRT1_2
        const ux = ex + qx * (tw + 8)
        const x0 = Math.min(ex, ux), x1 = Math.max(ex, ux), y0 = ey - 20, y1 = ey + 2
        if (x0 < 4 || x1 > W - 4 || y0 < 4 || y1 > H - 4) return null
        if (hitsBox(x0, y0, x1, y1) || hitsPoint(x0, y0, x1, y1)) return null
        return { ex, ey, ux, qx, box: [x0, y0, x1, y1] }
      }

      const L_MIN = 14, L_STEP = 4, L_MAX = Math.max(rs * 2.5, 120) + 60
      const prev = memo.current[cl.cluster]
      let best = null

      // Hystérésis : tant que le placement précédent (diagonale + longueur) reste
      // libre, on le garde. On ne raccourcit que d'un pas par image, et une nouvelle
      // recherche n'a lieu que si l'ancien placement entre en conflit.
      if (prev?.q) {
        const kept = tryPlace(prev.q[0], prev.q[1], prev.L)
        if (kept) {
          const shorter = prev.L - L_STEP >= L_MIN && tryPlace(prev.q[0], prev.q[1], prev.L - L_STEP)
          best = shorter ? { ...shorter, q: prev.q, L: prev.L - L_STEP } : { ...kept, q: prev.q, L: prev.L }
        }
      }

      // Sinon, diagonale la plus courte possible : on part tout près du centre et on
      // allonge par petits pas ; à chaque longueur, les 4 diagonales sont testées
      // (celle de l'image précédente en premier, pour éviter que le titre saute).
      if (!best) {
        const pq = prev?.q
        const order = pq ? [pq, ...quads.filter(q => q[0] !== pq[0] || q[1] !== pq[1])] : quads
        for (let L = L_MIN; L <= L_MAX && !best; L += L_STEP) {
          for (const q of order) {
            const r = tryPlace(q[0], q[1], L)
            if (r) { best = { ...r, q, L }; break }
          }
        }
      }
      if (!best) {
        // Aucun emplacement libre : diagonale principale, au plus loin, ramenée dans le
        // cadre. Le titre peut alors chevaucher des bulles ou un autre titre, mais
        // jamais une zone interdite : dans ce cas, il est masqué jusqu'à la prochaine place.
        const [qx, qy] = quads[0]
        const L = L_MAX
        const ex = Math.min(W - tw - 16, Math.max(tw + 16, c[0] + qx * L * Math.SQRT1_2))
        const ey = Math.min(H - 6, Math.max(26, c[1] + qy * L * Math.SQRT1_2))
        const ux = ex + qx * (tw + 8)
        const box = [Math.min(ex, ux), ey - 20, Math.max(ex, ux), ey + 2]
        if (hitsForbidden(...box)) {
          refs.group.style.visibility = 'hidden'
          delete memo.current[cl.cluster]
          continue
        }
        best = { ex, ey, ux, qx, box, q: null, L }
      }
      boxes.push([best.box[0] - 6, best.box[1] - 4, best.box[2] + 6, best.box[3] + 4])

      // Lissage : le coude (relatif au centre du cluster, pour que la flèche reste
      // accrochée) et le côté du titre glissent vers leur cible au lieu d'y sauter.
      const tx = best.ex - c[0], ty = best.ey - c[1]
      const s = prev?.ox !== undefined ? prev : { ox: tx, oy: ty, side: best.qx }
      s.ox += (tx - s.ox) * k
      s.oy += (ty - s.oy) * k
      s.side += (best.qx - s.side) * k
      if (Math.abs(tx - s.ox) > 0.3 || Math.abs(ty - s.oy) > 0.3 || Math.abs(best.qx - s.side) > 0.01) moving = true
      memo.current[cl.cluster] = { q: best.q, L: best.L, ox: s.ox, oy: s.oy, side: s.side }

      const ex = c[0] + s.ox, ey = c[1] + s.oy
      const dir = s.side >= 0 ? 1 : -1
      const ux = ex + s.side * (tw + 8)
      refs.line.setAttribute('points', `${c[0]},${c[1]} ${ex},${ey} ${ux},${ey}`)
      refs.text.setAttribute('x', ex + dir * 4)
      refs.text.setAttribute('y', ey - 6)
      refs.text.setAttribute('text-anchor', dir > 0 ? 'start' : 'end')
      refs.text.style.opacity = Math.min(1, Math.abs(s.side) * 1.5)   // fondu pendant un changement de côté
      // Pendant le glissement, le titre lissé peut traverser une zone interdite : masqué
      const sx0 = Math.min(ex, ux), sx1 = Math.max(ex, ux)
      refs.group.style.visibility = hitsForbidden(sx0, ey - 20, sx1, ey + 2) ? 'hidden' : 'visible'
    }
    // Rendu à la demande : on redemande des images tant que les titres glissent
    if (moving) invalidate()
  })
  return null
}

// Pendant la rotation, le nuage défile sous un curseur immobile ; r3f ne relance
// le lancer de rayon qu'au mouvement de la souris. On le relance ici une dizaine
// de fois par seconde tant qu'un avis est survolé : l'infobulle suit l'avis
// réellement sous le curseur, puis disparaît quand il s'en éloigne.
function HoverRefresh({ active }) {
  const events = useThree(s => s.events)
  const last = useRef(0)
  useFrame(({ clock }) => {
    if (!active || clock.elapsedTime - last.current < 0.1) return
    last.current = clock.elapsedTime
    events.update?.()
  })
  return null
}

function AutoRotateControls({ autoRotate }) {
  return (
    <OrbitControls
      makeDefault
      enableDamping dampingFactor={0.08}
      // Clic gauche : rotation ; clic molette ou droit : déplacer la scène (outil main) ;
      // le zoom reste sur la roulette.
      mouseButtons={{ LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.PAN }}
      screenSpacePanning
      minDistance={4} maxDistance={40}
      autoRotate={autoRotate} autoRotateSpeed={AUTO_ROTATE_SPEED}
    />
  )
}

function WordCloudPanel({ cluster, name, words, avgPredict, nReviews, description, onClose, top = 20 }) {
  const { placed, viewBox } = useMemo(() => layoutWords(words), [words])
  const color = colorOf(cluster)

  return (
    <div style={{
      position: 'absolute', top, right: 20,
      background: C.scene,
      borderRadius: 16,
      boxShadow: 'var(--relief-2)',
      padding: '18px 20px',
      width: 340,
      maxWidth: 'calc(100% - 40px)',
      maxHeight: `calc(100% - ${top + 20}px)`,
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

      {/* Note moyenne prédite par BERT sur les avis du cluster */}
      {avgPredict != null && (
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, marginBottom: 14 }}>
          <span style={{ fontSize: 26, fontWeight: 800, letterSpacing: -0.5, color: C.encre }}>
            {avgPredict.toLocaleString('fr-FR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}
            <span style={{ fontSize: 14, fontWeight: 600, color: C.texte2 }}> / 5</span>
          </span>
          <span style={{ fontSize: 13, color: C.texte2 }}>
            note moyenne prédite · {nReviews.toLocaleString('fr-FR')} avis
          </span>
        </div>
      )}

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
                fill: p.rank === 0 ? color : C.encre,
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

// ── Volet des étiquettes ─────────────────────────────────────────────────────
// Liste des clusters (clic = sélection), interrupteurs des titres fléchés et de
// l'avis affiché au survol d'une bulle.
// Se replie en un simple bouton ; l'état est gardé d'une visite à l'autre.
function usePersistentFlag(key, initial) {
  const [v, setV] = useState(() => {
    try { const s = localStorage.getItem(key); return s === null ? initial : s === '1' } catch { return initial }
  })
  useEffect(() => { try { localStorage.setItem(key, v ? '1' : '0') } catch { /* stockage indisponible */ } }, [key, v])
  return [v, setV]
}

function SwitchRow({ label, on, onChange }) {
  return (
    <label className="switch-row">
      <span>{label}</span>
      <button type="button" role="switch" aria-checked={on} className={`switch ${on ? 'on' : ''}`} onClick={() => onChange(!on)} />
    </label>
  )
}

function ClusterDrawer({ items, selected, onPick, open, onToggle, showLabels, onShowLabels, showTooltips, onShowTooltips, top, drawerRef }) {
  return (
    <div ref={drawerRef} className={`cluster-drawer ${open ? 'open' : ''}`} style={{ top }}>
      <button className="cluster-drawer-head" onClick={onToggle} aria-expanded={open}>
        <span>Clusters <span className="cluster-drawer-count">{items.length}</span></span>
        <span className="cluster-drawer-chevron" aria-hidden="true">›</span>
      </button>
      {open && (
        <>
          <SwitchRow label="Titres et flèches" on={showLabels} onChange={onShowLabels} />
          <SwitchRow label="Avis au survol" on={showTooltips} onChange={onShowTooltips} />
          <div className="cluster-drawer-list">
            {items.map(it => (
              <button
                key={it.cluster}
                className={`legend-item ${selected === it.cluster ? 'active' : ''}`}
                onClick={() => onPick(it.cluster)}
              >
                <span className="legend-dot" style={{ background: colorOf(it.cluster) }} />
                <span className="legend-name">{it.name}</span>
                <span>{it.count.toLocaleString('fr-FR')} avis</span>
              </button>
            ))}
          </div>
        </>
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
        <span>Note prédite <span style={{ color: C.encre }}>{stars(point.overall_predict)}</span></span>
      </div>
    </div>
  )
}



export default function ClusterMap({ points, keywords = {}, descriptions = {}, selectedCluster = null, onSelectCluster = () => {}, style = {}, overlay = null }) {
  const [hovered, setHovered] = useState(null)
  // Hauteur du bandeau posé devant la scène (titre + étiquettes), mesurée en continu
  const overlayRef = useRef(null)
  const [overlayH, setOverlayH] = useState(0)
  useEffect(() => {
    const el = overlayRef.current
    if (!el) { setOverlayH(0); return }
    const ro = new ResizeObserver(() => setOverlayH(el.offsetHeight))
    ro.observe(el)
    return () => ro.disconnect()
  }, [overlay !== null, points?.length > 0])
  const [holding, setHolding] = useState(false)   // bouton maintenu ou scène glissée
  const [panning, setPanning] = useState(false)
  const [recenter, setRecenter] = useState(0)
  const pointerStart = useRef(null)   // position et minuteur du clic, pour distinguer clic et maintien
  const [tooltipPos, setTooltipPos] = useState({ x: 0, y: 0, containerW: 0 })
  const containerRef = useRef(null)
  const labelRefs = useRef({})
  // Volet des étiquettes : ouvert ou replié, titres fléchés affichés ou non, et sa
  // boîte à l'écran (zone interdite aux titres, décalage du nuage vers la droite)
  const [drawerOpen, setDrawerOpen] = usePersistentFlag('clusterMap.drawerOpen', true)
  const [showLabels, setShowLabels] = usePersistentFlag('clusterMap.showLabels', true)
  const [showTooltips, setShowTooltips] = usePersistentFlag('clusterMap.showTooltips', true)
  const drawerRef = useRef(null)
  const [drawerBox, setDrawerBox] = useState(null)
  useEffect(() => {
    const el = drawerRef.current
    if (!el) { setDrawerBox(null); return }
    const measure = () => setDrawerBox([el.offsetLeft, el.offsetTop, el.offsetLeft + el.offsetWidth, el.offsetTop + el.offsetHeight])
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [points?.length > 0, overlayH])

  const layout = useMemo(() => (points?.length ? layout3D(points) : null), [points])
  // Note moyenne prédite et nombre d'avis par cluster (panneau du cluster sélectionné)
  const clusterStats = useMemo(() => {
    const acc = {}
    ;(points || []).forEach(p => {
      if (!(p.overall_predict > 0)) return
      const a = (acc[p.cluster] ??= { sum: 0, n: 0 })
      a.sum += p.overall_predict; a.n += 1
    })
    return Object.fromEntries(Object.entries(acc).map(([c, a]) => [c, { avg: a.sum / a.n, n: a.n }]))
  }, [points])
  const names = useMemo(() => {
    const out = {}
    layout?.clusters.forEach(c => { out[c.cluster] = clusterName(keywords, c.cluster) })
    return out
  }, [layout, keywords])
  // Étiquettes du volet : du plus gros cluster au plus petit
  const drawerItems = useMemo(() => {
    const count = {}
    ;(points || []).forEach(p => { count[p.cluster] = (count[p.cluster] || 0) + 1 })
    return Object.entries(count)
      .map(([c, n]) => ({ cluster: Number(c), count: n, name: names[c] ?? clusterName(keywords, c) }))
      .sort((a, b) => b.count - a.count)
  }, [points, names, keywords])

  const reducedMotion = useMemo(
    () => typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches,
    [],
  )
  useEffect(() => () => clearTimeout(pointerStart.current?.timer), [])

  const overlayBox = overlay && (
    <div ref={overlayRef} className="map-overlay">{overlay}</div>
  )

  if (!points || points.length === 0) {
    return (
      <div style={{ position: 'relative', ...style }}>
        {overlay && <div className="map-overlay" style={{ position: 'static' }}>{overlay}</div>}
        <div className="empty" style={{ height: HEIGHT / 2, display: 'flex', flexDirection: 'column', justifyContent: 'center', gap: 6 }}>
          <strong style={{ color: C.encre }}>En attente de données clustérisées</strong>
          Le DAG kmeans_pipeline doit avoir tourné au moins une fois.
        </div>
      </div>
    )
  }

  // Rotation lente en continu. Elle ne s'arrête que le temps d'une manipulation :
  // clic gauche maintenu (au-delà de HOLD_MS) ou scène glissée (rotation à la main,
  // déplacement au clic droit ou molette). Elle reprend dès que le bouton est relâché.
  // Survol, roulette et clic de sélection d'un cluster ne l'arrêtent pas.
  const autoRotate = !reducedMotion && !holding
  const onPointerDown = e => {
    if (e.target.tagName !== 'CANVAS') return
    clearTimeout(pointerStart.current?.timer)
    const s = { x: e.clientX, y: e.clientY, timer: setTimeout(() => setHolding(true), HOLD_MS) }
    pointerStart.current = s
    window.addEventListener('pointerup', () => {
      clearTimeout(s.timer)
      if (pointerStart.current === s) pointerStart.current = null
      setHolding(false)
    }, { once: true })
  }
  const onPointerMove = e => {
    const s = pointerStart.current
    if (s && Math.hypot(e.clientX - s.x, e.clientY - s.y) > 4) { clearTimeout(s.timer); setHolding(true) }
  }

  // Après un clic, le nuage glisse sous un curseur immobile : le survol est effacé
  // au moment du clic (HoverRefresh le recalcule ensuite pendant la rotation).
  const pick = c => { setHovered(null); onSelectCluster(selectedCluster === c ? null : c) }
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
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      // Clic molette : bloque le défilement automatique du navigateur et affiche la main fermée
      onMouseDown={e => {
        if (e.button !== 1) return
        e.preventDefault()
        setPanning(true)
        window.addEventListener('mouseup', () => setPanning(false), { once: true })
      }}
      // Double-clic dans la scène (pas sur le panneau ni les étiquettes) : recentrer
      onDoubleClick={e => { if (e.target.tagName === 'CANVAS') setRecenter(n => n + 1) }}
      style={{ position: 'relative', height: HEIGHT, background: C.scene, borderRadius: 10, overflow: 'hidden', ...style }}
    >
      <Canvas
        frameloop={autoRotate ? 'always' : 'demand'}
        dpr={[1, 1.5]}
        camera={{ position: [0, 0, 15], fov: FOV }}
        raycaster={{ params: { Points: { threshold: layout.pointSize * 0.6 } } }}
        style={{ cursor: panning ? 'grabbing' : hovered !== null ? 'crosshair' : 'grab' }}
      >
        <color attach="background" args={[C.scene]} />
        <Links points={points} pos={layout.pos} segs={layout.segs} selected={selectedCluster} />
        <PointCloud
          points={points}
          pos={layout.pos}
          pointSize={layout.pointSize}
          selected={selectedCluster}
          onHover={setHovered}
          onPick={pick}
        />
        <ViewShift
          top={overlayH}
          right={selectedCluster !== null ? PANEL_SPACE : 0}
          left={drawerOpen && drawerBox ? drawerBox[2] : 0}
        />
        <Recenter trigger={recenter} />
        {showLabels && (
          <LabelLayout
            layout={layout} names={names} labelRefs={labelRefs}
            panelOpen={selectedCluster !== null} panelTop={overlayH} reservedTop={overlayH}
            avoid={drawerBox ? [[drawerBox[0] - 8, drawerBox[1] - 8, drawerBox[2] + 8, drawerBox[3] + 8]] : []}
          />
        )}
        <AutoRotateControls autoRotate={autoRotate} />
        <HoverRefresh active={showTooltips && autoRotate && hovered !== null} />
      </Canvas>

      {/* Titres : ligne diagonale depuis le centre, puis titre souligné. Positions
          écrites à chaque image par LabelLayout, sans re-rendu React. */}
      {showLabels && <svg width="100%" height={HEIGHT} style={{ position: 'absolute', inset: 0, pointerEvents: 'none', zIndex: 2 }}>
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
                stroke={colorOf(cl.cluster)}
                strokeWidth={isSel ? 2 : 1.4}
              />
              <text
                ref={el => { (labelRefs.current[cl.cluster] ??= {}).text = el }}
                onClick={() => pick(cl.cluster)}
                style={{
                  font: LABEL_FONT,
                  fill: C.encre,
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
      </svg>}

      {overlayBox}

      <ClusterDrawer
        items={drawerItems}
        selected={selectedCluster}
        onPick={pick}
        open={drawerOpen}
        onToggle={() => setDrawerOpen(o => !o)}
        showLabels={showLabels}
        onShowLabels={setShowLabels}
        showTooltips={showTooltips}
        onShowTooltips={setShowTooltips}
        top={overlayH || 20}
        drawerRef={drawerRef}
      />

      {showTooltips && hovered !== null && points[hovered] && (
        <PointTooltip point={points[hovered]} name={names[points[hovered].cluster]} pos={tooltipPos} />
      )}

      {selectedCluster !== null && selectedWords && (
        <WordCloudPanel
          cluster={selectedCluster}
          name={names[selectedCluster] ?? clusterName(keywords, selectedCluster)}
          words={selectedWords}
          avgPredict={clusterStats[selectedCluster]?.avg ?? null}
          nReviews={clusterStats[selectedCluster]?.n ?? 0}
          description={descriptions[String(selectedCluster)] ?? null}
          onClose={() => onSelectCluster(null)}
          top={overlayH || 20}
        />
      )}
    </div>
  )
}
