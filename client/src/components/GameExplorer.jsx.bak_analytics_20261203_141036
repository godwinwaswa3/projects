import { useCallback, useEffect, useState } from 'react'
import {
  getGameExplorerOverview,
  getGameExplorerHistory,
  getGameExplorerSession
} from '../api/api'
import './GameExplorer.css'

function number(value) {
  return Number(value || 0)
}

function formatNumber(value) {
  return number(value).toLocaleString()
}

function formatGas(value) {
  return number(value).toLocaleString(undefined, {
    maximumFractionDigits: 2
  })
}

function formatDate(value) {
  if (!value) return 'Not recorded'

  const date = new Date(value)

  if (Number.isNaN(date.getTime())) return 'Not recorded'

  return date.toLocaleString()
}

function formatDuration(value) {
  const seconds = Math.max(0, number(value))
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)
  const remaining = seconds % 60

  if (hours) return `${hours}h ${minutes}m`
  if (minutes) return `${minutes}m ${remaining}s`
  return `${remaining}s`
}

function StatCard({ label, value, detail }) {
  return (
    <div className="gx-stat-card">
      <span className="gx-stat-label">{label}</span>
      <strong className="gx-stat-value">{value}</strong>
      {detail && <span className="gx-stat-detail">{detail}</span>}
    </div>
  )
}

function GasValue({ label, value }) {
  return (
    <div className="gx-gas-value">
      <span>{label}</span>
      <strong>{formatGas(value)}</strong>
    </div>
  )
}

function SessionDetails({ session }) {
  const carriedIn = Math.max(
    0,
    number(session.duration_seconds) - number(session.gas_issued)
  )

  return (
    <div className="gx-session-details">
      <div className="gx-detail-grid">
        <div>
          <span>Game session ID</span>
          <strong className="gx-session-id">{session.game_session_id}</strong>
        </div>
        <div>
          <span>Game status</span>
          <strong>{session.game_status}</strong>
        </div>
        <div>
          <span>Final score</span>
          <strong>{formatNumber(session.final_score)}</strong>
        </div>
        <div>
          <span>Current score</span>
          <strong>{formatNumber(session.current_score)}</strong>
        </div>
        <div>
          <span>Score gas checkpoint</span>
          <strong>{formatNumber(session.gas_score_checkpoint)}</strong>
        </div>
        <div>
          <span>Game won</span>
          <strong>{session.game_won ? 'Yes' : 'No'}</strong>
        </div>
        <div>
          <span>Started</span>
          <strong>{formatDate(session.started_at)}</strong>
        </div>
        <div>
          <span>Completed</span>
          <strong>{formatDate(session.completed_at)}</strong>
        </div>
        <div>
          <span>Economy status</span>
          <strong>{session.economy_status || 'No economy session'}</strong>
        </div>
        <div>
          <span>Economy duration</span>
          <strong>{formatDuration(session.duration_seconds)}</strong>
        </div>
        <div>
          <span>Gas issued</span>
          <strong>{formatGas(session.gas_issued)}</strong>
        </div>
        <div>
          <span>Gas consumed</span>
          <strong>{formatGas(session.gas_consumed)}</strong>
        </div>
        <div>
          <span>Gas remaining</span>
          <strong>{formatGas(session.gas_balance)}</strong>
        </div>
        <div>
          <span>Estimated carry-in</span>
          <strong>{formatGas(carriedIn)}</strong>
        </div>
        <div>
          <span>Final economy balance</span>
          <strong>
            {session.final_balance == null
              ? 'Not recorded'
              : number(session.final_balance).toLocaleString(undefined, {
                  maximumFractionDigits: 4
                })}
          </strong>
        </div>
      </div>

      <p className="gx-accounting-note">
        Estimated carry-in is derived from session duration minus gas issued.
        It is not a separately recorded transaction.
      </p>
    </div>
  )
}

