import { useCallback, useEffect, useState } from 'react'
import {
  Chart as ChartJS,
  CategoryScale,
  LinearScale,
  BarElement,
  ArcElement,
  PointElement,
  LineElement,
  Tooltip,
  Legend
} from 'chart.js'
import { Bar, Doughnut, Line } from 'react-chartjs-2'
import DrnReserveAdmin from './DrnReserveAdmin'
import {
  getAdminGameExplorerOverview,
  getAdminGameExplorerHistory,
  getAdminGameExplorerSession,
  getAdminTreasury,
  configureAdminTreasuryWallet,
  createAdminTreasuryAdjustment
} from '../api/api'
import './AdminGameExplorer.css'

ChartJS.register(
  CategoryScale,
  LinearScale,
  BarElement,
  ArcElement,
  PointElement,
  LineElement,
  Tooltip,
  Legend
)

const chartText = '#c8c5bc'
const chartGrid = 'rgba(255,255,255,0.08)'

const chartOptions = {
  responsive: true,
  maintainAspectRatio: false,
  interaction: { intersect: false, mode: 'index' },
  plugins: {
    legend: {
      labels: { color: chartText, usePointStyle: true, padding: 18 }
    },
    tooltip: {
      backgroundColor: '#111318',
      borderColor: 'rgba(224,180,93,.35)',
      borderWidth: 1,
      titleColor: '#f3f0e9',
      bodyColor: '#e8c77f',
      padding: 12
    }
  },
  scales: {
    x: {
      ticks: { color: chartText },
      grid: { color: chartGrid }
    },
    y: {
      beginAtZero: true,
      ticks: { color: chartText },
      grid: { color: chartGrid }
    }
  }
}

const doughnutOptions = {
  responsive: true,
  maintainAspectRatio: false,
  plugins: {
    legend: {
      position: 'bottom',
      labels: { color: chartText, usePointStyle: true, padding: 18 }
    },
    tooltip: {
      backgroundColor: '#111318',
      titleColor: '#f3f0e9',
      bodyColor: '#e8c77f',
      padding: 12
    }
  },
  cutout: '68%'
}

function ChartPanel({ title, subtitle, children, className = '' }) {
  return (
    <article className={`agx-chart-panel ${className}`}>
      <div className="agx-chart-heading">
        <h3>{title}</h3>
        {subtitle && <span>{subtitle}</span>}
      </div>
      <div className="agx-chart-canvas">{children}</div>
    </article>
  )
}



const number = value => Number(value || 0)
const format = value => number(value).toLocaleString(undefined, { maximumFractionDigits: 2 })

function date(value) {
  if (!value) return 'Not recorded'
  const parsed = new Date(value)
  return Number.isNaN(parsed.getTime()) ? 'Not recorded' : parsed.toLocaleString()
}

function duration(value) {
  const seconds = Math.max(0, number(value))
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)
  const remainder = seconds % 60
  if (hours) return `${hours}h ${minutes}m`
  if (minutes) return `${minutes}m ${remainder}s`
  return `${remainder}s`
}

function Metric({ label, value }) {
  return (
    <div className="agx-metric">
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  )
}

function SessionDetails({ session }) {
  const carryEstimate = Math.max(
    0,
    number(session.duration_seconds) - number(session.gas_issued)
  )

  const fields = [
    ['Player', session.email],
    ['Player ID', session.player_id],
    ['Final score', format(session.final_score)],
    ['Current score', format(session.current_score)],
    ['Game status', session.game_status],
    ['Game won', session.game_won ? 'Yes' : 'No'],
    ['Started', date(session.started_at)],
    ['Completed', date(session.completed_at)],
    ['Economy status', session.economy_status || 'None'],
    ['Duration', duration(session.duration_seconds)],
    ['Gas issued', format(session.gas_issued)],
    ['Gas consumed', format(session.gas_consumed)],
    ['Gas balance', format(session.gas_balance)],
    ['Estimated carry-in', format(carryEstimate)],
    ['Final economy balance', session.final_balance == null ? 'Not recorded' : format(session.final_balance)]
  ]

  return (
    <div className="agx-details">
      <div className="agx-detail-grid">
        {fields.map(([label, value]) => (
          <div key={label}>
            <span>{label}</span>
            <strong>{value}</strong>
          </div>
        ))}
      </div>
      <p className="agx-note">
        Carry-in is estimated from duration minus gas issued. It is not a new gas purchase.
      </p>
    </div>
  )
}


