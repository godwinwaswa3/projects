import { useCallback, useEffect, useState } from 'react'
import {
  getAdminGameExplorerOverview,
  getAdminGameExplorerHistory,
  getAdminGameExplorerSession
} from '../api/api'
import './AdminGameExplorer.css'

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

          <p className="agx-note">{overview.accountingNote}</p>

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
      ) : null}
    </section>
  )
}
