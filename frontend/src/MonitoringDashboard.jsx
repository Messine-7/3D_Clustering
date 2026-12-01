import { useState, useEffect } from 'react'
import {
  LineChart, Line, BarChart, Bar, PieChart, Pie, Cell,
  XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer,
} from 'recharts'
import { C, SERIES, GRID, AXIS, LEGEND, TT, TOOLTIP_BOX } from './theme'

// Étapes du pipeline BERT : l'acier sur l'étape qui compte (l'inférence)
const STEPS = [
  { key: 't_fetch_ms',  name: 'Fetch DB',   color: SERIES[1] },
  { key: 't_lang_ms',   name: 'Langdetect', color: SERIES[2] },
  { key: 't_bert_ms',   name: 'BERT',       color: C.acier },
  { key: 't_insert_ms', name: 'Insert DB',  color: SERIES[3] },
]

function Row({ color, label, value }) {
  return (
    <p style={{ display: 'flex', alignItems: 'center', gap: 8, margin: '2px 0' }}>
      <span className="legend-dot" style={{ background: color }} />
      <span style={{ color: C.texte2 }}>{label}</span>
      <strong style={{ marginLeft: 'auto', paddingLeft: 16, fontWeight: 600 }}>{value}</strong>
    </p>
  )
}

function PipelineTooltip({ active, payload, label }) {
  if (!active || !payload?.length) return null
  const r = payload[0].payload
  return (
    <div style={TOOLTIP_BOX}>
      <p style={{ color: C.texte2, marginBottom: 6 }}>{label} · {r.batch_size} avis</p>
      {[...STEPS].reverse().map(s => <Row key={s.key} color={s.color} label={s.name} value={`${r[s.key]} ms`} />)}
      <p style={{ marginTop: 6, paddingTop: 6, borderTop: `1px solid ${C.creux}`, fontWeight: 700 }}>
        Total : {r.t_total_ms} ms
      </p>
    </div>
  )
}

function KmeansTooltip({ active, payload, label }) {
  if (!active || !payload?.length) return null
  const r = payload[0].payload
  return (
    <div style={TOOLTIP_BOX}>
      <p style={{ color: C.texte2, marginBottom: 6 }}>
        {label} · {r.n_reviews} avis, {r.n_clusters} clusters
        {r.method === 'umap_hdbscan' && `, ${r.n_noise} en bruit (${Math.round(r.n_noise / r.n_reviews * 100)} %)`}
      </p>
      <Row color={C.acier} label={`LLM${r.llm_model ? ` ${r.llm_model}` : ''}`}
           value={r.t_llm_ms > 0 ? `${r.t_llm_s} s (${(r.t_llm_s / r.n_clusters).toFixed(0)} s / cluster)` : 'non appelé'} />
      <Row color={SERIES[1]} label={r.method === 'umap_hdbscan' ? 'UMAP + HDBSCAN' : 'K-Means'} value={`${r.t_kmeans_s} s`} />
      {r.t_embed_ms > 0 && <Row color={SERIES[2]} label="Embeddings" value={`${r.t_embed_s} s`} />}
      <p style={{ marginTop: 6, paddingTop: 6, borderTop: `1px solid ${C.creux}`, fontWeight: 700 }}>
        Total : {(r.t_total_ms / 1000).toFixed(1)} s
      </p>
    </div>
  )
}

function Stat({ label, value, unit }) {
  return (
    <div className="stat">
      <span className="stat-label">{label}</span>
      <span className="stat-value">{value}{unit && <small> {unit}</small>}</span>
    </div>
  )
}

