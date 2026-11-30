import { useState, useRef, useMemo } from 'react'
import { Canvas } from '@react-three/fiber'
import { OrbitControls, Line } from '@react-three/drei'

const COLORS = ['#ef4444', '#3b82f6', '#22c55e', '#f59e0b', '#a855f7']
const SCALE = 12

// 20 positions [cx, cy, rotation] dans un viewBox 270×190
// Ordre décroissant de score : pos 0 = mot le plus important (centre, plus grand)
const WORD_POSITIONS = [
  [135,  95,   0],  //  0 – centre dominant
  [ 62,  60,   0],  //  1 – haut-gauche
  [213,  78,  90],  //  2 – droite vertical
  [135, 158,   0],  //  3 – bas-centre
  [ 25, 108,  90],  //  4 – gauche vertical
  [192,  28,   0],  //  5 – haut-droite
  [ 72, 155,   0],  //  6 – bas-gauche
  [207, 152,  90],  //  7 – bas-droite vertical
  [135,  20,   0],  //  8 – haut-centre
  [258,  50,   0],  //  9 – loin droite-haut
  [ 15,  42,   0],  // 10 – loin gauche-haut
  [103, 122,  90],  // 11 – centre-gauche vertical
  [182, 120,   0],  // 12 – centre-droite
  [ 45, 178,   0],  // 13 – loin bas-gauche
  [240, 175,   0],  // 14 – loin bas-droite
  [162,  50,  90],  // 15 – haut-droite inner vertical
  [ 55,  20,   0],  // 16 – haut-gauche outer
  [198,   8,   0],  // 17 – tout en haut droite
  [258, 130,  90],  // 18 – droite-bas vertical
  [ 10, 160,   0],  // 19 – loin bas-gauche outer
]

function Scene({ points, onClusterClick, onPointHover }) {
  const { groups, centroids } = useMemo(() => {
    const groups = {}
    points.forEach(p => {
      if (!groups[p.cluster]) groups[p.cluster] = []
      groups[p.cluster].push(p)
    })
    const centroids = {}
    Object.entries(groups).forEach(([c, pts]) => {
      centroids[c] = [
        pts.reduce((s, p) => s + p.x * SCALE, 0) / pts.length,
        pts.reduce((s, p) => s + p.y * SCALE, 0) / pts.length,
        pts.reduce((s, p) => s + p.z * SCALE, 0) / pts.length,
      ]
    })
    return { groups, centroids }
  }, [points])

  return (
    <>
      {points.map((p, i) => (
        <mesh
          key={`pt-${i}`}
          position={[p.x * SCALE, p.y * SCALE, p.z * SCALE]}
          onPointerOver={(e) => {
            e.stopPropagation()
            document.body.style.cursor = 'crosshair'
            onPointHover(p)
          }}
          onPointerOut={(e) => {
            e.stopPropagation()
            document.body.style.cursor = 'auto'
            onPointHover(null)
          }}
        >
          <sphereGeometry args={[0.13, 14, 14]} />
          <meshStandardMaterial
            color={COLORS[p.cluster % 5]}
            emissive={COLORS[p.cluster % 5]}
            emissiveIntensity={0.35}
          />
        </mesh>
      ))}

      {Object.entries(groups).map(([clusterId, pts]) => {
        const centroid = centroids[clusterId]
        const color = COLORS[Number(clusterId) % 5]
        return pts.map((p, i) => (
          <Line
            key={`line-${clusterId}-${i}`}
            points={[[centroid[0], centroid[1], centroid[2]], [p.x * SCALE, p.y * SCALE, p.z * SCALE]]}
            color={color} lineWidth={0.4} opacity={0.3} transparent
          />
        ))
      })}

      {Object.entries(centroids).map(([clusterId, pos]) => (
        <mesh
          key={`c-${clusterId}`}
          position={pos}
          onClick={(e) => { e.stopPropagation(); onClusterClick(Number(clusterId)) }}
          onPointerOver={(e) => { e.stopPropagation(); document.body.style.cursor = 'pointer' }}
          onPointerOut={(e) => { e.stopPropagation(); document.body.style.cursor = 'auto' }}
        >
          <sphereGeometry args={[0.45, 20, 20]} />
          <meshStandardMaterial
            color={COLORS[Number(clusterId) % 5]}
            emissive={COLORS[Number(clusterId) % 5]}
            emissiveIntensity={1}
            transparent opacity={0.85}
          />
        </mesh>
      ))}
    </>
  )
}

