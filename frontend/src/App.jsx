import { useState } from 'react'
import AnalystDashboard from './AnalystDashboard'
import MonitoringDashboard from './MonitoringDashboard'

const TABS = [
  { id: 'analyst', label: 'Data Analyst' },
  { id: 'monitoring', label: 'Monitoring' },
]

export default function App() {
  const [tab, setTab] = useState('analyst')
  return (
    <div className="app">
      <header>
        <div className="brand">
          <h1>Amazon Reviews Analytics</h1>
          <p>Avis clients · téléphones et accessoires · BERT, K-Means et LLM</p>
        </div>
        <nav className="tabs" role="tablist">
          {TABS.map(t => (
            <button
              key={t.id}
              role="tab"
              aria-selected={tab === t.id}
              className={`tab-btn ${tab === t.id ? 'active' : ''}`}
              onClick={() => setTab(t.id)}
            >
              {t.label}
            </button>
          ))}
        </nav>
      </header>
      <main>
        {tab === 'analyst' ? <AnalystDashboard /> : <MonitoringDashboard />}
      </main>
    </div>
  )
}
