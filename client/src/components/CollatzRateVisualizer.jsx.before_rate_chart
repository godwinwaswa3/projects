import { useEffect, useState } from 'react'
import { getCollatzRateState } from '../api/api'

const panelStyle = {
  marginTop: '16px',
  padding: '16px',
  borderRadius: '12px',
  background: 'rgba(100, 116, 139, 0.10)',
  textAlign: 'left'
}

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

  if (!sessionId) {
    return (
      <div style={panelStyle}>
        <strong>COLLATZ RATE ENGINE</strong>
        <p>Server-generated Collatz rates activate when your economy session starts.</p>
      </div>
    )
  }

  const periods = Array.isArray(state?.periods) ? state.periods : []

  return (
    <section style={panelStyle}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: '12px' }}>
        <strong>LIVE COLLATZ ECONOMY</strong>
        <span style={{ fontSize: '12px', opacity: 0.75 }}>
          {loading ? 'Updating…' : 'Server synced'}
        </span>
      </div>

      {error && <p className="account-error" role="alert">{error}</p>}

      <div style={{
        display: 'grid',
        gridTemplateColumns: '1fr 1fr',
        gap: '12px',
        margin: '16px 0'
      }}>
        <div>
          <small>COMPOUNDED BALANCE</small>
          <div style={{ fontSize: '20px', fontWeight: 700 }}>
            {state ? number(state.balance) : 'Loading…'}
          </div>
        </div>
        <div>
          <small>CURRENT RATE</small>
          <div style={{ fontSize: '20px', fontWeight: 700 }}>
            {state ? `${number(state.currentRate)}%` : '—'}
          </div>
        </div>
        <div>
          <small>ELAPSED</small>
          <div>{state ? `${Math.floor(Number(state.elapsedSeconds || 0))} sec` : '—'}</div>
        </div>
        <div>
          <small>COMPLETED PERIODS</small>
          <div>{periods.length}</div>
        </div>
      </div>

      <strong>RATE HISTORY</strong>
      {periods.length === 0 ? (
        <p>Waiting for the first 5-second Collatz period…</p>
      ) : (
        <div style={{ maxHeight: '190px', overflowY: 'auto', marginTop: '8px' }}>
          {[...periods].reverse().slice(0, 12).map(period => (
            <div
              key={period.periodIndex}
              style={{
                display: 'grid',
                gridTemplateColumns: '0.6fr 1fr 0.8fr 1fr',
                gap: '6px',
                padding: '8px 0',
                borderBottom: '1px solid rgba(128,128,128,0.2)',
                fontSize: '12px'
              }}
            >
              <span>#{period.periodIndex}</span>
              <span>{period.seed}</span>
              <span>{number(period.ratePercent)}%</span>
              <span>{number(period.balanceAfter)}</span>
            </div>
          ))}
          <div style={{ opacity: 0.65, fontSize: '11px', marginTop: '6px' }}>
            Period · Seed · Rate · Resulting balance
          </div>
        </div>
      )}

      <p style={{ fontSize: '11px', opacity: 0.65, marginBottom: 0 }}>
        Rates and balances are retrieved from persisted server records.
      </p>
    </section>
  )
}
