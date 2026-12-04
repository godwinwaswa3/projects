import { useCallback, useEffect, useState } from 'react'

const wallets = ['demo', 'real']

function amount(value, suffix = '') {
  const n = Number(value)
  return Number.isFinite(n)
    ? `${n.toLocaleString(undefined, {
        minimumFractionDigits: 2,
        maximumFractionDigits: 8
      })}${suffix}`
    : '—'
}

export default function DrnReservePanel() {
  const [data, setData] = useState({})
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    setError('')

    try {
      const results = await Promise.all(wallets.map(async walletType => {
        const response = await fetch(
          `/api/game-explorer/network/economy?walletType=${walletType}`,
          { credentials: 'include' }
        )
        const json = await response.json()

        if (!response.ok || !json.success) {
          throw new Error(json.message || `Could not load ${walletType} reserve`)
        }

        return [walletType, json.network?.drnHouseReserve || null]
      }))

      setData(Object.fromEntries(results))
    } catch (err) {
      setError(err.message || 'Unable to load DRN reserve data.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    load()
  }, [load])

  return (
    <section className="drn-reserve-panel">
      <div className="drn-reserve-heading">
        <div>
          <h3>DRN House Reserve</h3>
          <p>House-owned DRN collateral · Separate wallet accounting</p>
        </div>
        <button type="button" onClick={load} disabled={loading}>
          {loading ? 'Loading…' : 'Refresh'}
        </button>
      </div>

      {error && <p className="drn-reserve-error">{error}</p>}

      <div className="drn-reserve-wallets">
        {wallets.map(walletType => {
          const reserve = data[walletType]

          return (
            <article className="drn-reserve-wallet" key={walletType}>
              <h4>{walletType === 'demo' ? 'Demo reserve' : 'Real reserve'}</h4>

              {loading && !reserve ? (
                <p>Loading reserve…</p>
              ) : (
                <>
                  <div className="drn-reserve-metric">
                    <span>Total DRN</span>
                    <strong>{amount(reserve?.balanceDrn)}</strong>
                  </div>
                  <div className="drn-reserve-metric">
                    <span>Reserved DRN</span>
                    <strong>{amount(reserve?.reservedDrn)}</strong>
                  </div>
                  <div className="drn-reserve-metric">
                    <span>Available DRN</span>
                    <strong>{amount(reserve?.availableDrn)}</strong>
                  </div>
                  <div className="drn-reserve-status">
                    <span>KES valuation</span>
                    <strong>Not yet validated</strong>
                  </div>
                </>
              )}
            </article>
          )
        })}
      </div>

      <p className="drn-reserve-footnote">
        Market-pool DRN is excluded. These figures show only DRN held by the
        house reserve; they do not represent a guarantee of payout coverage.
      </p>
    </section>
  )
}
