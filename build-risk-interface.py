from pathlib import Path
from datetime import datetime
import shutil

def patch_file(path, changes):
    p = Path(path)
    original = p.read_text()
    updated = original

    for old, new, label, expected in changes:
        count = updated.count(old)
        if count != expected:
            raise SystemExit(
                f"STOP: {path}: {label}: expected {expected} match(es), found {count}. "
                "This file has NOT been changed."
            )
        updated = updated.replace(old, new)

    if updated == original:
        print(f"UNCHANGED {path}")
        return

    backup = p.with_name(
        p.name + ".risk-ui-backup-" + datetime.now().strftime("%Y%m%d_%H%M%S")
    )
    shutil.copy2(p, backup)
    p.write_text(updated)
    print(f"PATCHED {path}")
    print(f"BACKUP  {backup}")

# Both API helpers must carry the selected risk percentage.
patch_file("client/src/api/api.js", [
    (
        """  commitmentId,
  clientSeed
) {""",
        """  commitmentId,
  clientSeed,
  riskPercent = 12
) {""",
        "add risk argument to both API helpers",
        2
    ),
    (
        """      commitmentId,
      clientSeed
    })""",
        """      commitmentId,
      clientSeed,
      riskPercent
    })""",
        "send risk percentage in both API requests",
        2
    )
])

# Build the live risk calculator in the investment modal.
app_changes = [
    (
        """const [tradingPosition, setTradingPosition] = useState('odd')""",
        """const [tradingPosition, setTradingPosition] = useState('odd')
const [riskPercent, setRiskPercent] = useState(12)""",
        "add risk percentage state",
        1
    ),
    (
        """const createGameSession = useCallback((initialAmount, walletId, position, commitmentId, clientSeed) => {""",
        """const createGameSession = useCallback((initialAmount, walletId, position, commitmentId, clientSeed, selectedRisk = 12) => {""",
        "accept selected risk in session creator",
        1
    ),
    (
        """    initialAmount, walletId, position, commitmentId, clientSeed
  ).then""",
        """    initialAmount, walletId, position, commitmentId, clientSeed, selectedRisk
  ).then""",
        "send selected risk to session API",
        1
    ),
    (
        """createGameSession(amount, investmentWalletId, tradingPosition, fairness.commitmentId, fairness.clientSeed)""",
        """createGameSession(amount, investmentWalletId, tradingPosition, fairness.commitmentId, fairness.clientSeed, riskPercent)""",
        "pass risk when starting the game",
        1
    ),
    (
        """setTradingPosition(result.session.tradingPosition || 'odd')""",
        """setTradingPosition(result.session.tradingPosition || 'odd')
          setRiskPercent(Number(result.session.riskPercent || 12))""",
        "restore saved session risk",
        1
    )
]

patch_file("client/src/App.jsx", app_changes)

# Insert the calculator immediately before the provably-fair panel in the investment modal.
p = Path("client/src/App.jsx")
source = p.read_text()
marker = "<ProvablyFairPanel"
if source.count(marker) != 1:
    raise SystemExit(
        f"STOP: expected one {marker} insertion point in App.jsx, found {source.count(marker)}. "
        "No additional UI changes made."
    )

risk_ui = """<div className="risk-control" style={{
  margin: '18px 0',
  padding: '16px',
  border: '1px solid var(--border-color, #444)',
  borderRadius: '12px'
}}>
  <div style={{
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: '12px'
  }}>
    <label htmlFor="investment-risk"><strong>RISK PER PERIOD</strong></label>
    <strong style={{fontSize: '1.25rem'}}>{riskPercent}%</strong>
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
    style={{width: '100%', margin: '14px 0'}}
  />

  <div style={{
    display: 'grid',
    gridTemplateColumns: '1fr 1fr',
    gap: '10px'
  }}>
    <div>
      <small>Potential gain this period</small>
      <div><strong>+{(Math.max(0, Number(investmentAmount) || 0) * riskPercent / 100).toFixed(2)}</strong></div>
    </div>
    <div>
      <small>Potential loss this period</small>
      <div><strong>-{(Math.max(0, Number(investmentAmount) || 0) * riskPercent / 100).toFixed(2)}</strong></div>
    </div>
  </div>

  <p className="account-description" style={{marginBottom: 0}}>
    These estimates use your starting investment. Each later period calculates
    the same percentage from the remaining balance. At 100%, one losing period
    can reduce the invested balance to zero. Risk is fixed for the session.
  </p>
</div>

"""

source = source.replace(marker, risk_ui + marker, 1)
backup = p.with_name(
    p.name + ".risk-ui-insert-backup-" + datetime.now().strftime("%Y%m%d_%H%M%S")
)
shutil.copy2(p, backup)
p.write_text(source)
print("PATCHED investment risk calculator UI")
print(f"BACKUP  {backup}")

# Create the database migration if it does not already exist.
migration = Path("migrations/005_user_selectable_risk.sql")
migration.parent.mkdir(parents=True, exist_ok=True)
if migration.exists():
    print(f"EXISTS   {migration} (left unchanged)")
else:
    migration.write_text("""ALTER TABLE provably_fair_periods
  ADD COLUMN risk_percent DECIMAL(5,2) NOT NULL DEFAULT 12.00
  AFTER player_position;
""")
    print(f"CREATED  {migration}")

print("RISK INTERFACE PATCH COMPLETE")