function TreasuryPanel() {
  const [data, setData] = useState(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [currency, setCurrency] = useState('KES')
  const [walletType, setWalletType] = useState('demo')
  const [amount, setAmount] = useState('')
  const [direction, setDirection] = useState('in')
  const [description, setDescription] = useState('')

  const refresh = useCallback(async () => {
    setError('')
    try {
      const result = await getAdminTreasury()
      setData(result)
    } catch (err) {
      setError(err.message || 'Could not load treasury data.')
    }
  }, [])

  useEffect(() => { refresh() }, [refresh])

  async function configureWallet(event) {
    event.preventDefault()
    setBusy(true)
    setError('')
    setMessage('')
    try {
      await configureAdminTreasuryWallet(currency, walletType)
      setMessage(`${currency} ${walletType} treasury wallet is ready.`)
      await refresh()
    } catch (err) {
      setError(err.message || 'Could not configure wallet.')
    } finally {
      setBusy(false)
    }
  }

  async function adjustWallet(event) {
    event.preventDefault()
    setBusy(true)
    setError('')
    setMessage('')
    try {
      await createAdminTreasuryAdjustment({
        currency, walletType, direction, amount, description
      })
      setMessage('Adjustment recorded in the treasury ledger.')
      setAmount('')
      setDescription('')
      await refresh()
    } catch (err) {
      setError(err.message || 'Adjustment failed.')
    } finally {
      setBusy(false)
    }
  }

  const wallets = data?.wallets || []
  const trend = data?.trend || []
  const transactions = data?.transactions || []
  const money = value => Number(value || 0).toLocaleString(undefined, {
    minimumFractionDigits: 2, maximumFractionDigits: 2
  })
  const maxTrend = Math.max(1, ...trend.map(row => Math.abs(Number(row.game_profit_loss || 0))))

  return (
    <section className="agx-treasury">
      <div className="agx-heading">
        <div>
          <h3>House treasury</h3>
          <p className="agx-treasury-subtitle">
            Live reserve balances, player stakes, payouts and realized game results
          </p>
        </div>
        <button type="button" className="agx-refresh" onClick={refresh} disabled={busy}>
          ↻ Refresh treasury
        </button>
      </div>

      {error && <div className="agx-error">{error}</div>}
      {message && <div className="agx-treasury-message">{message}</div>}

      <div className="agx-treasury-wallets">
        {wallets.length ? wallets.map(wallet => {
          const profit = Number(wallet.game_profit_loss || 0)
          return (
            <article className="agx-treasury-wallet" key={`${wallet.currency}-${wallet.wallet_type}`}>
              <div className="agx-treasury-wallet-top">
                <span>{wallet.currency} · {wallet.wallet_type.toUpperCase()}</span>
                <small>HOUSE WALLET</small>
              </div>
              <strong className="agx-treasury-balance">
                {wallet.currency} {money(wallet.balance)}
              </strong>
              <div className="agx-treasury-stats">
                <div><span>Stakes received</span><b>{money(wallet.total_stakes)}</b></div>
                <div><span>Player payouts</span><b>{money(wallet.total_payouts)}</b></div>
                <div><span>Reserve funding</span><b>{money(wallet.reserve_funding)}</b></div>
                <div><span>Reserve withdrawals</span><b>{money(wallet.reserve_withdrawals)}</b></div>
              </div>
              <div className="agx-treasury-net">
                <span>Realized game profit / loss</span>
                <b className={profit >= 0 ? 'agx-positive' : 'agx-negative'}>
                  {profit < 0 ? '−' : '+'}{wallet.currency} {money(Math.abs(profit))}
                </b>
              </div>
            </article>
          )
        }) : (
          <div className="agx-empty">No treasury wallets configured yet. Create one below.</div>
        )}
      </div>

      <div className="agx-treasury-note">
        Game profit/loss = stakes received minus player settlements paid. Reserve funding and
        withdrawals are shown separately and do not count as game profit. Demo and real wallets
        are never combined.
      </div>

      <div className="agx-treasury-columns">
        <form className="agx-treasury-form" onSubmit={configureWallet}>
          <h4>Configure house wallet</h4>
          <label>Currency
            <input value={currency} onChange={e => setCurrency(e.target.value.toUpperCase().slice(0, 3))}
              minLength="3" maxLength="3" pattern="[A-Za-z]{3}" required />
          </label>
          <label>Wallet type
            <select value={walletType} onChange={e => setWalletType(e.target.value)}>
              <option value="demo">Demo</option>
              <option value="real">Real</option>
            </select>
          </label>
          <button type="submit" disabled={busy}>Create / select wallet</button>
        </form>

        <form className="agx-treasury-form" onSubmit={adjustWallet}>
          <h4>Record reserve adjustment</h4>
          <label>Wallet
            <select value={`${currency}:${walletType}`} onChange={e => {
              const [nextCurrency, nextType] = e.target.value.split(':')
              setCurrency(nextCurrency)
              setWalletType(nextType)
            }}>
              {wallets.map(wallet => (
                <option key={`${wallet.currency}:${wallet.wallet_type}`}
                  value={`${wallet.currency}:${wallet.wallet_type}`}>
                  {wallet.currency} · {wallet.wallet_type}
                </option>
              ))}
              {!wallets.length && <option value="KES:demo">KES · demo</option>}
            </select>
          </label>
          <label>Adjustment type
            <select value={direction} onChange={e => setDirection(e.target.value)}>
              <option value="in">Add reserve funds</option>
              <option value="out">Withdraw reserve funds</option>
            </select>
          </label>
          <label>Amount
            <input type="number" min="0.01" step="0.01" value={amount}
              onChange={e => setAmount(e.target.value)} required />
          </label>
          <label>Reason / reference
            <input value={description} onChange={e => setDescription(e.target.value)}
              maxLength="255" placeholder="Explain this reserve movement" required />
          </label>
          <button type="submit" disabled={busy || !wallets.some(w =>
            w.currency === currency && w.wallet_type === walletType)}>
            {busy ? 'Saving...' : 'Record adjustment'}
          </button>
        </form>
      </div>

      <div className="agx-heading">
        <h3>Daily house performance</h3>
        <span>Last 30 days · grouped by wallet</span>
      </div>
      {trend.length ? (
        <div className="agx-treasury-trend">
          {trend.map((row, index) => {
            const value = Number(row.game_profit_loss || 0)
            return (
              <div className="agx-trend-row" key={`${row.day}-${row.currency}-${row.wallet_type}-${index}`}>
                <span>{new Date(row.day).toLocaleDateString()} · {row.currency} {row.wallet_type}</span>
                <div className="agx-trend-track">
                  <div className={value >= 0 ? 'agx-trend-bar agx-positive-bg' : 'agx-trend-bar agx-negative-bg'}
                    style={{ width: `${Math.max(2, Math.abs(value) / maxTrend * 100)}%` }} />
                </div>
                <b className={value >= 0 ? 'agx-positive' : 'agx-negative'}>
                  {value < 0 ? '−' : '+'}{money(Math.abs(value))}
                </b>
              </div>
            )
          })}
        </div>
      ) : <div className="agx-empty">No treasury activity recorded in this period.</div>}

      <div className="agx-heading">
        <h3>Treasury transaction ledger</h3>
        <span>{transactions.length} latest records</span>
      </div>
      {transactions.length ? (
        <div className="agx-table-wrap">
          <table className="agx-treasury-table">
            <thead><tr>
              <th>Date</th><th>Wallet</th><th>Entry</th><th>Amount</th>
              <th>Balance after</th><th>Description / reference</th>
            </tr></thead>
            <tbody>
              {transactions.map(row => (
                <tr key={row.id}>
                  <td>{new Date(row.created_at).toLocaleString()}</td>
                  <td>{row.currency} · {row.wallet_type}</td>
                  <td>{row.entry_type}</td>
                  <td>{money(row.amount)}</td>
                  <td>{money(row.balance_after)}</td>
                  <td title={row.reference_id}>{row.description || row.reference_id}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <div className="agx-empty">No treasury ledger entries yet.</div>}
    </section>
  )
}

export default function AdminGameExplorer() {
  const [authorized, setAuthorized] = useState(false)
  const [denied, setDenied] = useState(false)
  const [overview, setOverview] = useState(null)
  const [sessions, setSessions] = useState([])
  const [pagination, setPagination] = useState({ page: 1, limit: 10, total: 0, totalPages: 0 })
  const [page, setPage] = useState(1)
  const [searchInput, setSearchInput] = useState('')
  const [activeSearch, setActiveSearch] = useState('')
  const [expandedId, setExpandedId] = useState(null)
  const [detail, setDetail] = useState(null)
  const [detailError, setDetailError] = useState('')
  const [detailLoading, setDetailLoading] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [activeSection, setActiveSection] = useState('overview')

  const loadAdminData = useCallback(async (requestedPage = 1, search = '') => {
    setLoading(true)
    setError('')

    try {
      const [overviewData, historyData] = await Promise.all([
        getAdminGameExplorerOverview(),
        getAdminGameExplorerHistory(requestedPage, 10, search)
      ])

      setOverview(overviewData)
      setSessions(historyData.sessions || [])
      setPagination(historyData.pagination || {
        page: requestedPage, limit: 10, total: 0, totalPages: 0
      })
      setPage(requestedPage)
      setAuthorized(true)
      setDenied(false)
    } catch (err) {
      if ((err.message || '').toLowerCase().includes('administrator access')) {
        setDenied(true)
        setAuthorized(false)
      } else {
        setError(err.message || 'Could not load admin analytics.')
      }
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    loadAdminData(1, '')
  }, [loadAdminData])

  async function inspectSession(id) {
    if (expandedId === id) {
      setExpandedId(null)
      setDetail(null)
      return
    }

    setExpandedId(id)
    setDetail(null)
    setDetailError('')
    setDetailLoading(true)

    try {
      const response = await getAdminGameExplorerSession(id)
      setDetail(response.session)
    } catch (err) {
      setDetailError(err.message || 'Could not inspect this session.')
    } finally {
      setDetailLoading(false)
    }
  }

  function submitSearch(event) {
    event.preventDefault()
    const search = searchInput.trim()
    setActiveSearch(search)
    setExpandedId(null)
    setDetail(null)
    loadAdminData(1, search)
  }

  if (denied) return null

  const players = overview?.players || {}
  const games = overview?.games || {}
  const economy = overview?.economy || {}
  const purchases = overview?.gasPurchases || {}
  const rewards = overview?.rewards || {}

  return (
    <section className="admin-game-explorer">
      <div className="agx-header">
        <div>
          <span className="agx-eyebrow">ADMINISTRATION</span>
          <h2>Platform Game Explorer</h2>
          <p>Platform-wide gameplay, player activity and gas accounting.</p>
        </div>
        <button
          type="button"
          className="agx-refresh"
          onClick={() => loadAdminData(page, activeSearch)}
          disabled={loading}
        >
          {loading ? 'Loading...' : '↻ Refresh'}
        </button>
      </div>

      <nav className="agx-workspace-nav" aria-label="Admin workspaces">
        {[
          { id: 'overview', icon: '▦', label: 'Overview', hint: 'Platform metrics' },
          { id: 'reserve', icon: '◈', label: 'DRN Reserve', hint: 'Collateral controls' },
          { id: 'treasury', icon: '▤', label: 'Treasury', hint: 'House finances' },
          { id: 'history', icon: '◷', label: 'Game History', hint: 'Player sessions' }
        ].map(item => (
          <button
            type="button"
            key={item.id}
            className={`agx-workspace-tab ${activeSection === item.id ? 'active' : ''}`}
            onClick={() => setActiveSection(item.id)}
            aria-current={activeSection === item.id ? 'page' : undefined}
          >
            <span className="agx-tab-icon">{item.icon}</span>
            <span className="agx-tab-copy">
              <strong>{item.label}</strong>
              <small>{item.hint}</small>
            </span>
          </button>
        ))}
      </nav>

      {error && (
        <div className="agx-error">
          {error}
          <button type="button" onClick={() => loadAdminData(page, activeSearch)}>Retry</button>
        </div>
      )}

      {loading && !overview ? (
        <div className="agx-empty">Checking administrator access and loading analytics...</div>
      ) : overview ? (
        <>
          {activeSection === 'overview' && (
            <>
          <div className="agx-heading">
            <h3>Platform overview</h3>
            <span>Platform-wide records</span>
          </div>

          <div className="agx-metrics">
            <Metric label="Player records" value={format(players.registered_players)} />
            <Metric label="Total games" value={format(games.total_games)} />
            <Metric label="Completed games" value={format(games.completed_games)} />
            <Metric label="Unfinished games" value={format(games.unfinished_games)} />
            <Metric label="Games won" value={format(games.games_won)} />
            <Metric label="Average completed score" value={format(games.average_completed_score)} />
          </div>

          <div className="agx-heading">
            <h3>Platform gas economy</h3>
            <span>Aggregate economy and ledger records</span>
          </div>

          <div className="agx-metrics agx-metrics-gas">
            <Metric label="Paid gas" value={format(purchases.paidGas)} />
            <Metric label="Gas issued" value={format(economy.gas_issued)} />
            <Metric label="Gas consumed" value={format(economy.gas_consumed)} />
            <Metric label="Stored gas" value={format(economy.stored_gas_balance)} />
            <Metric label="Gas purchases" value={format(purchases.purchaseCount)} />
            <Metric label="Credits spent on gas" value={format(purchases.creditsSpent)} />
            <Metric label="Economy sessions" value={format(economy.economy_sessions)} />
            <Metric label="Active economy sessions" value={format(economy.active_economy_sessions)} />
            <Metric label="Score bonus credits" value={format(rewards.scoreBonusCredits)} />
          </div>


          <div className="agx-heading">
            <h3>Visual analytics</h3>
            <span>Live database aggregates · last 14 days where applicable</span>
          </div>

          <div className="agx-metrics agx-metrics-highlights">
            <Metric label="Total merges" value={format(overview.merges?.total_merges)} />
            <Metric label="Merged tile value" value={format(overview.merges?.merged_tile_value)} />
            <Metric label="Collatz steps" value={format(overview.merges?.collatz_steps)} />
            <Metric label="KES returned" value={`KES ${format(overview.payouts?.kes_returns)}`} />
            <Metric label="DRN game rewards" value={`${format(overview.payouts?.drn_paid)} DRN`} />
            <Metric label="DRN KES equivalent" value={`KES ${format(overview.payouts?.drn_value_kes)}`} />
          </div>

          <div className="agx-chart-grid">
            <ChartPanel
              title="Game outcomes"
              subtitle="Completed, unfinished and won sessions"
            >
              <Doughnut
                data={{
                  labels: ['Completed', 'Unfinished', 'Won'],
                  datasets: [{
                    data: [
                      number(games.completed_games),
                      number(games.unfinished_games),
                      number(games.games_won)
                    ],
                    backgroundColor: ['#56b88a', '#e0b45d', '#6e9ee8'],
                    borderColor: '#191a1e',
                    borderWidth: 3
                  }]
                }}
                options={doughnutOptions}
              />
            </ChartPanel>

            <ChartPanel
              title="Completed game score distribution"
              subtitle="Actual final scores grouped into ranges"
            >
              <Bar
                data={{
                  labels: (overview.scoreDistribution || []).map(item => item.range),
                  datasets: [{
                    label: 'Games',
                    data: (overview.scoreDistribution || []).map(item => item.count),
                    backgroundColor: 'rgba(224,180,93,.78)',
                    borderRadius: 7
                  }]
                }}
                options={chartOptions}
              />
            </ChartPanel>

            <ChartPanel
              title="Daily gameplay activity"
              subtitle="Game sessions started over the last 14 days"
            >
              <Line
                data={{
                  labels: (overview.dailyTrend || []).map(item =>
                    String(item.day).slice(0, 10)
                  ),
                  datasets: [{
                    label: 'Games started',
                    data: (overview.dailyTrend || []).map(item => item.games),
                    borderColor: '#e0b45d',
                    backgroundColor: 'rgba(224,180,93,.13)',
                    fill: true,
                    tension: .35,
                    pointRadius: 3
                  }]
                }}
                options={chartOptions}
              />
            </ChartPanel>

            <ChartPanel
              title="Merge and Collatz activity"
              subtitle="Merge events and transition totals"
            >
              <Bar
                data={{
                  labels: ['Merges', 'Odd transitions', 'Even transitions'],
                  datasets: [{
                    label: 'Recorded events',
                    data: [
                      number(overview.merges?.total_merges),
                      number(overview.merges?.odd_transitions),
                      number(overview.merges?.even_transitions)
                    ],
                    backgroundColor: ['#e0b45d', '#6e9ee8', '#56b88a'],
                    borderRadius: 7
                  }]
                }}
                options={chartOptions}
              />
            </ChartPanel>

            <ChartPanel
              title="Gas economy"
              subtitle="Issued, consumed and currently stored"
            >
              <Bar
                data={{
                  labels: ['Gas units'],
                  datasets: [
                    {
                      label: 'Issued',
                      data: [number(economy.gas_issued)],
                      backgroundColor: '#e0b45d',
                      borderRadius: 6
                    },
                    {
                      label: 'Consumed',
                      data: [number(economy.gas_consumed)],
                      backgroundColor: '#6e9ee8',
                      borderRadius: 6
                    },
                    {
                      label: 'Stored',
                      data: [number(economy.stored_gas_balance)],
                      backgroundColor: '#56b88a',
                      borderRadius: 6
                    }
                  ]
                }}
                options={chartOptions}
              />
            </ChartPanel>

            <ChartPanel
              title="Player payouts"
              subtitle="KES returns and DRN rewards valued in KES"
            >
              <Line
                data={{
                  labels: (overview.dailyTrend || []).map(item =>
                    String(item.day).slice(0, 10)
                  ),
                  datasets: [
                    {
                      label: 'KES wallet returns',
                      data: (overview.dailyTrend || []).map(item => item.kesReturns),
                      borderColor: '#56b88a',
                      backgroundColor: 'rgba(86,184,138,.12)',
                      tension: .35,
                      pointRadius: 3
                    },
                    {
                      label: 'DRN reward KES value',
                      data: (overview.dailyTrend || []).map(item => item.drnValueKes),
                      borderColor: '#6e9ee8',
                      backgroundColor: 'rgba(110,158,232,.12)',
                      tension: .35,
                      pointRadius: 3
                    }
                  ]
                }}
                options={chartOptions}
              />
            </ChartPanel>
          </div>


          <p className="agx-note">{overview.accountingNote}</p>
            </>
          )}


          {activeSection === 'reserve' && <DrnReserveAdmin />}

          {activeSection === 'treasury' && <TreasuryPanel />}

          {activeSection === 'history' && (
            <>
          <div className="agx-heading">
            <h3>Platform game history</h3>
            <span>{format(pagination.total)} matching sessions</span>
          </div>

          <form className="agx-search" onSubmit={submitSearch}>
            <input
              value={searchInput}
              onChange={event => setSearchInput(event.target.value)}
              placeholder="Search exact player email or UUID"
              aria-label="Search player email or UUID"
            />
            <button type="submit" disabled={loading}>Search</button>
            <button
              type="button"
              disabled={loading || !activeSearch}
              onClick={() => {
                setSearchInput('')
                setActiveSearch('')
                setExpandedId(null)
                setDetail(null)
                loadAdminData(1, '')
              }}
            >
              Clear
            </button>
          </form>

          {sessions.length === 0 ? (
            <div className="agx-empty">No matching game sessions found.</div>
          ) : (
            <div className="agx-session-list">
              {sessions.map(session => {
                const expanded = expandedId === session.game_session_id

                return (
                  <article className="agx-session" key={session.game_session_id}>
                    <button
                      type="button"
                      className="agx-session-button"
                      onClick={() => inspectSession(session.game_session_id)}
                      aria-expanded={expanded}
                    >
                      <div className="agx-session-player">
                        <strong>{session.email}</strong>
                        <span>{date(session.started_at)}</span>
                        <small>{session.player_id}</small>
                      </div>
                      <div className="agx-session-summary">
                        <span>Score: {format(session.final_score || session.current_score)}</span>
                        <span>Gas: {format(session.gas_consumed)}</span>
                        <span className={`agx-status agx-${session.game_status}`}>
                          {session.game_status}
                        </span>
                        <strong>{expanded ? '−' : '+'}</strong>
                      </div>
                    </button>

                    {expanded && (
                      <div className="agx-expanded">
                        {detailLoading ? (
                          <p>Loading session details...</p>
                        ) : detailError ? (
                          <p className="agx-error">{detailError}</p>
                        ) : detail ? (
                          <SessionDetails session={detail} />
                        ) : null}
                      </div>
                    )}
                  </article>
                )
              })}
            </div>
          )}

          <div className="agx-pagination">
            <button
              type="button"
              disabled={loading || page <= 1}
              onClick={() => loadAdminData(page - 1, activeSearch)}
            >
              ← Previous
            </button>
            <span>Page {page} of {Math.max(1, pagination.totalPages)}</span>
            <button
              type="button"
              disabled={loading || page >= pagination.totalPages}
              onClick={() => loadAdminData(page + 1, activeSearch)}
            >
              Next →
            </button>
          </div>
            </>
          )}
        </>
      ) : null}
    </section>
  )
}
