import { useState, useEffect, Suspense } from 'react'
import {
  LineChart, Line, BarChart, Bar, PieChart, Pie, Cell,
  XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer,
} from 'recharts'
import KMeans3D from './KMeans3D'

const CLUSTER_COLORS = ['#ef4444', '#3b82f6', '#22c55e', '#f59e0b', '#a855f7']
const TT = { contentStyle: { background: '#111827', border: '1px solid #1f2d40', borderRadius: '8px', fontSize: '0.8rem' }, itemStyle: { color: '#cbd5e1' } }

function PipelineTooltip({ active, payload, label }) {
  if (!active || !payload?.length) return null
  const total = payload.reduce((s, p) => s + (p.value || 0), 0)
  return (
    <div style={{ background: '#111827', border: '1px solid #1f2d40', borderRadius: 8, padding: '0.6rem 0.9rem', fontSize: '0.75rem' }}>
      <p style={{ color: '#94a3b8', marginBottom: '0.4rem' }}>{label}</p>
      {payload.map((p, i) => (
        <p key={i} style={{ color: p.fill }}>{p.name} : {p.value} ms</p>
      ))}
      <p style={{ color: '#f1f5f9', marginTop: '0.4rem', borderTop: '1px solid #1f2d40', paddingTop: '0.3rem' }}>
        Total : {total} ms
      </p>
    </div>
  )
}

