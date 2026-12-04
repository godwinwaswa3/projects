import { useEffect, useMemo, useState } from 'react'
import { getCollatzRateState } from '../api/api'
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
import './CollatzRateVisualizer.css'

ChartJS.register(
  CategoryScale,
  LinearScale,
  PointElement,
  LineElement,
  Tooltip,
  Legend
)

const number = value => Number(value || 0).toLocaleString(undefined, {
  minimumFractionDigits: 2,
  maximumFractionDigits: 4
})

export default function CollatzRateVisualizer({ sessionId }) {
  const [state, setState] = useState(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)

  useEffect(() => {
    if (!sessionId) {
      setState(null)
      return
    }

    let active = true
    let inFlight = false

    const refresh = async () => {
      if (inFlight || !active) return
      inFlight = true
      setLoading(true)

      try {
        const response = await getCollatzRateState(sessionId)
        const data = response?.data || response

        if (data?.success === false) {
          throw new Error(data.message || 'Could not load Collatz data.')
        }

        if (active) {
          setState(data)
          setError('')
        }
      } catch (err) {
        if (active) setError(err.message || 'Could not load live economy data.')
      } finally {
        inFlight = false
        if (active) setLoading(false)
      }
    }

    refresh()
    const timer = setInterval(refresh, 5000)

    return () => {
      active = false
      clearInterval(timer)
    }
  }, [sessionId])

  const periods = useMemo(() => (
    [...(Array.isArray(state?.periods) ? state.periods : [])]
      .filter(period =>
        Number.isFinite(Number(period.periodIndex)) &&
        Number.isFinite(Number(period.ratePercent ?? period.rate))
      )
      .sort((a, b) => Number(a.periodIndex) - Number(b.periodIndex))
  ), [state?.periods])

  const currentRate = Number(state?.currentRate || 0)
  const rateColor = currentRate > 0
    ? '#39d98a'
    : currentRate < 0
      ? '#ff6875'
      : '#c1c1ca'

  const chartData = useMemo(() => ({
    labels: periods.map(period => `P${period.periodIndex}`),
    datasets: [
      {
        label: 'Collatz rate',
        data: periods.map(period => Number(period.ratePercent ?? period.rate)),
        borderWidth: 2.5,
        tension: 0.25,
        fill: false,
        segment: {
          borderColor: context =>
            context.p1.parsed.y >= 0 ? '#39d98a' : '#ff6875'
        },
        pointRadius: 3,
        pointHoverRadius: 7,
        pointBackgroundColor: periods.map(period =>
          Number(period.ratePercent ?? period.rate) >= 0
            ? '#39d98a'
            : '#ff6875'
        ),
        pointBorderColor: '#17191e',
        pointBorderWidth: 2
      },
      {
        label: 'Zero baseline',
        data: periods.map(() => 0),
        borderColor: 'rgba(193, 193, 202, 0.35)',
        borderWidth: 1,
        borderDash: [5, 5],
        pointRadius: 0,
        pointHoverRadius: 0,
        tension: 0
      }
    ]
  }), [periods])

  const chartOptions = useMemo(() => ({
    responsive: true,
    maintainAspectRatio: false,
    interaction: {
      intersect: false,
      mode: 'index'
    },
    plugins: {
      legend: {
        display: true,
        labels: {
          color: '#9699a2',
          usePointStyle: true,
          boxWidth: 7,
          padding: 16,
          filter: item => item.datasetIndex === 0
        }
      },
      tooltip: {
        backgroundColor: '#202228',
        borderColor: 'rgba(216, 173, 89, 0.35)',
        borderWidth: 1,
        titleColor: '#e8c47e',
        bodyColor: '#f3f0e9',
        padding: 12,
        displayColors: false,
        filter: item => item.datasetIndex === 0,
        callbacks: {
          title(items) {
            const index = items[0]?.dataIndex
            return `Period ${periods[index]?.periodIndex ?? ''}`
          },
          label(context) {
            const value = Number(context.parsed.y)
            return `Rate: ${value > 0 ? '+' : ''}${number(value)}%`
          },
          afterLabel(context) {
            const period = periods[context.dataIndex]
            return [
              `Seed: ${period?.seed ?? '—'}`,
              `Balance: ${number(period?.balanceAfter)}`
            ]
          }
        }
      }
    },
    scales: {
      x: {
        title: {
          display: true,
          text: 'Five-second periods',
          color: '#9699a2'
        },
        ticks: {
          color: '#9699a2',
          maxTicksLimit: 10
        },
        grid: {
          color: 'rgba(255,255,255,0.035)'
        },
        border: {
          display: false
        }
      },
      y: {
        title: {
          display: true,
          text: 'Rate (%)',
          color: '#9699a2'
        },
        ticks: {
          color: '#9699a2',
          callback: value => `${value}%`
        },
        grid: {
          color: context => context.tick.value === 0
            ? 'rgba(216, 173, 89, 0.55)'
            : 'rgba(255,255,255,0.055)',
          lineWidth: context => context.tick.value === 0 ? 1.5 : 1
        },
        border: {
          display: false
        }
      }
    }
  }), [periods])

  if (!sessionId) {
    return (
      <section className="collatz-visualizer">
        <strong>COLLATZ RATE ENGINE</strong>
        <p>Server-generated Collatz rates activate when your economy session starts.</p>
      </section>
    )
  }

  return (
    <section className="collatz-visualizer">
      <div className="collatz-visualizer-heading">
        <div>
          <span className="collatz-eyebrow">LIVE MARKET PERFORMANCE</span>
          <h3>Collatz Rate Engine</h3>
        </div>
        <span className={`collatz-sync ${loading ? 'is-loading' : ''}`}>
          <span className="collatz-sync-dot" />
          {loading ? 'Updating' : 'Live synced'}
        </span>
      </div>

      {error && <p className="account-error" role="alert">{error}</p>}

      <div className="collatz-metrics">
        <div className="collatz-metric">
          <span>COMPOUNDED BALANCE</span>
          <strong>{state ? number(state.balance) : 'Loading…'}</strong>
        </div>
        <div className="collatz-metric">
          <span>CURRENT RATE</span>
          <strong style={{ color: rateColor }}>
            {state ? `${currentRate > 0 ? '+' : ''}${number(currentRate)}%` : '—'}
          </strong>
        </div>
        <div className="collatz-metric">
          <span>ELAPSED TIME</span>
          <strong>{state ? `${Math.floor(Number(state.elapsedSeconds || 0))} sec` : '—'}</strong>
        </div>
        <div className="collatz-metric">
          <span>COMPLETED PERIODS</span>
          <strong>{periods.length}</strong>
        </div>
      </div>

      <div className="collatz-chart-heading">
        <strong>RATE HISTORY</strong>
        <div className="collatz-chart-legend">
          <span><i className="profit-dot" /> Profit</span>
          <span><i className="loss-dot" /> Loss</span>
        </div>
      </div>

      {periods.length === 0 ? (
        <div className="collatz-chart-empty">
          Waiting for the first five-second Collatz period…
        </div>
      ) : (
        <div className="collatz-rate-chart">
          <Line data={chartData} options={chartOptions} />
        </div>
      )}

      <p className="collatz-chart-footnote">
        Green indicates positive rates; red indicates negative rates.
        The dashed line represents zero. Hover over a point for its recorded details.
      </p>
      <p className="collatz-persistence-note">
        Rates and balances are retrieved from persisted server records.
      </p>
    </section>
  )
}