export default function MonitoringDashboard() {
  const [comparison,          setComparison]          = useState(null)
  const [metrics,             setMetrics]             = useState(null)
  const [kmeansMetrics,       setKmeansMetrics]       = useState(null)
  const [sentimentCurve,      setSentimentCurve]      = useState(null)
  const [predStats,           setPredStats]           = useState(null)

  useEffect(() => {
    const REFRESH_MS = 30_000
    const fetchers = [
      ['/datascience/overall-comparison',      setComparison],
      ['/analytics/pipeline-metrics?limit=60', setMetrics],
      ['/analytics/kmeans-metrics?limit=30',   setKmeansMetrics],
      ['/analytics/sentiment-curve',           setSentimentCurve],
      ['/datascience/prediction-stats',        setPredStats],
    ]
    const run = () => fetchers.forEach(([url, set]) =>
      fetch(url).then(r => r.json()).then(set).catch(() => set(null))
    )
    run()
    const id = setInterval(run, REFRESH_MS)
    return () => clearInterval(id)
  }, [])

  // Le 1er run d'inférence est ignoré (démarrage à froid du modèle)
  const metricsDisplay = metrics ? metrics.slice(1) : []
  const lastRun = metricsDisplay.at(-1)
  const avgBert = metricsDisplay.length
    ? Math.round(metricsDisplay.reduce((s, r) => s + r.t_bert_ms, 0) / metricsDisplay.length)
    : null
  const avgBertPerReview = metricsDisplay.length
    ? (metricsDisplay.reduce((s, r) => s + r.t_bert_ms, 0) /
       metricsDisplay.reduce((s, r) => s + r.batch_size, 0)).toFixed(0)
    : null

  // Runs de clustering : temps convertis en secondes (le LLM se compte en minutes)
  const kmeansDisplay = (kmeansMetrics || []).map(r => ({
    ...r,
    t_kmeans_s: +(r.t_kmeans_ms / 1000).toFixed(1),
    t_llm_s:    +(r.t_llm_ms / 1000).toFixed(1),
    t_embed_s:  +((r.t_embed_ms || 0) / 1000).toFixed(1),
  }))
  const llmRuns = kmeansDisplay.filter(r => r.t_llm_ms > 0)
  const avgLlmS = llmRuns.length
    ? llmRuns.reduce((s, r) => s + r.t_llm_s, 0) / llmRuns.length
    : null
  const avgLlmPerClusterS = llmRuns.length
    ? llmRuns.reduce((s, r) => s + r.t_llm_s, 0) / llmRuns.reduce((s, r) => s + r.n_clusters, 0)
    : null
  const llmModel = llmRuns.at(-1)?.llm_model

  const donutData = predStats
    ? [
        { name: 'Justes',  value: predStats.correct, fill: C.acier },
        { name: 'Fausses', value: predStats.wrong,   fill: SERIES[2] },
      ]
    : []
  const donutTotal = donutData.reduce((s, d) => s + d.value, 0)

  return (
    <div className="gap">

      {/* ── Courbe réel vs prédit ─────────────────────────────────────────── */}
      <div className="card">
        <div className="card-title">Note réelle et note prédite par BERT</div>
        <div className="card-sub">Moyenne par période, sur une échelle de 1 à 5</div>
        {!sentimentCurve
          ? <div className="spinner">Chargement…</div>
          : sentimentCurve.length === 0
            ? <div className="empty">Aucune donnée : lancez d'abord le DAG reviews_pipeline</div>
            : (
          <ResponsiveContainer width="100%" height={240}>
            <LineChart data={sentimentCurve} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
              <CartesianGrid {...GRID} />
              <XAxis dataKey="date" {...AXIS} />
              <YAxis domain={[1, 5]} {...AXIS} width={44} />
              <Tooltip {...TT} />
              <Legend {...LEGEND} />
              <Line type="monotone" dataKey="avg_actual"  name="Note réelle"
                    stroke={SERIES[1]} strokeWidth={2} dot={false} activeDot={{ r: 5, stroke: C.scene, strokeWidth: 2 }} />
              <Line type="monotone" dataKey="avg_predict" name="Note prédite (BERT)"
                    stroke={C.acier} strokeWidth={2} strokeDasharray="6 4" dot={false} activeDot={{ r: 5, stroke: C.scene, strokeWidth: 2 }} />
            </LineChart>
          </ResponsiveContainer>
        )}
      </div>

      <div className="grid-3">
        <div className="card">
          <div className="card-title">Réel et prédit par étoile</div>
          <div className="card-sub">Nombre d'avis par note</div>
          {!comparison
            ? <div className="spinner">Chargement…</div>
            : comparison.length === 0
              ? <div className="empty">Aucune donnée</div>
              : (
          <ResponsiveContainer width="100%" height={240}>
            <BarChart data={comparison} margin={{ top: 8, right: 8, bottom: 0, left: 0 }} barGap={2}>
              <CartesianGrid {...GRID} />
              <XAxis dataKey="star" tickFormatter={v => `${v}★`} {...AXIS} />
              <YAxis {...AXIS} width={44} />
              <Tooltip {...TT} labelFormatter={v => `${v} étoile${v > 1 ? 's' : ''}`} />
              <Legend {...LEGEND} />
              <Bar dataKey="actual"    name="Réel"        fill={SERIES[1]} radius={[4, 4, 0, 0]} />
              <Bar dataKey="predicted" name="Prédit BERT" fill={C.acier}   radius={[4, 4, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
          )}
        </div>

        <div className="card">
          <div className="card-title">Prédictions justes</div>
          <div className="card-sub">Note prédite à 1 étoile près de la note donnée</div>
          {!predStats
            ? <div className="spinner">Chargement…</div>
            : donutTotal === 0
              ? <div className="empty">Aucune donnée</div>
              : (
          <div style={{ position: 'relative' }}>
            <ResponsiveContainer width="100%" height={240}>
              <PieChart>
                <Pie data={donutData} dataKey="value" cx="50%" cy="45%"
                     innerRadius="58%" outerRadius="82%" stroke={C.scene} strokeWidth={2} startAngle={90} endAngle={-270}>
                  {donutData.map((e, i) => <Cell key={i} fill={e.fill} />)}
                </Pie>
                <Legend {...LEGEND} payload={donutData.map(d => ({
                  value: `${d.name} (${d.value.toLocaleString('fr-FR')})`, color: d.fill, type: 'circle',
                }))} />
                <Tooltip {...TT} formatter={v => [v.toLocaleString('fr-FR'), 'avis']} />
              </PieChart>
            </ResponsiveContainer>
            <div style={{
              position: 'absolute', top: '45%', left: '50%', transform: 'translate(-50%, -60%)',
              textAlign: 'center', pointerEvents: 'none',
            }}>
              <div style={{ fontSize: 30, fontWeight: 800, letterSpacing: -1 }}>
                {Math.round(predStats.correct / donutTotal * 100)} %
              </div>
              <div style={{ fontSize: 12, color: C.texte2 }}>justes</div>
            </div>
          </div>
          )}
        </div>

        <div className="card" style={{ display: 'flex', flexDirection: 'column' }}>
          <div className="card-title">Erreur quadratique</div>
          <div className="card-sub">RMSE entre note donnée et note prédite</div>
          {!predStats
            ? <div className="spinner">Chargement…</div>
            : (
          <div style={{ flex: 1, display: 'flex', flexDirection: 'column', justifyContent: 'center', gap: 12 }}>
            <div className="hero-number">{predStats.rmse.toFixed(3)}</div>
            <div style={{ fontSize: 14, color: C.texte2 }}>
              En moyenne, la prédiction s'écarte de {predStats.rmse.toFixed(1)} étoile de la note donnée.
            </div>
          </div>
          )}
        </div>
      </div>

      {/* ── Temps d'inférence (sans le 1er run) ──────────────────────────── */}
      <div className="card">
        <div className="filter-row">
          <div>
            <div className="card-title">Temps d'inférence par run</div>
            <div className="card-sub">Prédiction BERT des avis et synthèse des clusters par le LLM</div>
          </div>
          <div className="stats">
            {lastRun && <>
              <Stat label="BERT moyen / run" value={avgBert} unit="ms" />
              <Stat label="BERT moyen / avis" value={avgBertPerReview} unit="ms" />
              <Stat label="Batch" value={lastRun.batch_size} unit="avis" />
            </>}
            {avgLlmS !== null && <>
              <Stat label={`LLM${llmModel ? ` ${llmModel}` : ''} / run`} value={avgLlmS.toFixed(0)} unit="s" />
              <Stat label="LLM / cluster" value={avgLlmPerClusterS.toFixed(0)} unit="s" />
            </>}
          </div>
        </div>

        <div className="grid-2">
          <div>
            <div style={{ fontSize: 14, fontWeight: 600, marginBottom: 12 }}>
              reviews_pipeline <span style={{ color: C.texte2, fontWeight: 400 }}>· fetch, langdetect, BERT, insert (ms)</span>
            </div>
            {!metrics
              ? <div className="spinner">Chargement…</div>
              : metricsDisplay.length === 0
                ? <div className="empty">Aucune donnée : le DAG reviews_pipeline doit avoir tourné au moins deux fois</div>
                : (
              <ResponsiveContainer width="100%" height={240}>
                <BarChart data={metricsDisplay} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
                  <CartesianGrid {...GRID} />
                  <XAxis dataKey="run_at" {...AXIS} tickFormatter={v => v.slice(11)} interval="preserveStartEnd" minTickGap={24} />
                  <YAxis {...AXIS} width={56} unit=" ms" />
                  <Tooltip content={<PipelineTooltip />} cursor={TT.cursor} />
                  <Legend {...LEGEND} />
                  {STEPS.map((s, i) => (
                    <Bar key={s.key} dataKey={s.key} name={s.name} stackId="a" fill={s.color}
                         stroke={C.scene} strokeWidth={1}
                         radius={i === STEPS.length - 1 ? [4, 4, 0, 0] : 0} />
                  ))}
                </BarChart>
              </ResponsiveContainer>
            )}
          </div>

          <div>
            <div style={{ fontSize: 14, fontWeight: 600, marginBottom: 12 }}>
              kmeans_pipeline <span style={{ color: C.texte2, fontWeight: 400 }}>· embeddings, UMAP + HDBSCAN, puis synthèse LLM des clusters (s)</span>
            </div>
            {!kmeansMetrics
              ? <div className="spinner">Chargement…</div>
              : kmeansDisplay.length === 0
                ? <div className="empty">Aucune donnée : le DAG kmeans_pipeline doit avoir tourné au moins une fois</div>
                : (
              <ResponsiveContainer width="100%" height={240}>
                <BarChart data={kmeansDisplay} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
                  <CartesianGrid {...GRID} />
                  <XAxis dataKey="run_at" {...AXIS} tickFormatter={v => v.slice(11)} interval="preserveStartEnd" minTickGap={24} />
                  <YAxis {...AXIS} width={48} unit=" s" />
                  <Tooltip content={<KmeansTooltip />} cursor={TT.cursor} />
                  <Legend {...LEGEND} />
                  <Bar dataKey="t_embed_s"  name="Embeddings" stackId="k" fill={SERIES[2]} stroke={C.scene} strokeWidth={1} />
                  <Bar dataKey="t_kmeans_s" name="Clustering" stackId="k" fill={SERIES[1]} stroke={C.scene} strokeWidth={1} />
                  <Bar dataKey="t_llm_s"    name="LLM"     stackId="k" fill={C.acier} stroke={C.scene} strokeWidth={1} radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