function WordCloudOverlay({ cluster, words, color, description, onClose }) {
  const sorted = [...words].sort((a, b) => b.score - a.score).slice(0, 20)
  const max = sorted[0]?.score ?? 1
  const min = sorted[sorted.length - 1]?.score ?? 0
  const norm = s => max > min ? (s - min) / (max - min) : 0.5

  return (
    <div style={{
      position: 'absolute', top: 12, right: 12,
      background: 'rgba(8, 13, 26, 0.94)',
      border: `1px solid ${color}45`,
      borderRadius: 10,
      padding: '0.6rem 0.75rem',
      width: 290,
      backdropFilter: 'blur(8px)',
      zIndex: 10,
    }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.5rem' }}>
        <span style={{ fontSize: '0.62rem', color, textTransform: 'uppercase', fontWeight: 700, letterSpacing: '0.08em' }}>
          Cluster {cluster}
        </span>
        <button onClick={onClose} style={{ background: 'none', border: 'none', color: '#475569', cursor: 'pointer', fontSize: '1.1rem', lineHeight: 1, padding: 0 }}>
          ×
        </button>
      </div>

      {/* SVG word cloud */}
      <svg viewBox="0 0 270 190" width="100%" style={{ display: 'block', overflow: 'visible' }}>
        {sorted.map((kw, i) => {
          if (i >= WORD_POSITIONS.length) return null
          const [cx, cy, rot] = WORD_POSITIONS[i]
          const n = norm(kw.score)
          const fs = Math.round(11 + n * 19)       // 11 – 30 px
          const opacity = 0.45 + n * 0.55           // 0.45 – 1.0
          const weight = n > 0.55 ? 700 : n > 0.25 ? 600 : 400
          return (
            <text
              key={i}
              x={cx} y={cy}
              textAnchor="middle"
              dominantBaseline="middle"
              transform={rot ? `rotate(${rot},${cx},${cy})` : undefined}
              style={{
                fontSize: `${fs}px`,
                fontFamily: 'Inter, system-ui, sans-serif',
                fontWeight: weight,
                fill: color,
                fillOpacity: opacity,
                userSelect: 'none',
              }}
            >
              {kw.word}
            </text>
          )
        })}
      </svg>

      {description && (
        <div style={{
          marginTop: '0.5rem', paddingTop: '0.5rem',
          borderTop: `1px solid ${color}28`,
          fontSize: '0.7rem', color: '#94a3b8', lineHeight: 1.55,
          whiteSpace: 'pre-line',
        }}>
          {description}
        </div>
      )}
    </div>
  )
}

function PointTooltip({ point, pos }) {
  const color = COLORS[point.cluster % 5]
  const stars = n => '★'.repeat(Math.max(1, Math.min(5, Math.round(n))))

  return (
    <div style={{
      position: 'absolute',
      left: Math.min(pos.x + 14, pos.containerW - 250),
      top: pos.y,
      transform: 'translateY(-110%)',
      background: 'rgba(8, 13, 26, 0.96)',
      border: `1px solid ${color}55`,
      borderRadius: 8,
      padding: '0.45rem 0.65rem',
      maxWidth: 235,
      pointerEvents: 'none',
      zIndex: 20,
      backdropFilter: 'blur(6px)',
    }}>
      <div style={{ fontSize: '0.6rem', color, fontWeight: 700, marginBottom: '0.3rem', letterSpacing: '0.06em' }}>
        Cluster {point.cluster} · <span style={{ color: '#475569', fontWeight: 400 }}>{point.asin}</span>
      </div>
      <div style={{ fontSize: '0.71rem', color: '#e2e8f0', lineHeight: 1.5, marginBottom: '0.35rem', fontStyle: 'italic' }}>
        "{point.text}"
      </div>
      <div style={{ fontSize: '0.62rem', color: '#64748b', display: 'flex', gap: '0.75rem' }}>
        <span>Réel <span style={{ color: '#fbbf24' }}>{stars(point.overall)}</span></span>
        <span>Prédit <span style={{ color }}>{stars(point.overall_predict)}</span></span>
      </div>
    </div>
  )
}

export default function KMeans3D({ points, keywords = {}, descriptions = {} }) {
  const [selectedCluster, setSelectedCluster] = useState(null)
  const [hoveredPoint, setHoveredPoint] = useState(null)
  const [tooltipPos, setTooltipPos] = useState({ x: 0, y: 0, containerW: 0 })
  const containerRef = useRef(null)

  if (!points || points.length === 0) {
    return (
      <div style={{
        height: 480, display: 'flex', alignItems: 'center', justifyContent: 'center',
        background: '#0b1120', borderRadius: 8, color: '#334155',
        fontSize: '0.85rem', flexDirection: 'column', gap: '0.5rem',
      }}>
        <span style={{ fontSize: '2rem' }}>🔵</span>
        En attente de données clustérisées…
        <span style={{ fontSize: '0.75rem' }}>Le DAG kmeans_pipeline doit avoir tourné au moins une fois</span>
      </div>
    )
  }

  const selectedWords = selectedCluster !== null ? (keywords[String(selectedCluster)] ?? null) : null
  const selectedColor = selectedCluster !== null ? COLORS[selectedCluster % 5] : '#fff'

  const handleMouseMove = (e) => {
    const rect = containerRef.current?.getBoundingClientRect()
    if (!rect) return
    setTooltipPos({ x: e.clientX - rect.left, y: e.clientY - rect.top, containerW: rect.width })
  }

  return (
    <div
      ref={containerRef}
      onMouseMove={handleMouseMove}
      style={{ position: 'relative', height: 480, background: '#0b1120', borderRadius: 8, overflow: 'hidden' }}
    >
      <Canvas camera={{ position: [0, 0, 13], fov: 55 }} gl={{ antialias: true }}>
        <color attach="background" args={['#0b1120']} />
        <ambientLight intensity={0.5} />
        <pointLight position={[20, 20, 20]} intensity={1.5} />
        <pointLight position={[-20, -10, -20]} intensity={0.6} color="#6366f1" />

        <Scene
          points={points}
          onClusterClick={setSelectedCluster}
          onPointHover={setHoveredPoint}
        />

        <OrbitControls
          enableDamping dampingFactor={0.06}
          minDistance={5} maxDistance={60}
        />
      </Canvas>

      {hoveredPoint && (
        <PointTooltip point={hoveredPoint} pos={tooltipPos} />
      )}

      {selectedCluster !== null && selectedWords && (
        <WordCloudOverlay
          cluster={selectedCluster}
          words={selectedWords}
          color={selectedColor}
          description={descriptions[String(selectedCluster)] ?? null}
          onClose={() => setSelectedCluster(null)}
        />
      )}
    </div>
  )
}