export default function GameExplorer() {
  const [overview, setOverview] = useState(null)
  const [sessions, setSessions] = useState([])
  const [pagination, setPagination] = useState({
    page: 1,
    limit: 10,
    total: 0,
    totalPages: 0
  })
  const [page, setPage] = useState(1)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [expandedId, setExpandedId] = useState(null)
  const [detail, setDetail] = useState(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailError, setDetailError] = useState('')

  const loadExplorer = useCallback(async (requestedPage = 1) => {
    setLoading(true)
    setError('')

    try {
      const [overviewData, historyData] = await Promise.all([
        getGameExplorerOverview(),
        getGameExplorerHistory(requestedPage, 10)
      ])

      setOverview(overviewData)
      setSessions(historyData.sessions || [])
      setPagination(historyData.pagination || {
        page: requestedPage,
        limit: 10,
        total: 0,
        totalPages: 0
      })
      setPage(requestedPage)
    } catch (err) {
      setError(err.message || 'Could not load Game Explorer.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    loadExplorer(1)
  }, [loadExplorer])

  async function toggleDetails(sessionId) {
    if (expandedId === sessionId) {
      setExpandedId(null)
      setDetail(null)
      setDetailError('')
      return
    }

    setExpandedId(sessionId)
    setDetail(null)
    setDetailError('')
    setDetailLoading(true)

    try {
      const response = await getGameExplorerSession(sessionId)
      setDetail(response.session)
    } catch (err) {
      setDetailError(err.message || 'Could not load session details.')
    } finally {
      setDetailLoading(false)
    }
  }

  const games = overview?.games || {}
  const gas = overview?.gas || {}
  const stats = overview?.player?.stats || {}

  const totalGames = number(games.total_games)
  const wins = number(games.games_won)
  const bestScore = Math.max(
    number(games.best_final_score),
    number(games.best_current_score)
  )

  const carriedInEstimate = Math.max(
    0,
    number(gas.gasIssued) +
      number(gas.gasConsumed) +
      number(gas.storedGasBalance) -
      number(gas.gasIssued) -
      number(gas.gasConsumed) -
      number(gas.storedGasBalance)
  )

  return (
    <section className="game-explorer">
      <div className="gx-header">
        <div>
          <span className="gx-eyebrow">PLAYER ANALYTICS</span>
          <h2>Game Explorer</h2>
          <p>Your gameplay history and gas activity in one place.</p>
        </div>

        <button
          type="button"
          className="gx-refresh"
          onClick={() => loadExplorer(page)}
          disabled={loading}
        >
          {loading ? 'Loading...' : '↻ Refresh'}
        </button>
      </div>

      {error && (
        <div className="gx-error">
          <span>{error}</span>
          <button type="button" onClick={() => loadExplorer(page)}>
            Try again
          </button>
        </div>
      )}

      {loading && !overview ? (
        <div className="gx-loading">Loading your game analytics...</div>
      ) : overview ? (
        <>
          <div className="gx-section-heading">
            <h3>Performance overview</h3>
            <span>Personal account statistics</span>
          </div>

          <div className="gx-stats-grid">
            <StatCard
              label="Total games"
              value={formatNumber(totalGames)}
              detail={`${formatNumber(games.completed_games)} completed`}
            />
            <StatCard
              label="Games won"
              value={formatNumber(wins)}
              detail={`${formatNumber(games.unfinished_games)} unfinished`}
            />
            <StatCard
              label="Best score"
              value={formatNumber(bestScore)}
              detail={`Player high score: ${formatNumber(stats.high_score)}`}
            />
            <StatCard
              label="Player level"
              value={formatNumber(stats.level)}
              detail={`${formatNumber(stats.xp)} XP`}
            />
          </div>

          <div className="gx-section-heading">
            <h3>Gas accounting</h3>
            <span>Gas units across your recorded sessions</span>
          </div>

          <div className="gx-gas-panel">
            <div className="gx-gas-grid">
              <GasValue label="Paid gas" value={gas.paidGas} />
              <GasValue label="Gas issued" value={gas.gasIssued} />
              <GasValue label="Gas consumed" value={gas.gasConsumed} />
              <GasValue
                label="Stored gas balance"
                value={gas.storedGasBalance}
              />
              <GasValue
                label="Purchase transactions"
                value={gas.paidGasPurchases}
              />
              <GasValue
                label="Economy sessions"
                value={overview.economy?.sessions}
              />
            </div>

            <p className="gx-accounting-note">
              {gas.accountingNote}
            </p>
          </div>

          <div className="gx-section-heading gx-history-heading">
            <div>
              <h3>Game history</h3>
              <span>
                {formatNumber(pagination.total)} recorded game sessions
              </span>
            </div>
            <span className="gx-page-label">
              Page {pagination.page} of {Math.max(1, pagination.totalPages)}
            </span>
          </div>

          {sessions.length === 0 ? (
            <div className="gx-empty">
              <strong>No game sessions yet</strong>
              <p>Your recorded games will appear here.</p>
            </div>
          ) : (
            <div className="gx-history-list">
              {sessions.map(session => {
                const isExpanded =
                  expandedId === session.game_session_id

                return (
                  <article
                    className={`gx-session-card ${isExpanded ? 'gx-expanded' : ''}`}
                    key={session.game_session_id}
                  >
                    <button
                      type="button"
                      className="gx-session-toggle"
                      onClick={() => toggleDetails(session.game_session_id)}
                      aria-expanded={isExpanded}
                    >
                      <div className="gx-session-main">
                        <strong>
                          Score: {formatNumber(
                            session.final_score || session.current_score
                          )}
                        </strong>
                        <span>{formatDate(session.started_at)}</span>
                      </div>

                      <div className="gx-session-meta">
                        <span className={`gx-status gx-${session.game_status}`}>
                          {session.game_status}
                        </span>
                        <span>
                          Gas: {formatGas(session.gas_consumed)}
                        </span>
                        <span>
                          {formatDuration(session.duration_seconds)}
                        </span>
                        <span className="gx-chevron">
                          {isExpanded ? '−' : '+'}
                        </span>
                      </div>
                    </button>

                    {isExpanded && (
                      <div className="gx-expanded-content">
                        {detailLoading ? (
                          <p className="gx-loading">
                            Loading session details...
                          </p>
                        ) : detailError ? (
                          <div className="gx-error">
                            {detailError}
                            <button
                              type="button"
                              onClick={() => toggleDetails(session.game_session_id)}
                            >
                              Retry
                            </button>
                          </div>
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

          <div className="gx-pagination">
            <button
              type="button"
              onClick={() => loadExplorer(page - 1)}
              disabled={loading || page <= 1}
            >
              ← Previous
            </button>
            <span>
              {page} / {Math.max(1, pagination.totalPages)}
            </span>
            <button
              type="button"
              onClick={() => loadExplorer(page + 1)}
              disabled={loading || page >= pagination.totalPages}
            >
              Next →
            </button>
          </div>
        </>
      ) : null}
    </section>
  )
}
