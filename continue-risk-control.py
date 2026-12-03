from pathlib import Path
import shutil
from datetime import datetime

stamp = datetime.now().strftime("%Y%m%d_%H%M%S")
root = Path.cwd()

def apply(path_text, changes):
    path = root / path_text
    if not path.exists():
        raise SystemExit(f"STOP: missing {path_text}")

    original = path.read_text()
    updated = original

    for old, new, label in changes:
        count = updated.count(old)
        if count != 1:
            raise SystemExit(
                f"STOP: {path_text}: {label}: expected 1 match, found {count}. "
                "This file has not been changed."
            )
        updated = updated.replace(old, new, 1)

    backup = path.with_name(path.name + ".risk-backup-" + stamp)
    shutil.copy2(path, backup)
    path.write_text(updated)
    print(f"PATCHED {path_text}")
    print(f"BACKUP  {backup.name}")

# Backend routes
apply("src/routes/credits.js", [
    (
        """         e.compound_seconds,
         e.plot_interval_seconds
       FROM game_sessions g""",
        """         e.compound_seconds,
         e.plot_interval_seconds,
         e.collatz_max_rate AS risk_percent
       FROM game_sessions g""",
        "load risk when restoring active session"
    ),
    (
        """        tradingPosition: existing.trading_position,
        economySessionId: Number(existing.economy_session_id),""",
        """        tradingPosition: existing.trading_position,
        riskPercent: Number(existing.risk_percent || 12),
        economySessionId: Number(existing.economy_session_id),""",
        "restored session response"
    ),
    (
        """            plotIntervalSeconds: Number(existing.plot_interval_seconds),
            durationSeconds: Number(existing.duration_seconds || 0)""",
        """            plotIntervalSeconds: Number(existing.plot_interval_seconds),
            durationSeconds: Number(existing.duration_seconds || 0),
            riskPercent: Number(existing.risk_percent || 12)""",
        "restored session config"
    ),
    (
        """    // 4. Validate the requested wallet allocation.
    const initialAmount = String(req.body?.initialAmount ?? '').trim();""",
        """    const riskPercent = Number(req.body?.riskPercent ?? 12);

    if (!Number.isInteger(riskPercent) || riskPercent < 1 || riskPercent > 100) {
      await conn.rollback();
      return res.status(400).json({
        success: false,
        message: 'Risk must be a whole number between 1 and 100.'
      });
    }

    // 4. Validate the requested wallet allocation.
    const initialAmount = String(req.body?.initialAmount ?? '').trim();""",
        "validate risk percentage"
    ),
    (
        """         0.50000000,
         12.00000000,
         0.30000000,""",
        """         0.50000000,
         ?,
         0.30000000,""",
        "store selected risk in economy session"
    ),
    (
        """        purchasedGasAmount,
        gasAmount
      ]
    );""",
        """        purchasedGasAmount,
        gasAmount,
        riskPercent
      ]
    );""",
        "bind selected risk to economy session insert"
    ),
    (
        """      economySessionId,
      gasPurchased: purchasedGasAmount,""",
        """      economySessionId,
      riskPercent,
      gasPurchased: purchasedGasAmount,""",
        "include risk in new session response"
    ),
    (
        """          plotIntervalSeconds,
          durationSeconds: gasAmount
        }""",
        """          plotIntervalSeconds,
          durationSeconds: gasAmount,
          riskPercent
        }""",
        "include risk in new session config"
    ),
    (
        """         g.game_over AS gameOver
       FROM game_sessions g""",
        """         g.game_over AS gameOver,
         e.collatz_max_rate AS riskPercent
       FROM game_sessions g""",
        "load risk in current session endpoint"
    ),
    (
        """        tradingPosition: sessions[0].tradingPosition,
        economySessionId: sessions[0].economySessionId,""",
        """        tradingPosition: sessions[0].tradingPosition,
        riskPercent: Number(sessions[0].riskPercent || 12),
        economySessionId: sessions[0].economySessionId,""",
        "return risk in current session endpoint"
    )
])

# Frontend API helpers
apply("client/src/api/api.js", [
    (
        """  commitmentId,
  clientSeed
) {""",
        """  commitmentId,
  clientSeed,
  riskPercent = 12
) {""",
        "add risk argument to API helper"
    ),
    (
        """      commitmentId,
      clientSeed
    })""",
        """      commitmentId,
      clientSeed,
      riskPercent
    })""",
        "send risk in API request"
    )
])

# App UI and state
apply("client/src/App.jsx", [
    (
        """  const [tradingPosition, setTradingPosition] = useState('odd')
  const [investmentWalletBalance,""",
        """  const [tradingPosition, setTradingPosition] = useState('odd')
  const [riskPercent, setRiskPercent] = useState(12)
  const [investmentWalletBalance,""",
        "risk slider state"
    ),
    (
        """const createGameSession = useCallback((initialAmount, walletId, position, commitmentId, clientSeed) => {""",
        """const createGameSession = useCallback((initialAmount, walletId, position, commitmentId, clientSeed, selectedRisk) => {""",
        "accept selected risk in session callback"
    ),
    (
        """    initialAmount, walletId, position, commitmentId, clientSeed
  ).then(response => {""",
        """    initialAmount, walletId, position, commitmentId, clientSeed, selectedRisk
  ).then(response => {""",
        "pass selected risk to API"
    ),
    (
        """        fairness.commitmentId,
        fairness.clientSeed
      )""",
        """        fairness.commitmentId,
        fairness.clientSeed,
        riskPercent
      )""",
        "submit selected risk"
    ),
    (
        """    setTradingPosition(result.session.tradingPosition || 'odd')

    // Resuming an existing game""",
        """    setTradingPosition(result.session.tradingPosition || 'odd')
    setRiskPercent(Number(result.session.riskPercent || 12))

    // Resuming an existing game""",
        "restore saved risk setting"
    ),
    (
        """              EVEN — benefit when even transitions dominate
            </label>
          </fieldset>""",
        """              EVEN — benefit when even transitions dominate
            </label>
          </fieldset>

          <div className="risk-control">
            <label htmlFor="investment-risk">
              RISK: <strong>{riskPercent}%</strong>
            </label>
            <input
              id="investment-risk"
              type="range"
              min="1"
              max="100"
              step="1"
              value={riskPercent}
              onChange={event => setRiskPercent(Number(event.target.value))}
              disabled={investmentLoading}
            />
            <p className="account-description">
              Higher risk increases both gains and losses. At 100%, an adverse
              period can wipe out the remaining invested balance.
            </p>
          </div>""",
        "insert risk slider into investment modal"
    )
])

# Database migration
migration = root / "migrations/005_user_selectable_risk.sql"
if migration.exists():
    raise SystemExit(
        "STOP: migrations/005_user_selectable_risk.sql already exists. "
        "Inspect it before proceeding."
    )

migration.write_text(
    "ALTER TABLE provably_fair_periods\n"
    "  ADD COLUMN risk_percent DECIMAL(5,2) NOT NULL DEFAULT 12.00\n"
    "  AFTER player_position;\n"
)
print(f"CREATED {migration}")
print("CONTINUATION PATCH COMPLETE")