export default function ScienceDashboard() {
  const [comparison,       setComparison]       = useState(null)
  const [clusters,         setClusters]         = useState(null)
  const [metrics,          setMetrics]          = useState(null)
  const [sentimentCurve,   setSentimentCurve]   = useState(null)
  const [predStats,        setPredStats]        = useState(null)
  const [clusterKeywords,    setClusterKeywords]    = useState({})
  const [clusterDescriptions, setClusterDescriptions] = useState({})

  useEffect(() => {
    const REFRESH_MS = 30_000
    const fetchers = [
      ['/datascience/overall-comparison',    setComparison],
      ['/datascience/clusters',              setClusters],
      ['/analytics/pipeline-metrics?limit=60', setMetrics],
      ['/analytics/sentiment-curve',         setSentimentCurve],
      ['/datascience/prediction-stats',      setPredStats],
      ['/datascience/cluster-keywords',      setClusterKeywords],
      ['/datascience/cluster-descriptions',  setClusterDescriptions],
    ]
    const run = () => fetchers.forEach(([url, set]) =>
      fetch(url).then(r => r.json()).then(set).catch(() => set(null))
    )
    run()
    const id = setInterval(run, REFRESH_MS)
    return () => clearInterval(id)
  }, [])

  // Ignore first inference run (model cold-start)
  const metricsDisplay = metrics ? metrics.slice(1) : []
  const lastRun = metricsDisplay.at(-1)
  const avgBert = metricsDisplay.length
    ? Math.round(metricsDisplay.reduce((s, r) => s + r.t_bert_ms, 0) / metricsDisplay.length)
    : null

  const donutData = predStats
    ? [
        { name: 'Justes',  value: predStats.correct, fill: 'hsl(210, 70%, 55%)' },
        { name: 'Fausses', value: predStats.wrong,   fill: 'hsl(5, 75%, 55%)'   },
      ]
    : []

  const clusterCounts = {}
  ;(clusters || []).forEach(p => { clusterCounts[p.cluster] = (clusterCounts[p.cluster] || 0) + 1 })

  return (
    <div className="gap">

      {/* ── Courbe réel vs prédit ─────────────────────────────────────────── */}
      <div className="card full">
        <div className="card-title">Note réelle vs Note BERT prédite dans le temps</div>
        {!sentimentCurve
          ? <div className="spinner">Chargement…</div>
          : sentimentCurve.length === 0
            ? <div className="empty">Aucune donnée — lancez d'abord le DAG reviews_pipeline</div>
            : (
          <ResponsiveContainer width="100%" height={230}>
            <LineChart data={sentimentCurve} margin={{ top: 4, right: 16, bottom: 0, left: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#1f2d40" />
              <XAxis dataKey="date" stroke="#334155" tick={{ fontSize: 11, fill: '#64748b' }} />
              <YAxis domain={[1, 5]} stroke="#334155" tick={{ fontSize: 11, fill: '#64748b' }} />
              <Tooltip {...TT} />
              <Legend wrapperStyle={{ fontSize: '0.75rem' }} />
              <Line type="monotone" dataKey="avg_actual"  name="Note réelle"       stroke="#3b82f6" strokeWidth={2} dot={false} />
              <Line type="monotone" dataKey="avg_predict" name="Note BERT prédite"  stroke="#a855f7" strokeWidth={2} dot={false} strokeDasharray="6 3" />
            </LineChart>
          </ResponsiveContainer>
        )}
      </div>

      {/* ── Barres + donut + RMSE ─────────────────────────────────────────── */}
      <div className="grid-3">

        {/* Grouped bar */}
        <div className="card">
          <div className="card-title">Réel vs Prédit par étoile</div>
          {!comparison
            ? <div className="spinner">Chargement…</div>
            : comparison.length === 0
              ? <div className="empty">Aucune donnée</div>
              : (
          <ResponsiveContainer width="100%" height={220}>
            <BarChart data={comparison} margin={{ top: 4, right: 8, bottom: 0, left: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#1f2d40" />
              <XAxis dataKey="star" tickFormatter={v => `${v}★`} stroke="#334155" tick={{ fontSize: 11, fill: '#64748b' }} />
              <YAxis stroke="#334155" tick={{ fontSize: 11, fill: '#64748b' }} />
              <Tooltip {...TT} labelFormatter={v => `${v} étoile${v > 1 ? 's' : ''}`} />
              <Legend wrapperStyle={{ fontSize: '0.75rem' }} />
              <Bar dataKey="actual"    name="Réel"        fill="#3b82f6" radius={[4, 4, 0, 0]} />
              <Bar dataKey="predicted" name="Prédit BERT" fill="#a855f7" radius={[4, 4, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
          )}
        </div>

        {/* Single donut: justes vs fausses */}
        <div className="card">
          <div className="card-title">Prédictions justes vs fausses</div>
          {!predStats
            ? <div className="spinner">Chargement…</div>
            : predStats.correct + predStats.wrong === 0
              ? <div className="empty">Aucune donnée</div>
              : (
          <ResponsiveContainer width="100%" height={210}>
            <PieChart>
              <Pie
                data={donutData} dataKey="value" cx="50%" cy="50%"
                innerRadius={52} outerRadius={78}
                label={({ cx, cy, midAngle, innerRadius, outerRadius, percent }) => {
                  const R = Math.PI / 180
                  const r = innerRadius + (outerRadius - innerRadius) * 0.5
                  const x = cx + r * Math.cos(-midAngle * R)
                  const y = cy + r * Math.sin(-midAngle * R)
                  return (
                    <text x={x} y={y} fill="#fff" textAnchor="middle" dominantBaseline="central"
                          style={{ fontSize: '0.72rem', fontWeight: 700 }}>
                      {`${(percent * 100).toFixed(0)}%`}
                    </text>
                  )
                }}
                labelLine={false}
              >
                {donutData.map((e, i) => <Cell key={i} fill={e.fill} />)}
              </Pie>
              <Legend
                payload={donutData.map(d => ({ value: `${d.name} (${d.value.toLocaleString()})`, color: d.fill, type: 'circle' }))}
                wrapperStyle={{ fontSize: '0.72rem' }}
              />
              <Tooltip {...TT} formatter={v => [v.toLocaleString(), 'reviews']} />
            </PieChart>
          </ResponsiveContainer>
          )}
        </div>

        {/* RMSE big number */}
        <div className="card" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '0.75rem' }}>
          <div className="card-title" style={{ marginBottom: 0 }}>Erreur quadratique (RMSE)</div>
          {!predStats
            ? <div className="spinner">Chargement…</div>
            : (
          <>
            <div style={{ fontSize: '3.5rem', fontWeight: 700, color: '#f1f5f9', lineHeight: 1, letterSpacing: '-0.03em' }}>
              {predStats.rmse.toFixed(3)}
            </div>
            <div style={{ fontSize: '0.75rem', color: '#64748b' }}>sur une échelle de 1 à 5</div>
          </>
          )}
        </div>

      </div>

      {/* ── Temps d'inférence (sans le 1er run) ──────────────────────────── */}
      <div className="card full">
        <div className="filter-row">
          <span className="card-title">Temps d'inférence par run (fetch → langdetect → BERT → insert)</span>
          {lastRun && (
            <div style={{ display: 'flex', gap: '1.25rem', fontSize: '0.75rem', color: '#64748b' }}>
              <span>Dernier total : <strong style={{ color: '#f1f5f9' }}>{lastRun.t_total_ms} ms</strong></span>
              <span>BERT moy. : <strong style={{ color: '#a855f7' }}>{avgBert} ms</strong></span>
              <span>Batch : <strong style={{ color: '#f1f5f9' }}>{lastRun.batch_size} reviews</strong></span>
            </div>
          )}
        </div>
        {!metrics
          ? <div className="spinner">Chargement…</div>
          : metricsDisplay.length === 0
            ? <div className="empty">Aucune donnée — le DAG reviews_pipeline doit avoir tourné au moins deux fois</div>
            : (
          <ResponsiveContainer width="100%" height={220}>
            <BarChart data={metricsDisplay} margin={{ top: 4, right: 16, bottom: 0, left: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#1f2d40" vertical={false} />
              <XAxis dataKey="run_at" stroke="#334155" tick={{ fontSize: 9, fill: '#475569' }} interval="preserveStartEnd" />
              <YAxis stroke="#334155" tick={{ fontSize: 11, fill: '#64748b' }} unit=" ms" />
              <Tooltip content={<PipelineTooltip />} />
              <Legend wrapperStyle={{ fontSize: '0.72rem' }} />
              <Bar dataKey="t_fetch_ms"  name="Fetch DB"   stackId="a" fill="#0ea5e9" />
              <Bar dataKey="t_lang_ms"   name="Langdetect" stackId="a" fill="#22c55e" />
              <Bar dataKey="t_bert_ms"   name="BERT"       stackId="a" fill="#a855f7" />
              <Bar dataKey="t_insert_ms" name="Insert DB"  stackId="a" fill="#f59e0b" radius={[3, 3, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        )}
      </div>

      {/* ── K-Means 3D ───────────────────────────────────────────────────── */}
      <div className="card">
        <div className="card-title">
          Clusters K-Means 3D — {clusters ? clusters.length : '…'} commentaires
          {clusters && clusters.length > 0 ? ' · Glissez pour pivoter · Molette pour zoomer' : ''}
        </div>

        {!clusters
          ? <div className="spinner">Chargement…</div>
          : (
          <>
            <Suspense fallback={<div className="spinner">Init WebGL…</div>}>
              <KMeans3D points={clusters} keywords={clusterKeywords} descriptions={clusterDescriptions} />
            </Suspense>

            {clusters.length > 0 && (
              <div className="legend">
                {Object.entries(clusterCounts).sort((a, b) => Number(a[0]) - Number(b[0])).map(([c, cnt]) => (
                  <div key={c} className="legend-item">
                    <div className="legend-dot" style={{ background: CLUSTER_COLORS[Number(c) % 5] }} />
                    Cluster {c} — {cnt} reviews
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  )
}
