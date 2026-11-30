import { useState } from 'react'
import AnalystDashboard from './AnalystDashboard'
import ScienceDashboard from './ScienceDashboard'

export default function App() {
  const [tab, setTab] = useState('analyst')
  return (
    <div className="app">
      <header>
        <h1>Amazon Reviews Analytics</h1>
        <div className="tabs">
          <button
            className={`tab-btn ${tab === 'analyst' ? 'active-analyst' : ''}`}
            onClick={() => setTab('analyst')}
          >
            Data Analyst
          </button>
          <button
            className={`tab-btn ${tab === 'science' ? 'active-science' : ''}`}
            onClick={() => setTab('science')}
          >
            Data Science
          </button>
        </div>
      </header>
      <main>
        {tab === 'analyst' ? <AnalystDashboard /> : <ScienceDashboard />}
      </main>
    </div>
  )
}
