from pathlib import Path
from datetime import datetime
import shutil

p = Path("client/src/App.jsx")
s = p.read_text()

changes = [
(
"  const [tradingPosition, setTradingPosition] = useState('odd')",
"  const [tradingPosition, setTradingPosition] = useState('odd')\n  const [riskPercent, setRiskPercent] = useState(12)",
"risk state"
),
(
"const createGameSession = useCallback((initialAmount, walletId, position, commitmentId, clientSeed) => {",
"const createGameSession = useCallback((initialAmount, walletId, position, commitmentId, clientSeed, selectedRisk = 12) => {",
"session creator"
),
(
"    initialAmount, walletId, position, commitmentId, clientSeed\n  ).then(response => {",
"    initialAmount, walletId, position, commitmentId, clientSeed, selectedRisk\n  ).then(response => {",
"send risk to API"
),
(
"        fairness.commitmentId,\n        fairness.clientSeed\n      )",
"        fairness.commitmentId,\n        fairness.clientSeed,\n        riskPercent\n      )",
"pass selected risk"
),
(
"    setTradingPosition(result.session.tradingPosition || 'odd')",
"    setTradingPosition(result.session.tradingPosition || 'odd')\n    setRiskPercent(Number(result.session.riskPercent || 12))",
"restore saved risk"
)
]

updated = s
for old, new, label in changes:
    count = updated.count(old)
    if count != 1:
        raise SystemExit(f"STOP: {label}: expected 1 match, found {count}. App.jsx unchanged.")
    updated = updated.replace(old, new, 1)

marker = "          <CollatzRateVisualizer />"
if updated.count(marker) != 1:
    raise SystemExit("STOP: Collatz insertion point not unique. App.jsx unchanged.")

ui = """
          <section className="risk-calculator" style={{
            margin: '16px 0',
            padding: '16px',
            border: '1px solid var(--border-color, #555)',
            borderRadius: '12px'
          }}>
            <div style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center'
            }}>
              <label htmlFor="investment-risk">
                <strong>RISK PER 5-SECOND PERIOD</strong>
              </label>
              <strong style={{fontSize: '1.4rem'}}>{riskPercent}%</strong>
            </div>

            <input
              id="investment-risk"
              type="range"
              min="1"
              max="100"
              step="1"
              value={riskPercent}
              onChange={event => setRiskPercent(Number(event.target.value))}
              disabled={investmentLoading}
              style={{width: '100%', margin: '16px 0'}}
            />

            <div style={{
              display: 'flex',
              justifyContent: 'space-between',
              fontSize: '0.8rem'
            }}>
              <span>1% — Lower risk</span>
              <span>100% — Maximum risk</span>
            </div>

            <div style={{
              display: 'grid',
              gridTemplateColumns: '1fr 1fr',
              gap: '12px',
              marginTop: '16px'
            }}>
              <div>
                <small>Amount exposed per period</small>
                <strong style={{display: 'block'}}>
                  {investmentCurrency} {(Math.max(0, Number(investmentAmount) || 0) * riskPercent / 100).toFixed(2)}
                </strong>
              </div>
              <div>
                <small>Remaining amount</small>
                <strong style={{display: 'block'}}>
                  {investmentCurrency} {(Math.max(0, Number(investmentAmount) || 0) * (100 - riskPercent) / 100).toFixed(2)}
                </strong>
              </div>
            </div>

            <p className="account-description">
              Risk applies to the remaining invested balance each active
              period. At 100%, one losing period can wipe out that balance.
              Figures update from your investment amount.
            </p>
          </section>
"""

updated = updated.replace(marker, ui + marker, 1)

backup = p.with_name(
    p.name + ".risk-ui-backup-" + datetime.now().strftime("%Y%m%d_%H%M%S")
)
shutil.copy2(p, backup)
p.write_text(updated)

print("PATCHED client/src/App.jsx")
print("BACKUP:", backup)

api = Path("client/src/api/api.js").read_text()
if api.count("riskPercent = 12") != 2:
    print("WARNING: Check API helper signatures.")
else:
    print("API helper signatures verified.")

print("RISK INTERFACE PATCH COMPLETE")
