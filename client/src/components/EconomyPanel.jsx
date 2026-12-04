import CollatzRateVisualizer from './CollatzRateVisualizer'
import GameExplorerVisuals from './GameExplorerVisuals'
import './GameExplorer.css'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Line } from 'react-chartjs-2'
import {
  Chart as ChartJS,
  CategoryScale,
  LinearScale,
  PointElement,
  LineElement,
  Tooltip,
  Legend
} from 'chart.js'

import {
  getEconomyConfig,
  getCurrentEconomy,
  getCollatzRateState,
  getGameExplorerSession
} from '../api/api'

ChartJS.register(
  CategoryScale,
  LinearScale,
  PointElement,
  LineElement,
  Tooltip,
  Legend
)

function formatMoney(value) {
  return Number(value || 0).toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 4
  })
}

function formatTime(seconds) {
  const total = Math.max(0, Math.floor(seconds))

  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const remaining = total % 60

  return [
    String(hours).padStart(2, '0'),
    String(minutes).padStart(2, '0'),
    String(remaining).padStart(2, '0')
  ].join(':')
}

function EconomyPanel() {
  const [config, setConfig] = useState(null)
  const [session, setSession] = useState(null)
  const [gameAnalytics, setGameAnalytics] = useState(null)
  const [gameAnalyticsLoading, setGameAnalyticsLoading] = useState(false)
  const [gameAnalyticsError, setGameAnalyticsError] = useState('')
  const [collatzPeriods, setCollatzPeriods] = useState([])

  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [remaining, setRemaining] = useState(0)

  const refreshingRef = useRef(false)

  async function toggleGameAnalytics() {
    if (gameAnalytics) {
      setGameAnalytics(null)
      setGameAnalyticsError('')
      return
    }

    if (!session?.gameSessionId) {
      setGameAnalyticsError('This economy session has no linked game session.')
      return
    }

    setGameAnalyticsLoading(true)
    setGameAnalyticsError('')

    try {
      const response = await getGameExplorerSession(session.gameSessionId)
      if (!response?.session) {
        throw new Error('No game analytics were returned for this session.')
      }
      setGameAnalytics(response.session)
    } catch (err) {
      setGameAnalyticsError(err.message || 'Unable to load game analytics.')
    } finally {
      setGameAnalyticsLoading(false)
    }
  }

  const loadCollatzHistory = useCallback(async (sessionId) => {
    try {
      const response = await getCollatzRateState(sessionId)
      const data = response?.data || response

      if (data?.success !== false) {
        setCollatzPeriods(Array.isArray(data?.periods) ? data.periods : [])
      }
    } catch (error) {
      console.error('Collatz history:', error)
    }
  }, [])

  const refreshEconomy = useCallback(async () => {
    if (refreshingRef.current) return

    refreshingRef.current = true

    try {
      const response = await getCurrentEconomy()

      setSession(response)
      setError('')

      if (
        response.sessionId &&
        response.interestMode === 'collatz'
      ) {
        await loadCollatzHistory(response.sessionId)
      } else {
        setCollatzPeriods([])
      }
    } catch (error) {
      if (error.message === 'No economy session found') {
        setSession(null)
        setCollatzPeriods([])
        setError('')
      } else {
        setError(error.message || 'Unable to load economy session')
      }
    } finally {
      refreshingRef.current = false
      setLoading(false)
    }
  }, [loadCollatzHistory])

  useEffect(() => {
    async function initialize() {
      try {
        const response = await getEconomyConfig()
        setConfig(response.config)
      } catch (error) {
        setError(error.message || 'Unable to load economy configuration')
      }

      await refreshEconomy()
    }

    initialize()
  }, [refreshEconomy])

  // Refresh authoritative session data periodically.
  useEffect(() => {
    const interval = setInterval(() => {
      refreshEconomy()
    }, 10000)

    return () => clearInterval(interval)
  }, [refreshEconomy])

  // Countdown display.
  useEffect(() => {
    if (!session?.expiresAtMs || session.status !== 'active') {
      setRemaining(0)
      return
    }

    function updateCountdown() {
      const seconds = Math.ceil(
        (Number(session.expiresAtMs) - Date.now()) / 1000
      )

      setRemaining(Math.max(0, seconds))
    }

    updateCountdown()

    const interval = setInterval(updateCountdown, 1000)

    return () => clearInterval(interval)
  }, [session])



  // Chart persisted balances recorded by the Collatz engine.
  const orderedPeriods = [...collatzPeriods]
    .filter(period =>
      Number.isFinite(Number(period.periodIndex)) &&
      Number.isFinite(Number(period.balanceAfter))
    )
    .sort((a, b) => Number(a.periodIndex) - Number(b.periodIndex))

  const plotInterval = Number(
    session?.config?.plotIntervalSeconds ||
    config?.plotIntervalSeconds ||
    config?.plot_interval_seconds ||
    5
  )

  const chartData = {
    datasets: [
      {
        label: 'Collatz Recorded Balance',
        data: orderedPeriods.map(period => ({
          x: Number(period.periodIndex) * plotInterval,
          y: Number(period.balanceAfter)
        })),
        parsing: false,
        showLine: true,
        borderColor: '#38bdf8',
        backgroundColor: '#38bdf8',
        borderWidth: 2.5,
        tension: 0,
        pointRadius: 3,
        pointHoverRadius: 7,
        pointBackgroundColor: '#f59e0b',
        pointBorderColor: '#ffffff',
        pointBorderWidth: 1
      }
    ]
  }

  const chartOptions = {
    responsive: true,
    maintainAspectRatio: false,
    interaction: {
      intersect: false,
      mode: 'nearest'
    },
    plugins: {
      legend: {
        display: true,
        labels: {
          color: '#e2e8f0'
        }
      },
      tooltip: {
        callbacks: {
          title(items) {
            const seconds = Number(items[0]?.parsed.x || 0)
            const hours = Math.floor(seconds / 3600)
            const minutes = Math.floor((seconds % 3600) / 60)
            const remainingSeconds = Math.floor(seconds % 60)

            return [
              hours,
              minutes,
              remainingSeconds
            ].map(value => String(value).padStart(2, '0')).join(':')
          },
          label(context) {
            return `Balance: ${formatMoney(context.parsed.y)}`
          }
        }
      }
    },
    scales: {
      x: {
        type: 'linear',
        title: {
          display: true,
          text: 'Elapsed session time (seconds)',
          color: '#e2e8f0'
        },
        ticks: {
          color: '#cbd5e1',
          callback(value) {
            return formatTime(Number(value))
          }
        },
        grid: {
          color: 'rgba(148, 163, 184, 0.15)'
        }
      },
      y: {
        type: 'linear',
        title: {
          display: true,
          text: 'Economy balance',
          color: '#e2e8f0'
        },
        beginAtZero: false,
        ticks: {
          color: '#cbd5e1',
          callback(value) {
            return Number(value).toLocaleString()
          }
        },
        grid: {
          color: 'rgba(148, 163, 184, 0.18)'
        }
      }
    }
  }

  const active = session?.status === 'active'
  const settled = session?.status === 'settled'

  const baseBalance = Number(
    session?.baseBalance ?? session?.config?.initialBalance ?? 0
  )
  const endingBalance = Number(
    session?.finalBalance ?? session?.balance ?? 0
  )
  const profitLoss = endingBalance - baseBalance


  return (
    <section className="economy-panel">

      <div className="economy-header">

        <div className="economy-header-title">
          <span className="eyebrow">FINANCIAL GROWTH</span>
          <h2 className={session?.interestMode === 'collatz' ? 'collatz-economy-title' : ''}>
            {session?.interestMode === 'collatz'
              ? 'Collatz Economy Engine'
              : 'Credit Economy'}
          </h2>
        </div>

        <button
          className="economy-refresh"
          onClick={refreshEconomy}
          disabled={loading}
        >
          ↻ Refresh
        </button>

      </div>

      {session?.interestMode === 'collatz' && session?.status === 'active' && (
        <CollatzRateVisualizer sessionId={session.sessionId} />
      )}

      {loading && !session && (
        <div className="economy-loading">
          Loading economy...
        </div>
      )}

      {error && (
        <div className="economy-error">
          {error}
        </div>
      )}

      {!loading && !session && !error && (
        <div className="economy-empty">

          <div className="economy-empty-icon">
            ◈
          </div>

          <h3>No active economy session</h3>

          <p>
            Redeem a valid economy credit to initiate
            your growth session.
          </p>

        </div>
      )}

      {session && (

        <>

          <div className="economy-session-details">
            <div className="economy-session-summary">
              <div className="economy-session-summary-main">
                <div className="economy-session-identity">
                  <span className="economy-session-label">ECONOMY SESSION ID</span>
                  <strong className="economy-session-number">{session.sessionId}</strong>
                </div>
                <span className={`economy-session-result ${profitLoss > 0 ? 'is-profit' : profitLoss < 0 ? 'is-loss' : 'is-neutral'}`}>
                  {profitLoss > 0
                    ? `Profit: +${formatMoney(profitLoss)}`
                    : profitLoss < 0
                      ? `Loss: ${formatMoney(Math.abs(profitLoss))}`
                      : 'Break-even'}
                </span>
              </div>

              <div className="economy-session-summary-actions">
                <span className={`economy-session-status ${active ? 'is-active' : 'is-settled'}`}>
                  {(session.status || 'unknown').toUpperCase()}
                </span>
                <button
                  type="button"
                  className="gx-refresh economy-session-explore"
                  onClick={toggleGameAnalytics}
                  disabled={!session.gameSessionId || gameAnalyticsLoading}
                >
                  {gameAnalyticsLoading ? 'Loading stats...' :
                    gameAnalytics ? 'Close Stats' : 'Explore Game Stats'}
                </button>
              </div>
            </div>

            <div className="economy-linked-game-session">
              <span>LINKED GAME SESSION</span>
              <strong>{session.gameSessionId ?? 'Not linked'}</strong>
            </div>
          </div>

          {gameAnalyticsError && (
            <div className="economy-error">{gameAnalyticsError}</div>
          )}

          {gameAnalyticsLoading && (
            <div className="economy-loading">Loading game analytics...</div>
          )}

          {gameAnalytics && (
            <div
              className="economy-game-modal-backdrop"
              onClick={() => setGameAnalytics(null)}
            >
              <section
                className="economy-game-modal"
                role="dialog"
                aria-modal="true"
                aria-labelledby="economy-game-modal-title"
                onClick={(event) => event.stopPropagation()}
              >
                <header className="economy-game-modal-header">
                  <div>
                    <h3 id="economy-game-modal-title">Game session analytics</h3>
                    <span>Gameplay data linked to this economy session</span>
                  </div>
                  <button
                    type="button"
                    className="economy-game-modal-close"
                    aria-label="Close game analytics"
                    onClick={() => setGameAnalytics(null)}
                  >
                    ×
                  </button>
                </header>
                <div className="economy-game-modal-content">
                  <GameExplorerVisuals session={gameAnalytics} />
                </div>
              </section>
            </div>
          )}

          <div className="economy-chart-section">

            <div className="economy-chart-heading">

              <div>
                <span className="eyebrow">
                  PERFORMANCE
                </span>

                
              </div>

            </div>

            {collatzPeriods.length > 0 ? (

              <div className="economy-chart">

                <Line
                  data={chartData}
                  options={chartOptions}
                />

              </div>

            ) : (

              <div className="economy-chart-empty">
                Waiting for Collatz rate records...
              </div>

            )}

          </div>



        </>

      )}

    </section>
  )
}

export default EconomyPanel