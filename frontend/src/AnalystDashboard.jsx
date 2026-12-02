import { useState, useMemo } from 'react'
import {
  LineChart, Line, Bar, BarChart, PieChart, Pie, Cell, Treemap,
  XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer,
} from 'recharts'
import ClusterMap, { clusterName, colorOf } from './ClusterMap'
import { C, SERIES, STEEL_RAMP, GRID, AXIS, TT, FONT } from './theme'
import useFetchShared from './useFetch'

// En cas d'échec sans données déjà affichées : liste vide (message « aucune donnée »)
const useFetch = url => useFetchShared(url, { fallback: [] })

function ProductBars({ data, color }) {
  return (
    <ResponsiveContainer width="100%" height={260}>
      <BarChart data={data} layout="vertical" margin={{ left: 0, right: 12 }} barCategoryGap={4}>
        <CartesianGrid {...GRID} vertical horizontal={false} />
        <XAxis type="number" domain={[0, 5]} {...AXIS} />
        <YAxis type="category" dataKey="asin" {...AXIS} tick={{ ...AXIS.tick, fontSize: 11 }} width={92} />
        <Tooltip {...TT} formatter={v => [`${v} / 5`, 'Note moyenne']} />
        <Bar dataKey="avg_rating" name="Note moyenne" fill={color} radius={[0, 4, 4, 0]} maxBarSize={14} />
      </BarChart>
    </ResponsiveContainer>
  )
}

function Donut({ data, dataKey, nameKey, colors, height = 200, tooltip }) {
  return (
    <ResponsiveContainer width="100%" height={height}>
      <PieChart>
        <Pie
          data={data} dataKey={dataKey} nameKey={nameKey}
          cx="50%" cy="50%" innerRadius="58%" outerRadius="88%"
          stroke={C.scene} strokeWidth={2} paddingAngle={1}
        >
          {data.map((_, i) => <Cell key={i} fill={colors[i % colors.length]} />)}
        </Pie>
        <Tooltip {...TT} formatter={tooltip} />
      </PieChart>
    </ResponsiveContainer>
  )
}

// ── Treemap des mauvaises notes par cluster ──────────────────────────────────
// Surface d'une tuile = part d'avis à 1-2★ (prédits) dans SON cluster ; teinte de la
// rampe acier, du clair (peu de mauvaises notes) au foncé (beaucoup).
function BadTile(props) {
  const { x, y, width, height, name, pct, bad, n, cluster, maxPct, onPick, selectedCluster } = props
  const selected = selectedCluster === cluster
  if (!(width > 0 && height > 0) || pct === undefined) return null
  const t = maxPct > 0 ? pct / maxPct : 0
  const idx = Math.min(STEEL_RAMP.length - 1, Math.floor(t * STEEL_RAMP.length))
  const dark = idx >= 3
  const showText = width > 70 && height > 38
  return (
    <g style={{ cursor: 'pointer' }} onClick={() => onPick(cluster)}>
      <rect
        x={x + 2} y={y + 2} width={Math.max(0, width - 4)} height={Math.max(0, height - 4)} rx={8}
        fill={STEEL_RAMP[idx]}
        stroke={selected ? C.encre : 'none'} strokeWidth={selected ? 2 : 0}
      />
      {showText && (
        <>
          <text x={x + 12} y={y + 24} fill={dark ? '#FFFFFF' : C.encre}
                style={{ font: `700 14px ${FONT}` }}>{name}</text>
          <text x={x + 12} y={y + 42} fill={dark ? 'rgba(255,255,255,0.85)' : C.texte2}
                style={{ font: `500 12px ${FONT}` }}>
            {pct.toLocaleString('fr-FR', { maximumFractionDigits: 1 })} % · {bad} / {n} avis
          </text>
        </>
      )}
    </g>
  )
}

function BadClustersTreemap({ points, keywords, selected, onPick }) {
  const data = useMemo(() => {
    const acc = {}
    points.forEach(p => {
      if (!(p.overall_predict > 0)) return
      const a = (acc[p.cluster] ??= { n: 0, bad: 0 })
      a.n += 1
      if (p.overall_predict <= 2) a.bad += 1
    })
    return Object.entries(acc)
      .map(([c, a]) => ({
        cluster: Number(c),
        name: clusterName(keywords, c),
        n: a.n,
        bad: a.bad,
        pct: (a.bad / a.n) * 100,
      }))
      .filter(d => d.bad > 0)
      .sort((a, b) => b.pct - a.pct)
  }, [points, keywords])
  if (!data.length) return <div className="empty">Aucun avis à 1-2★ pour l'instant</div>
  const maxPct = data[0].pct
  return (
    <ResponsiveContainer width="100%" height={320}>
      <Treemap
        data={data}
        dataKey="pct"
        isAnimationActive={false}
        content={<BadTile maxPct={maxPct} onPick={onPick} selectedCluster={selected} />}
      >
        <Tooltip
          {...TT}
          formatter={(v, _n, item) => [
            `${v.toLocaleString('fr-FR', { maximumFractionDigits: 1 })} % (${item?.payload?.bad ?? '?'} / ${item?.payload?.n ?? '?'} avis)`,
            'Avis à 1-2★',
          ]}
        />
      </Treemap>
    </ResponsiveContainer>
  )
}

