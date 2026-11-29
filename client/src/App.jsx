import { useCallback, useEffect, useRef, useState } from 'react'
import AccountModal from './components/AccountModal'
import CreditWallet from './components/CreditWallet'
import EconomyPanel from './components/EconomyPanel'
import {
  getAuthToken,
  getCurrentAccount,
  saveAuthSession,
  clearAuthSession,
  getCredits,
  claimMilestone,
    startGameSession,
  getCurrentGameSession,
  claimScoreBonus,
  claimScoreGas,
  saveGameState
} from './api/api'

import './App.css'

const SIZE = 4

function createEmptyBoard() {
  return Array.from({ length: SIZE }, () => Array(SIZE).fill(0))
}

function spawnTile(board) {
  const next = board.map(row => [...row])
  const empty = []

  next.forEach((row, r) => {
    row.forEach((value, c) => {
      if (value === 0) empty.push([r, c])
    })
  })

  if (!empty.length) return next

  const [r, c] = empty[Math.floor(Math.random() * empty.length)]
  next[r][c] = Math.random() < 0.9 ? 2 : 4

  return next
}

function newGameBoard() {
  return spawnTile(spawnTile(createEmptyBoard()))
}

function getLineCoordinates(direction, index) {
  return Array.from({ length: SIZE }, (_, position) => {
    if (direction === 'left') return [index, position]
    if (direction === 'right') return [index, SIZE - 1 - position]
    if (direction === 'up') return [position, index]
    return [SIZE - 1 - position, index]
  })
}

function moveBoard(board, direction) {
  const next = createEmptyBoard()
let gained = 0
const mergedTiles = []
  
  for (let i = 0; i < SIZE; i++) {
    const coordinates = getLineCoordinates(direction, i)

    const values = coordinates
      .map(([r, c]) => board[r][c])
      .filter(value => value !== 0)

    const merged = []

    for (let j = 0; j < values.length; j++) {
      if (values[j] === values[j + 1]) {
        const doubled = values[j] * 2

merged.push(doubled)
mergedTiles.push(doubled)
gained += doubled

j++
      } else {
        merged.push(values[j])
      }
    }

    coordinates.forEach(([r, c], position) => {
      next[r][c] = merged[position] || 0
    })
  }

  const changed = next.some((row, r) =>
    row.some((value, c) => value !== board[r][c])
  )

return {
  board: changed ? spawnTile(next) : board,
  gained,
  changed,
  mergedTiles
}}

function canMove(board) {
  for (let r = 0; r < SIZE; r++) {
    for (let c = 0; c < SIZE; c++) {
      if (board[r][c] === 0) return true

      if (c < SIZE - 1 && board[r][c] === board[r][c + 1]) {
        return true
      }

      if (r < SIZE - 1 && board[r][c] === board[r + 1][c]) {
        return true
      }
    }
  }

  return false
}

