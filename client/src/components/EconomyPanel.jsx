import CollatzRateVisualizer from './CollatzRateVisualizer'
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
  getEconomySnapshots,
  saveEconomySnapshot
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
  const [snapshots, setSnapshots] = useState([])

  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [remaining, setRemaining] = useState(0)

  const snapshotBucketRef = useRef(null)
  const refreshingRef = useRef(false)

  const loadSnapshots = useCallback(async (sessionId) => {
    try {
      const response = await getEconomySnapshots(sessionId)

      setSnapshots(response.snapshots || [])
    } catch (error) {
      console.error('Economy snapshots:', error)
    }
  }, [])

  const refreshEconomy = useCallback(async () => {
    if (refreshingRef.current) return

    refreshingRef.current = true

    try {
      const response = await getCurrentEconomy()

      setSession(response)
      setError('')

      if (response.sessionId) {
        await loadSnapshots(response.sessionId)
      }
    } catch (error) {
      if (error.message === 'No economy session found') {
        setSession(null)
        setSnapshots([])
        setError('')
      } else {
        setError(error.message || 'Unable to load economy session')
      }
    } finally {
      refreshingRef.current = false
      setLoading(false)
    }
  }, [loadSnapshots])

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

  // Save periodic chart snapshots according to the server's plot interval.
  useEffect(() => {
    if (!session || session.status !== 'active') return

    const plotInterval = Number(
      session.config?.plotIntervalSeconds ||
      config?.plotIntervalSeconds ||
      config?.plot_interval_seconds ||
      60
    )

    if (!Number.isFinite(plotInterval) || plotInterval <= 0) {
      return
    }

    const elapsed = Number(session.elapsedSeconds || 0)
    const currentBucket = Math.floor(elapsed / plotInterval)

    if (currentBucket <= 0) return

    if (snapshotBucketRef.current === currentBucket) {
      return
    }

    snapshotBucketRef.current = currentBucket

    saveEconomySnapshot(session.sessionId)
      .then(() => loadSnapshots(session.sessionId))
      .catch(error => {
        console.error('Snapshot save failed:', error)
      })
  }, [session, config, loadSnapshots])

  const chartData = {
    labels: snapshots.map(snapshot =>
      formatTime(snapshot.elapsedSeconds)
    ),

    datasets: [
      {
        label: 'Economy Balance',
        data: snapshots.map(snapshot => snapshot.amount),

        borderWidth: 2,
        tension: 0.35,

        pointRadius: 3,
        pointHoverRadius: 6
      }
    ]
  }

  const chartOptions = {
    responsive: true,
    maintainAspectRatio: false,

    interaction: {
      intersect: false,
      mode: 'index'
    },

    plugins: {
      legend: {
        display: true
      },

      tooltip: {
        callbacks: {
          label(context) {
            return `Balance: ${formatMoney(context.parsed.y)}`
          }
        }
      }
    },

    scales: {
      x: {
        title: {
          display: true,
          text: 'Elapsed time'
        }
      },

      y: {
        beginAtZero: false,

        ticks: {
          callback(value) {
            return Number(value).toLocaleString()
          }
        }
      }
    }
  }

  const active = session?.status === 'active'
  const settled = session?.status === 'settled'

  return (
    <section className="economy-panel">

      <div className="economy-header">

        <div>
          <span className="eyebrow">FINANCIAL GROWTH</span>
          <h2>
  {session?.interestMode === 'collatz'
    ? 'Collatz Economy Engine'
    : 'Credit Economy'}
</h2>

        {session?.interestMode === 'collatz' && session?.status === 'active' && (
          <CollatzRateVisualizer sessionId={session.sessionId} />
        )}
        </div>


        <button
          className="economy-refresh"
          onClick={refreshEconomy}
          disabled={loading}
        >
          ↻ Refresh
        </button>

      </div>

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

          <div className="economy-status-row">

            <span className="economy-status-label">
              SESSION STATUS
            </span>

            <span
              className={`economy-status ${
                active
                  ? 'economy-status-active'
                  : settled
                    ? 'economy-status-settled'
                    : ''
              }`}
            >
              {session.status?.toUpperCase()}
            </span>

          </div>

          <div className="economy-balance-card">

            <span className="economy-balance-label">
              {settled
                ? 'FINAL BALANCE'
                : 'CURRENT BALANCE'}
            </span>

            <strong className="economy-balance">
              {formatMoney(
                settled
                  ? session.finalBalance ?? session.balance
                  : session.balance
              )}
            </strong>

            <span className="economy-currency">
              Economy Units
            </span>

          </div>

          <div className="economy-metrics">

            <div className="economy-metric">

              <span>INITIAL BALANCE</span>

              <strong>
                {formatMoney(
                  session.baseBalance ??
                  session.config?.initialBalance
                )}
              </strong>

            </div>

            <div className="economy-metric">

              <span>SESSION DURATION</span>

              <strong>
                {formatTime(session.durationSeconds)}
              </strong>

            </div>

            <div className="economy-metric">

              <span>
                {active ? 'TIME REMAINING' : 'TIME ELAPSED'}
              </span>

              <strong>
                {active
                  ? formatTime(remaining)
                  : formatTime(session.elapsedSeconds)}
              </strong>

            </div>

            <div className="economy-metric">

              <span>INTEREST RATE</span>

              <strong>
                {Number(
                  session.config?.interestRate ??
                  config?.interestRate ??
                  0
                ) * 100}%
              </strong>

            </div>

          </div>

          <div className="economy-chart-section">

            <div className="economy-chart-heading">

              <div>
                <span className="eyebrow">
                  PERFORMANCE
                </span>

                <h3>Growth trajectory</h3>
              </div>

            </div>

            {snapshots.length > 0 ? (

              <div className="economy-chart">

                <Line
                  data={chartData}
                  options={chartOptions}
                />

              </div>

            ) : (

              <div className="economy-chart-empty">
                Waiting for growth snapshots...
              </div>

            )}

          </div>

          <div className="economy-session-details">

            <span>
              SESSION ID
            </span>

            <strong>
              {session.sessionId}
            </strong>

          </div>

        </>

      )}

    </section>
  )
}

export default EconomyPanel