import { useState, useEffect } from 'react'
import {
  ComposedChart, Line, Bar, BarChart, PieChart, Pie, Cell,
  XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer,
} from 'recharts'

const STAR_COLORS = [
  'hsl(5, 75%, 55%)',    // 1★ rouge
  'hsl(25, 75%, 55%)',   // 2★ orange
  'hsl(48, 70%, 55%)',   // 3★ jaune
  'hsl(210, 70%, 55%)',  // 4★ bleu
  'hsl(246, 70%, 55%)',  // 5★ violet
]
const LANG_COLORS = ['hsl(210, 70%, 55%)', 'hsl(246, 70%, 55%)', 'hsl(5, 75%, 55%)']
const TT = {
  contentStyle: { background: '#111827', border: '1px solid #1f2d40', borderRadius: '8px', fontSize: '0.8rem' },
  itemStyle: { color: '#cbd5e1' },
}

const REFRESH_MS = 30_000

function useFetch(url) {
  const [data, setData] = useState(null)
  useEffect(() => {
    if (!url) return
    const run = () => fetch(url).then(r => r.json()).then(setData).catch(() => setData([]))
    run()
    const id = setInterval(run, REFRESH_MS)
    return () => clearInterval(id)
  }, [url])
  return data
}

export default function AnalystDashboard() {
  const [asin, setAsin] = useState('')

  const topProducts   = useFetch('/analytics/top-products?limit=50')
  const worstProducts = useFetch('/analytics/worst-products?limit=10')
  const haters        = useFetch('/analytics/haters')
  const curve         = useFetch(asin ? `/analytics/sentiment-curve?asin=${encodeURIComponent(asin)}` : '/analytics/sentiment-curve')
  const distribution  = useFetch(asin ? `/analytics/distribution?asin=${encodeURIComponent(asin)}` : '/analytics/distribution')
  const langDist      = useFetch('/analytics/language-distribution?limit=3')

  const asinList = topProducts ? topProducts.slice(0, 30).map(p => p.asin) : []
  const top10    = topProducts ? topProducts.slice(0, 10) : []
  const worst10  = worstProducts ?? []

  return (
    <div className="gap">

      {/* ── Analyse de sentiment + volume de commentaires ─────────────────── */}
      <div className="card full">
        <div className="filter-row">
          <span className="card-title">Analyse de sentiment dans le temps</span>
          <select value={asin} onChange={e => setAsin(e.target.value)}>
            <option value="">Tous les produits</option>
            {asinList.map(a => <option key={a} value={a}>{a}</option>)}
          </select>
        </div>
        {!curve
          ? <div className="spinner">Chargement…</div>
          : curve.length === 0
            ? <div className="empty">Aucune donnée — lancez d'abord le DAG reviews_pipeline</div>
            : (
          <ResponsiveContainer width="100%" height={250}>
            <ComposedChart data={curve} margin={{ top: 4, right: 48, bottom: 0, left: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#1f2d40" />
              <XAxis dataKey="date" stroke="#334155" tick={{ fontSize: 11, fill: '#64748b' }} />
              <YAxis yAxisId="left" stroke="#334155" tick={{ fontSize: 11, fill: '#64748b' }}
                     tickFormatter={v => v.toLocaleString()} />
              <YAxis yAxisId="right" orientation="right" domain={[1, 5]}
                     stroke="#334155" tick={{ fontSize: 11, fill: '#64748b' }} />
              <Tooltip {...TT} />
              <Legend wrapperStyle={{ fontSize: '0.75rem' }} />
              <Bar yAxisId="left" dataKey="count" name="Nb commentaires"
                   fill="#1e3a5f" opacity={0.75} radius={[3, 3, 0, 0]} />
              <Line yAxisId="right" type="monotone" dataKey="avg_predict"
                    name="Sentiment moyen" stroke="#60a5fa" strokeWidth={2.5} dot={false} />
            </ComposedChart>
          </ResponsiveContainer>
        )}
      </div>

      {/* ── Row : top products + worst products + distribution + langue ───── */}
      <div className="grid-4">
        <div className="card">
          <div className="card-title">Produits les mieux notés (top 10)</div>
          {!top10.length
            ? <div className="empty">Aucune donnée</div>
            : (
          <ResponsiveContainer width="100%" height={220}>
            <BarChart data={top10} layout="vertical" margin={{ left: 10, right: 10 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#1f2d40" horizontal={false} />
              <XAxis type="number" domain={[0, 5]} stroke="#334155" tick={{ fontSize: 10, fill: '#64748b' }} />
              <YAxis type="category" dataKey="asin" stroke="#334155" tick={{ fontSize: 9, fill: '#64748b' }} width={80} />
              <Tooltip {...TT} />
              <Bar dataKey="avg_rating" name="Note moy." radius={[0, 4, 4, 0]}>
                {top10.map((_, i) => <Cell key={i} fill={`hsl(${210 + i * 6}, 70%, 55%)`} />)}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
          )}
        </div>

        <div className="card">
          <div className="card-title">Produits les moins bien notés (top 10)</div>
          {!worst10.length
            ? <div className="empty">Aucune donnée</div>
            : (
          <ResponsiveContainer width="100%" height={220}>
            <BarChart data={worst10} layout="vertical" margin={{ left: 10, right: 10 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#1f2d40" horizontal={false} />
              <XAxis type="number" domain={[0, 5]} stroke="#334155" tick={{ fontSize: 10, fill: '#64748b' }} />
              <YAxis type="category" dataKey="asin" stroke="#334155" tick={{ fontSize: 9, fill: '#64748b' }} width={80} />
              <Tooltip {...TT} />
              <Bar dataKey="avg_rating" name="Note moy." radius={[0, 4, 4, 0]}>
                {worst10.map((_, i) => <Cell key={i} fill={`hsl(${5 + i * 4}, 75%, 55%)`} />)}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
          )}
        </div>

        <div className="card">
          <div className="card-title">Distribution des notes{asin ? ` — ${asin}` : ''}</div>
          {!distribution
            ? <div className="spinner">Chargement…</div>
            : distribution.length === 0
              ? <div className="empty">Aucune donnée</div>
              : (
          <ResponsiveContainer width="100%" height={220}>
            <PieChart>
              <Pie
                data={distribution} dataKey="count" nameKey="star"
                cx="50%" cy="50%" innerRadius={55} outerRadius={85}
              >
                {distribution.map((_, i) => <Cell key={i} fill={STAR_COLORS[i % 5]} />)}
              </Pie>
              <Legend
                payload={distribution.map((d, i) => ({ value: `${d.star}★`, color: STAR_COLORS[i % 5], type: 'circle' }))}
                wrapperStyle={{ fontSize: '0.72rem' }}
              />
              <Tooltip {...TT} formatter={(v, n) => [v, `${n} étoile(s)`]} />
            </PieChart>
          </ResponsiveContainer>
          )}
        </div>

        <div className="card">
          <div className="card-title">Proportion des langues (top 3)</div>
          {!langDist
            ? <div className="spinner">Chargement…</div>
            : langDist.length === 0
              ? <div className="empty">Aucune donnée</div>
              : (
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '0.75rem' }}>
            <ResponsiveContainer width="100%" height={140}>
              <PieChart>
                <Pie
                  data={langDist} dataKey="count" nameKey="langue"
                  cx="50%" cy="50%" innerRadius={38} outerRadius={60}
                >
                  {langDist.map((_, i) => <Cell key={i} fill={LANG_COLORS[i % 3]} />)}
                </Pie>
                <Tooltip {...TT} formatter={(v, n) => [v.toLocaleString(), n]} />
              </PieChart>
            </ResponsiveContainer>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.45rem', width: '100%' }}>
              {langDist.map((d, i) => (
                <div key={i} style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontSize: '0.78rem' }}>
                  <div style={{ width: 8, height: 8, borderRadius: 2, background: LANG_COLORS[i % 3], flexShrink: 0 }} />
                  <span style={{ color: '#94a3b8', minWidth: 24 }}>{d.langue}</span>
                  <span style={{ color: '#f1f5f9', fontWeight: 600 }}>{d.pct}%</span>
                  <span style={{ color: '#475569', fontSize: '0.68rem' }}>({d.count.toLocaleString()})</span>
                </div>
              ))}
            </div>
          </div>
          )}
        </div>
      </div>

      {/* ── Hater profiles ───────────────────────────────────────────────── */}
      <div className="card">
        <div className="card-title">Profils de haters potentiels (≥ 2 reviews, note moy. ≤ 2.5)</div>
        {!haters
          ? <div className="spinner">Chargement…</div>
          : haters.length === 0
            ? <div className="empty">Aucun profil détecté pour l'instant</div>
            : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Reviewer ID</th>
                  <th>Nb reviews</th>
                  <th>Note moy.</th>
                  <th>Profil</th>
                </tr>
              </thead>
              <tbody>
                {haters.map((h, i) => (
                  <tr key={i}>
                    <td className="mono">{h.reviewerID}</td>
                    <td>{h.review_count}</td>
                    <td>
                      <span className="badge red">
                        {'★'.repeat(Math.max(1, Math.round(h.avg_overall)))} {h.avg_overall}
                      </span>
                    </td>
                    <td>
                      {h.avg_overall <= 1.5
                        ? <span className="badge red">Hater confirmé</span>
                        : h.avg_overall <= 2.0
                          ? <span className="badge amber">Critique sévère</span>
                          : <span className="badge green">Cohérent</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  )
}