function App() {
  const [board, setBoard] = useState(newGameBoard)
  const [score, setScore] = useState(0)
  const [milestoneQueue, setMilestoneQueue] = useState([])
const [rewardMessage, setRewardMessage] = useState('')
const [finalizationAttempt, setFinalizationAttempt] = useState(0)
  
const [credits, setCredits] = useState(null)
const [creditsLoading, setCreditsLoading] = useState(true)
const [creditsError, setCreditsError] = useState('')

const [account, setAccount] = useState(null)
const [accountModalOpen, setAccountModalOpen] = useState(false)
const [authReady, setAuthReady] = useState(false)
  
  const [best, setBest] = useState(() => {
    try {
      return Number(localStorage.getItem('drissnow-best')) || 0
    } catch {
      return 0
    }
  })
  const [gameOver, setGameOver] = useState(false)
  const [won, setWon] = useState(false)
  const [gameSessionReady, setGameSessionReady] = useState(false)

  const sessionPromiseRef = useRef(null)
const scoreClaimedRef = useRef(false)
const boardRef = useRef(board)
const scoreRef = useRef(0)
const gasQueueRef = useRef(Promise.resolve())
const stateQueueRef = useRef(Promise.resolve())
const finalizationPromiseRef = useRef(Promise.resolve(null))
const startingGameRef = useRef(false)
const gameInitializationPromiseRef = useRef(null)
  
  const [touchStart, setTouchStart] = useState(null)

const createGameSession = useCallback(() => {
  const promise = startGameSession().then(response => {
    if (!response.sessionId) {
      throw new Error('Server did not return a game session ID')
    }

    return response
  })

  sessionPromiseRef.current = promise

  return promise
}, [])
  
const startNewGame = useCallback(async () => {
  if (startingGameRef.current) return

  startingGameRef.current = true

  try {
    const previousSessionPromise = sessionPromiseRef.current

    // Never reset an unfinished game.
    if (previousSessionPromise && !gameOver) {
      setRewardMessage(
        'Finish the current game before starting another.'
      )
      return
    }

    // A completed game must be rewarded before a new session starts.
    if (previousSessionPromise && gameOver) {
      if (!scoreClaimedRef.current) {
        throw new Error(
          'Final score submission has not started yet. Please try again.'
        )
      }

      const finalization = await finalizationPromiseRef.current

      if (!finalization || !finalization.success) {
        throw new Error(
          'The previous game was not finalized. Please retry before starting another.'
        )
      }

      await Promise.all([
        gasQueueRef.current,
        stateQueueRef.current
      ])
    }

    // Do not allow moves until the new session and initial board are saved.
    setGameSessionReady(false)

    // The backend now has permission to create a new session.
    const nextSessionPromise = createGameSession()
    const nextSession = await nextSessionPromise

    const nextBoard = newGameBoard()

    boardRef.current = nextBoard
    scoreRef.current = 0
    sessionPromiseRef.current = nextSessionPromise

    scoreClaimedRef.current = false
    gasQueueRef.current = Promise.resolve()

    setBoard(nextBoard)
    setScore(0)
    setGameOver(false)
    setWon(false)
    setRewardMessage('')
    setMilestoneQueue([])

    // Persist the initial board immediately.
    stateQueueRef.current = saveGameState(
      nextSession.sessionId,
      nextBoard,
      0,
      false,
      false
    )

    await stateQueueRef.current
    setGameSessionReady(true)

  } catch (error) {
    console.error('New game start error:', error)

    setRewardMessage(
      error.message || 'Could not start a new game.'
    )

  } finally {
    startingGameRef.current = false
  }
}, [createGameSession, gameOver])

  useEffect(() => {
  if (!authReady) return

  let cancelled = false
  startingGameRef.current = true
  setGameSessionReady(false)

  let initializationPromise = gameInitializationPromiseRef.current

  if (!initializationPromise) {
    initializationPromise = (async () => {
      const response = await getCurrentGameSession()

      if (response.session) {
        const session = response.session

        const hasValidBoard =
          Array.isArray(session.board) &&
          session.board.length === 4 &&
          session.board.every(row =>
            Array.isArray(row) &&
            row.length === 4 &&
            row.every(value =>
              Number.isInteger(value) && value >= 0
            )
          )

        const restoredBoard = hasValidBoard
          ? session.board
          : newGameBoard()

        const restoredScore = Math.max(
          0,
          Number(session.score || 0)
        )

        const restoredWon = Boolean(session.won)
        const restoredGameOver = Boolean(session.gameOver)

        sessionPromiseRef.current = Promise.resolve(session)

        if (!hasValidBoard) {
          stateQueueRef.current = saveGameState(
            session.sessionId,
            restoredBoard,
            restoredScore,
            restoredWon,
            restoredGameOver
          )
          await stateQueueRef.current
        }

        return {
          session,
          board: restoredBoard,
          score: restoredScore,
          won: restoredWon,
          gameOver: restoredGameOver,
          isNew: false
        }
      }

      // Create and persist one new session.
      sessionPromiseRef.current = null

      const newSessionPromise = createGameSession()
      const newSession = await newSessionPromise
      const initialBoard = newGameBoard()

      sessionPromiseRef.current = newSessionPromise

      stateQueueRef.current = saveGameState(
        newSession.sessionId,
        initialBoard,
        0,
        false,
        false
      )

      await stateQueueRef.current

      return {
        session: newSession,
        board: initialBoard,
        score: 0,
        won: false,
        gameOver: false,
        isNew: true
      }
    })()

    gameInitializationPromiseRef.current = initializationPromise

    initializationPromise.then(
      () => {
        if (gameInitializationPromiseRef.current === initializationPromise) {
          gameInitializationPromiseRef.current = null
        }
      },
      () => {
        if (gameInitializationPromiseRef.current === initializationPromise) {
          gameInitializationPromiseRef.current = null
        }
      }
    )
  }

  initializationPromise.then(result => {
    if (cancelled) return

    boardRef.current = result.board
    scoreRef.current = result.score

    setBoard(result.board)
    setScore(result.score)
    setWon(result.won)
    setGameOver(result.gameOver)

    if (result.isNew) {
      scoreClaimedRef.current = false
      gasQueueRef.current = Promise.resolve()
      setRewardMessage('')
      setMilestoneQueue([])

      console.log(
        'New game session automatically initialized:',
        result.session.sessionId
      )
    } else {
      console.log(
        'Existing game session restored:',
        result.session.sessionId
      )
    }

    setGameSessionReady(true)
  }).catch(error => {
    console.error('Game session initialization error:', error)

    if (!cancelled) {
      sessionPromiseRef.current = null
      setGameSessionReady(false)
      setRewardMessage(
        error.message || 'Could not initialize game session. Please sign in and retry.'
      )
    }
  }).finally(() => {
    if (!cancelled) {
      startingGameRef.current = false
    }
  })

  return () => {
    cancelled = true
  }
}, [authReady, account?.playerId, createGameSession])

  const loadCredits = useCallback(async () => {
  setCreditsLoading(true)
  setCreditsError('')

  try {
    const data = await getCredits()
    setCredits(Number(data.credits) || 0)
  } catch (error) {
    setCreditsError(error.message || 'Unable to load credits')
  } finally {
    setCreditsLoading(false)
  }
}, [])

// =====================================================
// CLAIM SCORE REWARD WHEN GAME ENDS
// =====================================================

useEffect(() => {
  if (!gameOver || scoreClaimedRef.current) return

  // Prevent multiple simultaneous finalization attempts.
  scoreClaimedRef.current = true

  let retryTimer = null

  async function submitFinalScore() {
    try {
      if (!sessionPromiseRef.current) {
        throw new Error(
          'No active game session. Please start a new game first.'
        )
      }

      const session = await sessionPromiseRef.current

      // Wait for queued requests. A failed incremental gas request
      // must not prevent final cumulative gas reconciliation.
      await Promise.all([
        gasQueueRef.current.catch(error => {
          console.warn('An incremental gas request failed:', error)
        }),
        stateQueueRef.current
      ])

      // Reconcile every score milestone before claiming the bonus.
      const gasResponse = await claimScoreGas(
        score,
        session.sessionId
      )

      if (!gasResponse || !gasResponse.success) {
        throw new Error('Final score gas recovery was unsuccessful.')
      }

      // Claim the credit bonus only after gas recovery succeeds.
      const response = await claimScoreBonus(
        score,
        session.sessionId
      )

      if (!response || !response.success) {
        throw new Error('Score reward submission was unsuccessful.')
      }

      setCredits(Number(response.credits))

      if (response.bonus > 0) {
        setRewardMessage(
          `🏆 Game completed! +${response.bonus} Peanut Credits`
        )
      } else {
        setRewardMessage(
          'Game completed! Keep playing to earn Peanut Credits.'
        )
      }

      return response

    } catch (error) {
      console.error('Score finalization error:', error)

      // Release the guard so the operation can be retried.
      scoreClaimedRef.current = false

      setRewardMessage(
        `Recovering game rewards. Retry scheduled. (${error.message || 'Unknown error'})`
      )

      // Retry automatically after five seconds.
      retryTimer = setTimeout(() => {
        setFinalizationAttempt(previous => previous + 1)
      }, 5000)

      throw error
    }
  }

  const finalization = submitFinalScore()

  finalizationPromiseRef.current = finalization

  // Prevent an unhandled rejection while preserving it for startNewGame.
  finalization.catch(() => {})

  return () => {
    if (retryTimer) clearTimeout(retryTimer)
  }
}, [gameOver, score, createGameSession, finalizationAttempt])
  
  useEffect(() => {
  async function restoreAccount() {
    const token = getAuthToken()

    if (!token) {
      setAuthReady(true)
      return
    }

    try {
      const response = await getCurrentAccount()

      if (
        response.account &&
        response.account.playerId
      ) {
        saveAuthSession({
          token,
          user: response.account
        })

        setAccount(response.account)
      } else {
        clearAuthSession()
      }
    } catch {
      clearAuthSession()
      setAccount(null)
    } finally {
      setAuthReady(true)
    }
  }

  restoreAccount()
}, [])

useEffect(() => {
  if (authReady) {
    loadCredits()
  }
}, [authReady, account?.playerId, loadCredits])

  useEffect(() => {
  if (!milestoneQueue.length) return

  const queue = [...milestoneQueue]

  setMilestoneQueue([])

  async function processMilestones() {
    for (const value of queue) {
      try {
        const response = await claimMilestone(value)

        if (response.firstTime && response.bonus > 0) {
          setRewardMessage(
            `🎉 Tile ${value}! +${response.bonus} Peanut Credits`
          )

          if (response.credits !== undefined) {
            setCredits(Number(response.credits))
          } else {
            await loadCredits()
          }
        }
      } catch (error) {
        console.error(
          `Milestone ${value} reward error:`,
          error
        )
      }
    }
  }

  processMilestones()
}, [milestoneQueue, loadCredits])
  
  const move = useCallback((direction) => {
    if (gameOver || !gameSessionReady) return

    const result = moveBoard(boardRef.current, direction)

    if (!result.changed) return

    boardRef.current = result.board
    setBoard(result.board)

    if (result.mergedTiles.length > 0) {
      const qualifyingTiles = result.mergedTiles.filter(value =>
        [16, 32, 64, 128, 256, 512, 1024, 2048].includes(value)
      )

      if (qualifyingTiles.length > 0) {
        setMilestoneQueue(previous => [
          ...previous,
          ...qualifyingTiles
        ])
      }
    }

    const updatedScore = scoreRef.current + result.gained

    scoreRef.current = updatedScore
    setScore(updatedScore)

    setBest(oldBest => {
      const nextBest = Math.max(oldBest, updatedScore)

      try {
        localStorage.setItem('drissnow-best', String(nextBest))
      } catch {
        // Continue playing if browser storage is unavailable.
      }

      return nextBest
    })

    const updatedWon =
      won || result.board.some(row => row.includes(2048))

    const updatedGameOver = !canMove(result.board)

    if (updatedWon) setWon(true)
    if (updatedGameOver) setGameOver(true)

    // Save every successful move in order.
    if (sessionPromiseRef.current) {
      const gameSessionPromise = sessionPromiseRef.current

      const queuedSave = stateQueueRef.current
        .catch(() => {})
        .then(async () => {
          const session = await gameSessionPromise

          return saveGameState(
            session.sessionId,
            result.board,
            updatedScore,
            updatedWon,
            updatedGameOver
          )
        })

      stateQueueRef.current = queuedSave
    }

    // Queue cumulative score-to-gas requests sequentially.
    if (result.gained > 0 && sessionPromiseRef.current) {
      const gameSessionPromise = sessionPromiseRef.current

      const queuedRequest = gasQueueRef.current
        .catch(() => {})
        .then(async () => {
          const session = await gameSessionPromise

          const response = await claimScoreGas(
            updatedScore,
            session.sessionId
          )

          if (response.success) {
            console.log(
              'Score gas awarded:',
              response.earnedGas,
              'Gas balance:',
              response.gasBalance
            )
          }

          return response
        })

      gasQueueRef.current = queuedRequest
    }
  }, [gameOver, won, gameSessionReady])

  useEffect(() => {
    function handleKeyDown(event) {
      const directions = {
        ArrowLeft: 'left',
        ArrowRight: 'right',
        ArrowUp: 'up',
        ArrowDown: 'down'
      }

      const direction = directions[event.key]

      if (direction) {
        event.preventDefault()
        move(direction)
      }

      if (event.key.toLowerCase() === 'r') {
        startNewGame()
      }
    }

    window.addEventListener('keydown', handleKeyDown)

    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [move, startNewGame])

  function handleAuthenticated(user) {
  setAccount(user)
  setAccountModalOpen(false)
}

function handleSignedOut() {
  setAccount(null)
  setAccountModalOpen(false)
}

  function handleTouchStart(event) {
    const touch = event.touches[0]
    setTouchStart({ x: touch.clientX, y: touch.clientY })
  }

  function handleTouchEnd(event) {
    if (!touchStart) return

    const touch = event.changedTouches[0]
    const dx = touch.clientX - touchStart.x
    const dy = touch.clientY - touchStart.y

    if (Math.max(Math.abs(dx), Math.abs(dy)) < 25) {
      setTouchStart(null)
      return
    }

    if (Math.abs(dx) > Math.abs(dy)) {
      move(dx > 0 ? 'right' : 'left')
    } else {
      move(dy > 0 ? 'down' : 'up')
    }

    setTouchStart(null)
  }

  const highestTile = Math.max(...board.flat())

  return (
    <main className="app-shell">
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark">D</div>
          <div>
            <h1>Drissnow</h1>
            <span>PLAY • THINK • GROW</span>
          </div>
        </div>

<div className="topbar-actions">
  <div className="topbar-status">
    <span className="status-dot" />
    GAME CENTER
  </div>

  <button
    className="account-open-button"
    onClick={() => setAccountModalOpen(true)}
  >
    {account
      ? 'MY ACCOUNT'
      : 'SIGN IN'}
  </button>
</div>
      </header>

      <section className="dashboard">
        <div className="welcome">
          <span className="eyebrow">YOUR GAME SPACE</span>
          <h2>Think ahead.<br /><span>Make your move.</span></h2>
          <p>Combine the tiles. Reach 2048. Keep growing.</p>
        </div>

        <div className="stats">
          <div className="stat-card">
            <span>CURRENT SCORE</span>
            <strong>{score.toLocaleString()}</strong>
          </div>
          <div className="stat-card">
            <span>BEST SCORE</span>
            <strong>{best.toLocaleString()}</strong>
          </div>
          <div className="stat-card">
            <span>TOP TILE</span>
            <strong>{highestTile.toLocaleString()}</strong>
          </div>
          
<div className="stat-card credits-stat">
  <span>PEANUT CREDITS</span>

  <strong>
    {creditsLoading
      ? '...'
      : credits !== null
        ? credits.toLocaleString()
        : '--'}
  </strong>

  {creditsError && (
    <small className="credits-error">
      {creditsError}
    </small>
  )}

  <button
    className="credits-refresh"
    onClick={loadCredits}
    disabled={creditsLoading}
  >
    ↻ Refresh
  </button>
</div>

          
        </div>
      </section>

      <section className="game-section">
        <div className="game-heading">
          <div>
            <span className="eyebrow">CLASSIC MODE</span>
            <h2>2048</h2>
          </div>

          <button className="new-game-button" onClick={startNewGame}>
            <span>↻</span> New game
          </button>
        </div>

        <div
          className="game-board"
          onTouchStart={handleTouchStart}
          onTouchEnd={handleTouchEnd}
        >
          {board.flatMap((row, r) =>
            row.map((value, c) => (
              <div
                className={`tile ${value ? `tile-${value}` : 'tile-empty'}`}
                key={`${r}-${c}`}
              >
                {value || ''}
              </div>
            ))
          )}

          {(gameOver || won) && (
            <div className="game-overlay">
              <div className="overlay-card">
                <span className="eyebrow">
                  {won ? 'MILESTONE REACHED' : 'GAME FINISHED'}
                </span>
                <h3>{won ? 'You reached 2048!' : 'No more moves!'}</h3>
                <p>
                  {won
                    ? 'Excellent work. You can keep playing or start again.'
                    : 'Your final score is ' + score.toLocaleString() + '.'}
                </p>
                <button className="new-game-button" onClick={startNewGame}>
                  Play again
                </button>
              </div>
            </div>
          )}
        </div>

        
{rewardMessage && (
  <div className="milestone-reward">
    {rewardMessage}
  </div>
)}
        <div className="game-help">
          <div className="keyboard-hint">
            <span className="key">↑</span>
            <span className="key">←</span>
            <span className="key">↓</span>
            <span className="key">→</span>
            <span>Use your arrow keys</span>
          </div>
          <span className="mobile-hint">Swipe to move tiles</span>
        </div>
      </section>

            <CreditWallet
        credits={credits}
        loading={creditsLoading}
        onRefresh={loadCredits}
      />

            <EconomyPanel />

      <section className="bottom-grid">
        <div className="info-card">
          <div className="info-icon">✦</div>
          <div>
            <h3>How to play</h3>
            <p>Move tiles in any direction. Matching numbers combine into one larger tile.</p>
          </div>
        </div>

        <div className="info-card">
          <div className="info-icon">◎</div>
          <div>
            <h3>Your progress</h3>
            <p>Your best score is saved on this device. More player features are coming.</p>
          </div>
        </div>
      </section>

      <footer>
        <span>DRISSNOW</span>
        <span>REAL PLAY. REAL PROGRESS.</span>
      </footer>
      
{accountModalOpen && (
  <AccountModal
    account={account}
    onClose={() => setAccountModalOpen(false)}
    onAuthenticated={handleAuthenticated}
    onSignedOut={handleSignedOut}
  />
)}

      
    </main>
  )
}

export default App