function LegendList({ items }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 16 }}>
      {items.map((d, i) => (
        <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 14 }}>
          <span className="legend-dot" style={{ background: d.color }} />
          <span style={{ color: C.texte2, minWidth: 36 }}>{d.label}</span>
          <strong style={{ fontWeight: 700 }}>{d.value}</strong>
          {d.extra && <span style={{ color: C.texte2, fontSize: 13 }}>{d.extra}</span>}
        </div>
      ))}
    </div>
  )
}

export default function AnalystDashboard() {
  const [asin, setAsin] = useState('')

  const topProducts   = useFetch('/analytics/top-products?limit=50')
  const worstProducts = useFetch('/analytics/worst-products?limit=10')
  const curve         = useFetch(asin ? `/analytics/sentiment-curve?asin=${encodeURIComponent(asin)}` : '/analytics/sentiment-curve')
  const distribution  = useFetch(asin ? `/analytics/distribution?asin=${encodeURIComponent(asin)}` : '/analytics/distribution')
  const langDist      = useFetch('/analytics/language-distribution?limit=3')
  const clusters      = useFetch('/datascience/clusters')
  const clusterKw     = useFetch('/datascience/cluster-keywords')
  const clusterDesc   = useFetch('/datascience/cluster-descriptions')
  const [selectedCluster, setSelectedCluster] = useState(null)

  const asinList = topProducts ? topProducts.slice(0, 30).map(p => p.asin) : []
  const top10    = topProducts ? topProducts.slice(0, 10) : []
  const worst10  = worstProducts ?? []
  const distTotal = (distribution || []).reduce((s, d) => s + d.count, 0)

  // HDBSCAN laisse en bruit (cluster -1) les avis qui n'appartiennent à aucun groupe dense :
  // ils sont comptés mais pas affichés dans la vue 3D
  const allPoints = Array.isArray(clusters) ? clusters : null
  const clustered = useMemo(() => (allPoints ? allPoints.filter(p => p.cluster >= 0) : null), [allPoints])
  const clusterCounts = {}
  ;(clustered || []).forEach(p => { clusterCounts[p.cluster] = (clusterCounts[p.cluster] || 0) + 1 })

  return (
    <div className="gap">

      {/* ── Thèmes des avis (embeddings, UMAP, HDBSCAN) en 3D : premier graphique ── */}
      {/* Scène 3D sur toute la carte (padding annulé) ; titre et étiquettes posés devant */}
      <div className="card" style={clustered ? { padding: 0, overflow: 'hidden' } : undefined}>
        {!clustered
          ? (
          <>
            <div className="card-title">Topic modeling 3D</div>
            <div className="spinner">Chargement…</div>
          </>
          ) : (
          <ClusterMap
            points={clustered}
            keywords={clusterKw && !Array.isArray(clusterKw) ? clusterKw : {}}
            descriptions={clusterDesc && !Array.isArray(clusterDesc) ? clusterDesc : {}}
            selectedCluster={selectedCluster}
            onSelectCluster={setSelectedCluster}
            style={{ borderRadius: 'var(--radius-l)' }}
            overlay={
              <>
                <div className="card-title">Topic modeling 3D</div>
                {clustered.length > 0 && (
                  <div className="legend" style={{ marginTop: 16 }}>
                    {Object.entries(clusterCounts).sort((a, b) => Number(a[0]) - Number(b[0])).map(([c, cnt]) => (
                      <button
                        key={c}
                        className={`legend-item ${selectedCluster === Number(c) ? 'active' : ''}`}
                        onClick={() => setSelectedCluster(selectedCluster === Number(c) ? null : Number(c))}
                      >
                        <span className="legend-dot" style={{ background: colorOf(c) }} />
                        {clusterName(clusterKw && !Array.isArray(clusterKw) ? clusterKw : {}, c)} <span>{cnt} avis</span>
                      </button>
                    ))}
                  </div>
                )}
              </>
            }
          />
        )}
      </div>

      {/* ── Sentiment et volume : deux graphiques alignés, une échelle chacun ── */}
      <div className="card">
        <div className="filter-row">
          <div>
            <div className="card-title">Sentiment dans le temps</div>
            <div className="card-sub">Note moyenne prédite par BERT, puis volume de commentaires sur la même période</div>
          </div>
          <select value={asin} onChange={e => setAsin(e.target.value)} aria-label="Produit">
            <option value="">Tous les produits</option>
            {asinList.map(a => <option key={a} value={a}>{a}</option>)}
          </select>
        </div>
        {!curve
          ? <div className="spinner">Chargement…</div>
          : curve.length === 0
            ? <div className="empty">Aucune donnée : lancez d'abord le DAG reviews_pipeline</div>
            : (
          <>
            <ResponsiveContainer width="100%" height={200}>
              <LineChart data={curve} syncId="sentiment" margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
                <CartesianGrid {...GRID} />
                <XAxis dataKey="date" {...AXIS} hide />
                <YAxis domain={[1, 5]} {...AXIS} width={44} />
                <Tooltip {...TT} formatter={v => [`${v} / 5`, 'Sentiment moyen']} />
                <Line type="monotone" dataKey="avg_predict" name="Sentiment moyen"
                      stroke={C.acier} strokeWidth={2} dot={false} activeDot={{ r: 5, stroke: C.scene, strokeWidth: 2 }} />
              </LineChart>
            </ResponsiveContainer>
            <ResponsiveContainer width="100%" height={120}>
              <BarChart data={curve} syncId="sentiment" margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
                <CartesianGrid {...GRID} />
                <XAxis dataKey="date" {...AXIS} />
                <YAxis {...AXIS} width={44} tickFormatter={v => v.toLocaleString('fr-FR')} />
                <Tooltip {...TT} formatter={v => [v.toLocaleString('fr-FR'), 'Commentaires']} />
                <Bar dataKey="count" name="Commentaires" fill={SERIES[2]} radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </>
        )}
      </div>

      <div className="grid-4">
        <div className="card">
          <div className="card-title">Mieux notés</div>
          <div className="card-sub">Top 10 des produits, note moyenne sur 5</div>
          {!top10.length ? <div className="empty">Aucune donnée</div> : <ProductBars data={top10} color={C.acier} />}
        </div>

        <div className="card">
          <div className="card-title">Moins bien notés</div>
          <div className="card-sub">10 produits les plus faibles, note moyenne sur 5</div>
          {!worst10.length ? <div className="empty">Aucune donnée</div> : <ProductBars data={worst10} color={SERIES[1]} />}
        </div>

        <div className="card">
          <div className="card-title">Distribution des notes</div>
          <div className="card-sub">{asin ? `Produit ${asin}` : 'Tous les produits'}</div>
          {!distribution
            ? <div className="spinner">Chargement…</div>
            : distribution.length === 0
              ? <div className="empty">Aucune donnée</div>
              : (
            <>
              <Donut data={distribution} dataKey="count" nameKey="star" colors={STEEL_RAMP}
                     tooltip={(v, n) => [v.toLocaleString('fr-FR'), `${n} étoile(s)`]} />
              <LegendList items={distribution.map((d, i) => ({
                color: STEEL_RAMP[i % 5],
                label: `${d.star}★`,
                value: `${distTotal ? Math.round(d.count / distTotal * 100) : 0} %`,
                extra: `(${d.count.toLocaleString('fr-FR')})`,
              }))} />
            </>
          )}
        </div>

        <div className="card">
          <div className="card-title">Langues</div>
          <div className="card-sub">Les 3 langues les plus présentes</div>
          {!langDist
            ? <div className="spinner">Chargement…</div>
            : langDist.length === 0
              ? <div className="empty">Aucune donnée</div>
              : (
            <>
              <Donut data={langDist} dataKey="count" nameKey="langue" colors={SERIES}
                     tooltip={(v, n) => [v.toLocaleString('fr-FR'), n]} />
              <LegendList items={langDist.map((d, i) => ({
                color: SERIES[i % SERIES.length],
                label: d.langue,
                value: `${d.pct} %`,
                extra: `(${d.count.toLocaleString('fr-FR')})`,
              }))} />
            </>
          )}
        </div>
      </div>

      {/* ── Clusters où les mauvaises notes pèsent le plus (part de leur propre cluster) ── */}
      <div className="card">
        <div className="card-title">Clusters les plus mal notés</div>
        <div className="card-sub">Part des avis notés 1 ou 2★ par BERT dans chaque cluster · surface et teinte proportionnelles · clic pour ouvrir le cluster</div>
        {!clustered
          ? <div className="spinner">Chargement…</div>
          : (
          <BadClustersTreemap
            points={clustered}
            keywords={clusterKw && !Array.isArray(clusterKw) ? clusterKw : {}}
            selected={selectedCluster}
            onPick={c => setSelectedCluster(selectedCluster === c ? null : c)}
          />
        )}
      </div>
    </div>
  )
}
