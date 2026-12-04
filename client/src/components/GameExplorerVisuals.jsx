import { useEffect, useState } from 'react'
import {
  Chart as ChartJS,
  CategoryScale,
  LinearScale,
  PointElement,
  LineElement,
  BarElement,
  ArcElement,
  Tooltip,
  Legend,
  Filler
} from 'chart.js'
import { Line, Bar, Doughnut } from 'react-chartjs-2'
import { getGameExplorerSession } from '../api/api'

ChartJS.register(
  CategoryScale,
  LinearScale,
  PointElement,
  LineElement,
  BarElement,
  ArcElement,
  Tooltip,
  Legend,
  Filler
)

const COLORS = {
  text: '#e8e5dc',
  muted: '#aaa69b',
  green: '#39d98a',
  red: '#ff6875',
  gold: '#e8c47e',
  blue: '#66a9ff',
  purple: '#b18aff',
  grey: '#92929b'
}

const numeric = value => {
  if (value === null || value === undefined || value === '') return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

const fmt = (value, digits = 2) =>
  numeric(value) === null
    ? '—'
    : numeric(value).toLocaleString(undefined, {
        maximumFractionDigits: digits
      })

const money = value =>
  numeric(value) === null
    ? '—'
    : numeric(value).toLocaleString(undefined, {
        minimumFractionDigits: 2,
        maximumFractionDigits: 4
      })

const chartOptions = {
  responsive: true,
  maintainAspectRatio: false,
  interaction: {
    mode: 'index',
    intersect: false
  },
  plugins: {
    legend: {
      labels: {
        color: COLORS.muted,
        usePointStyle: true,
        boxWidth: 8,
        padding: 16
      }
    },
    tooltip: {
      backgroundColor: '#20232b',
      titleColor: COLORS.text,
      bodyColor: COLORS.text,
      borderColor: 'rgba(255,255,255,.12)',
      borderWidth: 1,
      padding: 11
    }
  },
  scales: {
    x: {
      ticks: {
        color: COLORS.muted,
        maxRotation: 0,
        autoSkip: true
      },
      grid: { color: 'rgba(255,255,255,.045)' },
      border: { display: false }
    },
    y: {
      ticks: { color: COLORS.muted },
      grid: { color: 'rgba(255,255,255,.07)' },
      border: { display: false }
    }
  }
}

function ChartPanel({ title, description, children, className = '' }) {
  return (
    <section className={`gx-chart-panel ${className}`}>
      <div className="gx-chart-heading">
        <h5>{title}</h5>
        {description && <p>{description}</p>}
      </div>
      {children}
    </section>
  )
}

function ChartEmpty({ message = 'Not enough recorded data for this chart.' }) {
  return <div className="gx-chart-empty">{message}</div>
}

function Metric({ label, value, tone }) {
  return (
    <div className="gx-analytics-metric">
      <span>{label}</span>
      <strong className={tone ? `gx-tone-${tone}` : ''}>{value}</strong>
    </div>
  )
}

function RawTable({ title, rows, columns, emptyMessage }) {
  return (
    <details className="gx-raw-details">
      <summary>{title} <span>{rows.length} records</span></summary>
      {rows.length ? (
        <div className="gx-table-wrap">
          <table className="gx-analytics-table">
            <thead>
              <tr>{columns.map(column => <th key={column.label}>{column.label}</th>)}</tr>
            </thead>
            <tbody>
              {rows.map((row, index) => (
                <tr key={row.id || row.move_sequence || row.merge_sequence || row.period_index || index}>
                  {columns.map(column => (
                    <td key={column.label} title={column.full ? String(row[column.key] ?? '') : undefined}>
                      {column.render ? column.render(row) : row[column.key] ?? '—'}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="gx-empty-analytics">{emptyMessage}</p>
      )}
    </details>
  )
}

export default function GameExplorerVisuals({ session }) {
  const [liveSession, setLiveSession] = useState(session)
  const sessionId = session?.game_session_id || session?.id

  useEffect(() => {
    setLiveSession(session)
  }, [session])

  useEffect(() => {
    if (!sessionId) return undefined

    let stopped = false

    const refresh = async () => {
      try {
        const response = await getGameExplorerSession(sessionId)
        const updated = response?.session || response?.data?.session
        if (!stopped && updated) setLiveSession(updated)
      } catch (error) {
        console.warn('Live game analytics refresh failed:', error)
      }
    }

    refresh()
    const interval = setInterval(refresh, 5000)

    return () => {
      stopped = true
      clearInterval(interval)
    }
  }, [sessionId])

  const currentSession = liveSession || session
  const analytics = currentSession.analytics || {}
  const summary = analytics.summary || {}
  const moves = analytics.moves || []
  const merges = analytics.merges || []
  const periods = [...(analytics.periods || [])].sort(
    (a, b) => Number(a.period_index) - Number(b.period_index)
  )
  const fairness = analytics.fairness
  const fairnessPeriods = analytics.fairnessPeriods || []

  const smoothingPeriods = [...fairnessPeriods].sort(
    (a, b) => Number(a.period_index) - Number(b.period_index)
  )
  const smoothingLabels = smoothingPeriods.map(
    period => `P${period.period_index}`
  )
  const smoothingValues = smoothingPeriods.map(
    period => numeric(period.smoothing_factor)
  )
  const smoothingEfficiency = smoothingPeriods.map(
    period => numeric(period.merge_efficiency)
  )
  const latestSmoothing = [...smoothingValues].reverse().find(
    value => value !== null
  )
  const smoothingChartData = {
    labels: smoothingLabels,
    datasets: [{
      label: 'Adaptive smoothing factor',
      data: smoothingValues,
      borderColor: COLORS.purple,
      backgroundColor: 'rgba(177, 138, 255, 0.15)',
      fill: true,
      tension: 0.25,
      spanGaps: false
    }]
  }
  const smoothingEfficiencyData = {
    labels: smoothingLabels,
    datasets: [
      {
        label: 'Smoothing factor',
        data: smoothingValues,
        borderColor: COLORS.purple,
        backgroundColor: 'rgba(177, 138, 255, 0.12)',
        tension: 0.25,
        yAxisID: 'y'
      },
      {
        label: 'Merge efficiency',
        data: smoothingEfficiency,
        borderColor: COLORS.green,
        backgroundColor: 'rgba(57, 217, 138, 0.10)',
        tension: 0.25,
        yAxisID: 'y1'
      }
    ]
  }


  const labels = periods.map(period => `P${period.period_index}`)

  const balanceValues = periods.map(period => numeric(period.balance_after))
  const changes = periods.map(period => {
    const before = numeric(period.balance_before)
    const after = numeric(period.balance_after)
    return before === null || after === null ? null : after - before
  })

  const mergeCounts = periods.map(period =>
    merges.filter(merge =>
      Number(merge.period_index) === Number(period.period_index)
    ).length
  )

  const moveCounts = periods.map(period => numeric(period.move_count))
  const rateValues = periods.map(period => numeric(period.rate_percent))
  const efficiencyValues = periods.map(period => numeric(period.merge_efficiency))
  const oddValues = periods.map(period => numeric(period.odd_transitions) ?? 0)
  const evenValues = periods.map(period => numeric(period.even_transitions) ?? 0)

  const validChanges = changes.filter(value => value !== null)
  const totalChange = validChanges.reduce((sum, value) => sum + value, 0)
  const profitPeriods = validChanges.filter(value => value > 0).length
  const lossPeriods = validChanges.filter(value => value < 0).length
  const neutralPeriods = validChanges.filter(value => value === 0).length

  const outcomeCounts = fairnessPeriods.reduce((result, period) => {
    const outcome = String(period.outcome || 'Unknown').toUpperCase()
    result[outcome] = (result[outcome] || 0) + 1
    return result
  }, {})

  const outcomeLabels = Object.keys(outcomeCounts)
  const outcomeValues = Object.values(outcomeCounts)

  const lineData = (label, values, color, fill = false) => ({
    labels,
    datasets: [{
      label,
      data: values,
      borderColor: color,
      backgroundColor: fill ? `${color}22` : color,
      pointBackgroundColor: color,
      pointRadius: 3,
      pointHoverRadius: 6,
      borderWidth: 2,
      tension: 0.3,
      fill,
      spanGaps: false
    }]
  })

  const activityData = {
    labels,
    datasets: [
      {
        label: 'Moves',
        data: moveCounts,
        backgroundColor: `${COLORS.blue}bb`,
        borderRadius: 5
      },
      {
        label: 'Merges',
        data: mergeCounts,
        backgroundColor: `${COLORS.green}bb`,
        borderRadius: 5
      }
    ]
  }

  const pnlData = {
    labels,
    datasets: [{
      label: 'Balance change',
      data: changes,
      backgroundColor: changes.map(value =>
        value === null ? `${COLORS.grey}55`
          : value > 0 ? `${COLORS.green}bb`
            : value < 0 ? `${COLORS.red}bb`
              : `${COLORS.grey}88`
      ),
      borderRadius: 5
    }]
  }

  const transitionData = {
    labels,
    datasets: [
      {
        label: 'Odd transitions',
        data: oddValues,
        backgroundColor: `${COLORS.purple}bb`,
        borderRadius: 4
      },
      {
        label: 'Even transitions',
        data: evenValues,
        backgroundColor: `${COLORS.blue}bb`,
        borderRadius: 4
      }
    ]
  }

  const doughnutData = {
    labels: outcomeLabels,
    datasets: [{
      data: outcomeValues,
      backgroundColor: [
        COLORS.green, COLORS.red, COLORS.gold,
        COLORS.blue, COLORS.purple, COLORS.grey
      ],
      borderColor: '#17191e',
      borderWidth: 3
    }]
  }

  const moneyTooltip = {
    callbacks: {
      label: context => {
        const value = context.parsed.y
        return `${context.dataset.label}: ${value === null ? 'Unavailable' : money(value)}`
      }
    }
  }

  return (
    <div className="gx-session-details">
      <section className="gx-detail-section">
        <h4>Session overview</h4>
        <div className="gx-detail-grid">
          <Metric label="Game status" value={session.game_status || '—'} />
          <Metric label="Final score" value={Number(session.final_score || 0).toLocaleString()} />
          <Metric label="Current score" value={Number(session.current_score || 0).toLocaleString()} />
          <Metric label="Duration" value={`${Number(session.duration_seconds || 0).toLocaleString()} sec`} />
          <Metric label="Economy status" value={session.economy_status || '—'} />
          <Metric label="Gas consumed" value={fmt(session.gas_consumed)} />
          <Metric label="Gas remaining" value={fmt(session.gas_balance)} />
          <Metric label="Base balance" value={money(session.base_balance)} />
          <Metric label="Final balance" value={money(session.final_balance)} />
        </div>
      </section>

      <section className="gx-detail-section">
        <h4>Performance dashboard</h4>
        <div className="gx-analytics-grid">
          <Metric label="Recorded moves" value={moves.length.toLocaleString()} />
          <Metric label="Recorded merges" value={merges.length.toLocaleString()} />
          <Metric label="Merge move rate" value={`${fmt(summary.merge_move_percentage)}%`} />
          <Metric label="Average merges / move" value={fmt(summary.average_merges_per_move, 3)} />
          <Metric label="Net period change" value={money(totalChange)} tone={totalChange > 0 ? 'profit' : totalChange < 0 ? 'loss' : 'neutral'} />
          <Metric label="Profit / loss / neutral periods" value={`${profitPeriods} / ${lossPeriods} / ${neutralPeriods}`} />
        </div>
      </section>

      <section className="gx-detail-section">
        <h4>Economy and balance analytics</h4>
        <div className="gx-chart-grid">
          <ChartPanel
            title="Balance progression"
            description="Recorded balance after each economy period"
          >
            {balanceValues.some(value => value !== null) ? (
              <div className="gx-chart-canvas">
                <Line
                  data={lineData('Balance after period', balanceValues, COLORS.gold, true)}
                  options={{
                    ...chartOptions,
                    plugins: {
                      ...chartOptions.plugins,
                      tooltip: moneyTooltip
                    },
                    scales: {
                      ...chartOptions.scales,
                      y: {
                        ...chartOptions.scales.y,
                        ticks: {
                          color: COLORS.muted,
                          callback: value => Number(value).toLocaleString()
                        }
                      }
                    }
                  }}
                />
              </div>
            ) : <ChartEmpty />}
          </ChartPanel>

          <ChartPanel
            title="Profit and loss by period"
            description="Positive bars are gains; negative bars are losses"
          >
            {validChanges.length ? (
              <div className="gx-chart-canvas">
                <Bar
                  data={pnlData}
                  options={{
                    ...chartOptions,
                    plugins: {
                      ...chartOptions.plugins,
                      tooltip: moneyTooltip
                    }
                  }}
                />
              </div>
            ) : <ChartEmpty message="No valid before/after balance pairs were recorded." />}
          </ChartPanel>

          <ChartPanel
            title="Collatz rate movement"
            description="Recorded rate percentage over time"
          >
            {rateValues.some(value => value !== null) ? (
              <div className="gx-chart-canvas">
                <Line
                  data={lineData('Rate %', rateValues, COLORS.purple)}
                  options={chartOptions}
                />
              </div>
            ) : <ChartEmpty />}
          </ChartPanel>

          <ChartPanel
            title="Cumulative profit and loss"
            description="Running total of recorded period balance changes"
          >
            {validChanges.length ? (
              <div className="gx-chart-canvas">
                <Line
                  data={lineData(
                    'Cumulative change',
                    changes.reduce((result, change) => {
                      const previous = result.length ? result[result.length - 1] : 0
                      result.push(change === null ? null : previous + change)
                      return result
                    }, []),
                    COLORS.green,
                    true
                  )}
                  options={{
                    ...chartOptions,
                    plugins: {
                      ...chartOptions.plugins,
                      tooltip: moneyTooltip
                    }
                  }}
                />
              </div>
            ) : <ChartEmpty />}
          </ChartPanel>
        </div>
      </section>

      <section className="gx-detail-section">
        <h4>Gameplay and merge analytics</h4>
        <div className="gx-chart-grid">
          <ChartPanel
            title="Moves versus merges"
            description="Activity recorded in each economy period"
          >
            {moveCounts.some(value => value !== null) || mergeCounts.some(value => value > 0) ? (
              <div className="gx-chart-canvas">
                <Bar data={activityData} options={chartOptions} />
              </div>
            ) : <ChartEmpty message="No period-linked move or merge activity is available." />}
          </ChartPanel>

          <ChartPanel
            title="Merge efficiency"
            description="Recorded merge-efficiency value by period"
          >
            {efficiencyValues.some(value => value !== null) ? (
              <div className="gx-chart-canvas">
                <Line
                  data={lineData('Merge efficiency', efficiencyValues, COLORS.green)}
                  options={chartOptions}
                />
              </div>
            ) : <ChartEmpty />}
          </ChartPanel>

          <ChartPanel
            title="Odd and even transitions"
            description="Recorded Collatz transitions per period"
          >
            {oddValues.some(value => value > 0) || evenValues.some(value => value > 0) ? (
              <div className="gx-chart-canvas">
                <Bar
                  data={transitionData}
                  options={{
                    ...chartOptions,
                    scales: {
                      ...chartOptions.scales,
                      x: { ...chartOptions.scales.x, stacked: true },
                      y: { ...chartOptions.scales.y, stacked: true }
                    }
                  }}
                />
              </div>
            ) : <ChartEmpty />}
          </ChartPanel>
        </div>
      </section>

      <section className="gx-detail-section">
        <section className="gx-section">
          <h4>Adaptive smoothing dynamics</h4>
          <p className="gx-muted">
            Live five-second refresh from recorded provably-fair periods.
            The smoothing factor adapts to merge efficiency and activity quality.
          </p>
          <div className="gx-chart-grid">
            <ChartPanel
              title="Smoothing factor over time"
              description={`Latest recorded factor: ${fmt(latestSmoothing, 6)} · Allowed range: 0.05–0.80`}
            >
              {smoothingPeriods.length ? (
                <div className="gx-smoothing-chart-canvas">
<Line
                  data={smoothingChartData}
                  options={{
                    ...chartOptions,
                    scales: {
                      ...chartOptions.scales,
                      y: {
                        ...(chartOptions.scales?.y || {}),
                        min: 0,
                        max: 1,
                        ticks: {
                          callback: value => `${Number(value) * 100}%`
                        },
                        title: {
                          display: true,
                          text: 'Smoothing factor (0–100%)',
                          color: COLORS.muted
                        }
                      }
                    }
                  }}
                />
                </div>
              ) : (
                <ChartEmpty emptyMessage="No smoothing period records yet." />
              )}
            </ChartPanel>
            <ChartPanel
              title="Smoothing vs merge efficiency"
              description="Compare adaptive smoothing with recorded merge efficiency per period."
            >
              {smoothingPeriods.length ? (
                <div className="gx-smoothing-chart-canvas">
<Line
                  data={smoothingEfficiencyData}
                  options={{
                    ...chartOptions,
                    scales: {
                      ...chartOptions.scales,
                      y: {
                        type: 'linear',
                        position: 'left',
                        min: 0,
                        max: 0.8,
                        title: {
                          display: true,
                          text: 'Smoothing factor',
                          color: COLORS.purple
                        }
                      },
                      y1: {
                        type: 'linear',
                        position: 'right',
                        min: 0,
                        max: 1,
                        grid: { drawOnChartArea: false },
                        title: {
                          display: true,
                          text: 'Merge efficiency',
                          color: COLORS.green
                        }
                      }
                    }
                  }}
                />
                </div>
              ) : (
                <ChartEmpty emptyMessage="No smoothing period records yet." />
              )}
            </ChartPanel>
          </div>
        </section>

        <h4>Provably-fair analytics</h4>
        {fairness ? (
          <>
            <div className="gx-detail-grid">
              <Metric label="Commitment status" value={fairness.status || '—'} />
              <Metric label="Selected position" value={fairness.trading_position || '—'} />
              <Metric label="Fairness periods" value={fairnessPeriods.length.toLocaleString()} />
              <Metric label="Client seed" value={fairness.client_seed || '—'} />
              <Metric label="Server seed hash" value={fairness.server_seed_hash || '—'} />
            </div>

            <div className="gx-chart-grid gx-chart-grid-single">
              <ChartPanel
                title="Recorded fairness outcomes"
                description="Distribution of stored outcomes; this is not an independent fairness verification"
              >
                {outcomeValues.length ? (
                  <div className="gx-doughnut-canvas">
                    <Doughnut
                      data={doughnutData}
                      options={{
                        responsive: true,
                        maintainAspectRatio: false,
                        plugins: chartOptions.plugins
                      }}
                    />
                  </div>
                ) : <ChartEmpty message="No fairness outcomes are recorded." />}
              </ChartPanel>
            </div>
          </>
        ) : (
          <p className="gx-empty-analytics">No provably-fair session record was found.</p>
        )}

        <p className="gx-audit-note">
          These visualizations display recorded database values. They do not independently
          verify the server seed, commitment, event digest, HMAC or game outcome.
        </p>
      </section>

      <section className="gx-detail-section">
        <h4>Raw records and audit details</h4>

        <RawTable
          title="Move event records"
          rows={moves}
          columns={[
            { label: 'Move', key: 'move_sequence' },
            { label: 'Merges', key: 'merge_count' },
            { label: 'Period', key: 'period_index' },
            { label: 'Recorded at', key: 'created_at' }
          ]}
          emptyMessage="No move-event records exist."
        />

        <RawTable
          title="Merge event records"
          rows={merges}
          columns={[
            { label: 'Merge', key: 'merge_sequence' },
            { label: 'Tile', key: 'merged_tile' },
            { label: 'Collatz seed', key: 'collatz_seed' },
            { label: 'Odd', key: 'odd_transitions' },
            { label: 'Even', key: 'even_transitions' },
            { label: 'Steps', key: 'collatz_steps' },
            { label: 'Period', key: 'period_index' }
          ]}
          emptyMessage="No merge-event records exist."
        />

        <RawTable
          title="Economy period records"
          rows={periods}
          columns={[
            { label: 'Period', key: 'period_index' },
            { label: 'Rate %', key: 'rate_percent' },
            { label: 'Balance before', key: 'balance_before' },
            { label: 'Balance after', key: 'balance_after' },
            { label: 'Odd', key: 'odd_transitions' },
            { label: 'Even', key: 'even_transitions' },
            { label: 'Steps', key: 'collatz_steps' },
            { label: 'Smoothing', key: 'smoothing_factor' },
            { label: 'Moves', key: 'move_count' },
            { label: 'Merge efficiency', key: 'merge_efficiency' }
          ]}
          emptyMessage="No economy periods are recorded."
        />

        <RawTable
          title="Fairness period audit records"
          rows={fairnessPeriods}
          columns={[
            { label: 'Period', key: 'period_index' },
            { label: 'Nonce', key: 'nonce' },
            { label: 'Risk %', key: 'risk_percent' },
            { label: 'Outcome', key: 'outcome' },
            { label: 'Position', key: 'player_position' },
            { label: 'Random byte', key: 'random_byte' },
            { label: 'Events', key: 'event_count' },
            { label: 'Rate %', key: 'rate_percent' },
            { label: 'Event digest', key: 'event_digest', full: true },
            { label: 'HMAC digest', key: 'hmac_digest', full: true }
          ]}
          emptyMessage="No fairness period records exist."
        />
      </section>
    </div>
  )
}
