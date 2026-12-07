import ProvablyFairPanel from './components/ProvablyFairPanel'
import useProvablyFair from './hooks/useProvablyFair';
import CollatzRateVisualizer from './components/CollatzRateVisualizer'
import { useCallback, useEffect, useRef, useState } from 'react'
import AccountModal from './components/AccountModal'
import CreditWallet from './components/CreditWallet'
import FinancialWallet from './components/FinancialWallet'
import EconomyPanel from './components/EconomyPanel'
import GameExplorer from './components/GameExplorer'
import AdminGameExplorer from './components/AdminGameExplorer'
import DrnMarketAdmin from './pages/DrnMarketAdmin'
import {
  getAuthToken,
  getCurrentAccount,
  saveAuthSession,
  clearAuthSession,
  getCredits,
  getCollatzRateState,
  getWallet,
  claimMilestone,
    startGameSession,
  getCurrentGameSession,
  claimScoreBonus,
  claimScoreGas,
  saveGameState,
  recordMergeEvent,
  recordMoveEvent
} from './api/api'

import { getGameSessionOutcomes } from './api/api'
import './App.css'
import './styles/provably-fair.css'
import './styles/investment-modal.css'

const SIZE = 4

function normalizeRoute(path) {
  const allowed = [
    '/',
    '/play',
    '/wallet',
    '/wallet/manage',
    '/wallet/transfer',
    '/wallet/exchange',
    '/wallet/market',
    '/wallet/transactions',
    '/economy',
    '/game-explorer',
    '/admin/game-explorer',
    '/admin/drn-market',
    '/account'
  ]

  return allowed.includes(path) ? path : '/'
}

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
  const {
    commitment,
    clientSeed,
    loading: fairnessLoading,
    error: fairnessError,
    prepare: prepareFairness
  } = useProvablyFair();


  const [board, setBoard] = useState(newGameBoard)
  const [score, setScore] = useState(0)
  const [milestoneQueue, setMilestoneQueue] = useState([])
const [rewardMessage, setRewardMessage] = useState('')

  useEffect(() => {
    if (!rewardMessage) return

    const timeout = setTimeout(() => {
      setRewardMessage('')
    }, 4000)

    return () => clearTimeout(timeout)
  }, [rewardMessage])
const [finalizationAttempt, setFinalizationAttempt] = useState(0)
  
const [credits, setCredits] = useState(null)
const [creditsLoading, setCreditsLoading] = useState(true)
const [creditsError, setCreditsError] = useState('')

const [account, setAccount] = useState(null)
const [accountModalOpen, setAccountModalOpen] = useState(false)
const [authReady, setAuthReady] = useState(false)

  const [route, setRoute] = useState(() =>
    normalizeRoute(window.location.pathname)
  )

  useEffect(() => {
    function handlePopState() {
      setRoute(normalizeRoute(window.location.pathname))
    }

    window.addEventListener('popstate', handlePopState)
    return () => window.removeEventListener('popstate', handlePopState)
  }, [])

  const navigate = useCallback((path) => {
    const nextPath = normalizeRoute(path)

    if (window.location.pathname !== nextPath) {
      window.history.pushState({}, '', nextPath)
    }

    setRoute(nextPath)
    window.scrollTo(0, 0)
  }, [])
  
  const [best, setBest] = useState(() => {
    try {
      return Number(localStorage.getItem('drissnow-best')) || 0
    } catch {
      return 0
    }
  })
  const [gameOver, setGameOver] = useState(false)
  const [gameSettlement, setGameSettlement] = useState(null)
  const [won, setWon] = useState(false)
  const [gameSessionReady, setGameSessionReady] = useState(false)
  const [needsInvestment, setNeedsInvestment] = useState(false)
  const investmentPromptRef = useRef(false)

  const [investmentModalOpen, setInvestmentModalOpen] = useState(false)
  const [investmentAmount, setInvestmentAmount] = useState('')
  const [tradingPosition, setTradingPosition] = useState('odd')
  const [riskPercent, setRiskPercent] = useState(12)
  const [investmentWalletBalance, setInvestmentWalletBalance] = useState('0.00')
  const [investmentCurrency, setInvestmentCurrency] = useState('KES')
  const [investmentWallets, setInvestmentWallets] = useState([])
  const [investmentWalletId, setInvestmentWalletId] = useState('')
  const [investmentLoading, setInvestmentLoading] = useState(false)
  const [investmentError, setInvestmentError] = useState('')
  const [investmentEconomySessionId, setInvestmentEconomySessionId] = useState(null)

  const [liveEconomyState, setLiveEconomyState] = useState(null)
  const [liveTradeOutcomes, setLiveTradeOutcomes] = useState([])
  const [outcomeDashboardOpen, setOutcomeDashboardOpen] = useState(false)
  const [outcomeTrackerError, setOutcomeTrackerError] = useState('')


  useEffect(() => {
    if (!investmentEconomySessionId) {
      setLiveEconomyState(null)
      return
    }

    let cancelled = false

    const refreshLiveEconomy = async () => {
      try {
        const response = await getCollatzRateState(investmentEconomySessionId)
        const data = response.data || response

        const balance = Number(data.balance)
        const initialBalance = Number(data.initialBalance)

        if (
          !cancelled &&
          Number.isFinite(balance) &&
          Number.isFinite(initialBalance)
        ) {
          setLiveEconomyState({
            balance,
            initialBalance,
            status: data.status
          })
        }
      } catch (error) {
        if (!cancelled) {
          console.error('Live P&L refresh failed:', error)
        }
      }
    }

    refreshLiveEconomy()
    const interval = setInterval(refreshLiveEconomy, 5000)

    return () => {
      cancelled = true
      clearInterval(interval)
    }
  }, [investmentEconomySessionId])



  const refreshInvestmentWallet = useCallback(async () => {
    const response = await getWallet()
    const wallets = response.wallets || response.data?.wallets || []

    if (!wallets.length) {
      throw new Error('Create a wallet before starting an economy session.')
    }

    const wallet =
      wallets.find(item => String(item.id) === String(investmentWalletId)) ||
      wallets[0]

    setInvestmentWallets(wallets)
    setInvestmentWalletId(wallet.id)
    setInvestmentWalletBalance(String(wallet.balance ?? '0.00'))
    setInvestmentCurrency(wallet.currency || 'KES')
    return wallet
  }, [investmentWalletId])

  const sessionPromiseRef = useRef(null)

  useEffect(() => {
    if (route !== '/play' || !gameSessionReady || !sessionPromiseRef.current) {
      setLiveTradeOutcomes([])
      setOutcomeTrackerError('')
      return
    }

    let stopped = false
    let intervalId

    const refreshOutcomes = async () => {
      try {
        const session = await sessionPromiseRef.current
        if (!session?.sessionId || stopped) return

        const result = await getGameSessionOutcomes(session.sessionId)

        if (!stopped && result?.success) {
          setLiveTradeOutcomes(Array.isArray(result.outcomes) ? result.outcomes : [])
          setOutcomeTrackerError('')
        }
      } catch (error) {
        if (!stopped) {
          setOutcomeTrackerError(error?.message || 'Outcomes temporarily unavailable.')
        }
      }
    }

    refreshOutcomes()
    intervalId = setInterval(refreshOutcomes, 5000)

    return () => {
      stopped = true
      if (intervalId) clearInterval(intervalId)
    }
  }, [route, gameSessionReady, investmentEconomySessionId])


const scoreClaimedRef = useRef(false)
const boardRef = useRef(board)
const scoreRef = useRef(0)
const gasQueueRef = useRef(Promise.resolve())
const stateQueueRef = useRef(Promise.resolve())
const finalizationPromiseRef = useRef(Promise.resolve(null))
const startingGameRef = useRef(false)
const gameInitializationPromiseRef = useRef(null)
  
  const [touchStart, setTouchStart] = useState(null)

const createGameSession = useCallback((initialAmount, walletId, position, commitmentId, clientSeed, selectedRisk = 12) => {
  if (!commitmentId || !clientSeed) {
    return Promise.reject(new Error('Provably Fair commitment is not ready. Please refresh and try again.'));
  }

  const promise = startGameSession(
    initialAmount, walletId, position, commitmentId, clientSeed, selectedRisk
  ).then(response => {
    if (!response.sessionId) {
      throw new Error('Server did not return a game session ID')
    }
    return response
  })

  sessionPromiseRef.current = promise
  return promise
}, [])
  
const startNewGame = useCallback(async () => {
  if (!authReady) {
    setRewardMessage('Checking your sign-in status. Please try again.')
    return
  }

  if (!account?.playerId) {
    setInvestmentModalOpen(false)
    setAccountModalOpen(true)
    return
  }

  if (startingGameRef.current) return
  startingGameRef.current = true

  try {
    const previousSessionPromise = sessionPromiseRef.current

    if (previousSessionPromise && !gameOver) {
      setRewardMessage('Finish the current game before starting another.')
      return
    }

    if (previousSessionPromise && gameOver) {
      if (!scoreClaimedRef.current) {
        throw new Error('Final score submission has not started yet. Please try again.')
      }

      const finalization = await finalizationPromiseRef.current
      if (!finalization || !finalization.success) {
        throw new Error('The previous game was not finalized. Please retry.')
      }

      await Promise.all([gasQueueRef.current, stateQueueRef.current])
    }

    // Fully clear the previous game's transient UI before preparing
    // another investment. Historical server records remain untouched.
    setGameSessionReady(false)
    setGameSettlement(null)
    setInvestmentEconomySessionId(null)
    setLiveEconomyState(null)
    setLiveTradeOutcomes([])
    setOutcomeTrackerError('')
    setOutcomeDashboardOpen(false)
    setRewardMessage('')
    setMilestoneQueue([])
    setInvestmentError('')
    setInvestmentAmount('')

    await refreshInvestmentWallet()
    await prepareFairness()
    setInvestmentModalOpen(true)

  } catch (error) {
    console.error('Investment preparation error:', error)
    setRewardMessage(error.message || 'Could not prepare a new game.')
  } finally {
    startingGameRef.current = false
  }
}, [gameOver, refreshInvestmentWallet, prepareFairness, authReady, account?.playerId])

  async function submitInvestment(event) {
    event.preventDefault()

    if (!authReady || !account?.playerId) {
      setInvestmentModalOpen(false)
      setAccountModalOpen(true)
      return
    }

    if (investmentLoading) return

    const raw = investmentAmount.trim()
    if (!/^(?:0|[1-9]\d{0,15})(?:\.\d{1,2})?$/.test(raw) || Number(raw) <= 0) {
      setInvestmentError('Enter a positive amount with no more than 2 decimal places.')
      return
    }

    if (Number(raw) > Number(investmentWalletBalance)) {
      setInvestmentError('Insufficient wallet balance for this investment.')
      return
    }

    setInvestmentLoading(true)
    setInvestmentError('')

    try {
      const amount = Number(raw).toFixed(2)

      // Use an existing valid commitment, or create one now.
      // Use the returned values directly; do not depend on React state timing.
      const fairness = (
        commitment?.id && clientSeed
          ? {
              commitmentId: commitment.id,
              clientSeed
            }
          : await prepareFairness()
      )

      if (!fairness?.commitmentId || !fairness?.clientSeed) {
        throw new Error('The server did not confirm a fairness commitment. Please retry.')
      }

      const nextSessionPromise = createGameSession(
        amount,
        investmentWalletId,
        tradingPosition,
        fairness.commitmentId,
        fairness.clientSeed,
        riskPercent
      )
      const nextSession = await nextSessionPromise
      const economySessionId = Number(
        nextSession.economySessionId ?? nextSession.economy?.sessionId
      )
      if (!Number.isInteger(economySessionId) || economySessionId <= 0) {
        throw new Error('The server did not return a valid economy session ID.')
      }
      // Ensure no previous settlement survives into the new game.
      setGameSettlement(null)
      setLiveEconomyState(null)
      setLiveTradeOutcomes([])
      setOutcomeTrackerError('')
      setOutcomeDashboardOpen(false)
      setRewardMessage('')
      setMilestoneQueue([])
      finalizationPromiseRef.current = Promise.resolve(null)

      setInvestmentEconomySessionId(economySessionId)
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
      setNeedsInvestment(false)
      investmentPromptRef.current = false
      setRewardMessage('')
      setMilestoneQueue([])

      stateQueueRef.current = saveGameState(
        nextSession.sessionId, nextBoard, 0, false, false
      )
      await stateQueueRef.current

      await refreshInvestmentWallet()
      setGameSessionReady(true)
    } catch (error) {
      console.error('Investment/game start failed:', error)
      setInvestmentError(error.message || 'Could not start game session.')
      refreshInvestmentWallet().catch(() => {})
    } finally {
      setInvestmentLoading(false)
    }
  }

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

      // No active session: require investment before creating one.
      sessionPromiseRef.current = null

      return {
        session: null,
        board: newGameBoard(),
        score: 0,
        won: false,
        gameOver: false,
        isNew: false,
        needsInvestment: true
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

    if (result.needsInvestment) {
      setInvestmentEconomySessionId(null)
      setTradingPosition('odd')
      boardRef.current = result.board
      scoreRef.current = 0
      setBoard(result.board)
      setScore(0)
      setWon(false)
      setGameOver(false)
      setNeedsInvestment(true)
      setGameSessionReady(true)
      setInvestmentError('')
      setInvestmentModalOpen(false)
      investmentPromptRef.current = false
      return
    }

    // Restore the linked economy session so Live P&L resumes after refresh.
    const restoredEconomySessionId = Number(result.session.economySessionId)
    setInvestmentEconomySessionId(
      Number.isInteger(restoredEconomySessionId) && restoredEconomySessionId > 0
        ? restoredEconomySessionId
        : null
    )

    // Restore the immutable trading position with the saved game.
    setTradingPosition(result.session.tradingPosition || 'odd')
    setRiskPercent(Number(result.session.riskPercent || 12))

    // Resuming an existing game must never require a new investment.
    setNeedsInvestment(false)
    setInvestmentModalOpen(false)
    investmentPromptRef.current = false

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

      // Wait for in-flight gameplay requests to finish.
      // Do not award additional gas after game-over.
      await Promise.all([
        gasQueueRef.current.catch(error => {
          console.warn('An incremental gas request failed:', error)
        }),
        stateQueueRef.current
      ])

      // Claim the credit bonus only after gas recovery succeeds.
      const response = await claimScoreBonus(
        score,
        session.sessionId
      )

      if (!response || !response.success) {
        throw new Error('Score reward submission was unsuccessful.')
      }

      setGameSettlement({
        payoutCurrency: response.payoutCurrency || 'KES',
        kesPayout: Number(response.kesPayout ?? response.economyReturn ?? 0),
        drnPayout: Number(response.drnPayout ?? 0),
        exchangeRate: response.exchangeRate == null
          ? null
          : Number(response.exchangeRate)
      })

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
    try {
      const sessionPromise = sessionPromiseRef.current;

      if (!sessionPromise) {
        throw new Error('No active game session for milestone reward');
      }

      const session = await sessionPromise;

      if (!session?.sessionId) {
        throw new Error('Game session ID missing for milestone reward');
      }

      for (const value of queue) {
        try {
          const response = await claimMilestone(value, session.sessionId)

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
    } catch (error) {
      console.error('Milestone reward queue error:', error)
    }
  }

  processMilestones()
}, [milestoneQueue, loadCredits])
  
  const move = useCallback((direction) => {
    if (gameOver) return

    if (needsInvestment) {
      if (!authReady) return

      if (!account?.playerId) {
        setInvestmentModalOpen(false)
        setAccountModalOpen(true)
        return
      }

      setInvestmentError('')
      refreshInvestmentWallet()
        .then(() => setInvestmentModalOpen(true))
        .catch(error => {
          setInvestmentError(error.message || 'Unable to load wallet')
          setInvestmentModalOpen(true)
        })
      return
    }

    if (!gameSessionReady) return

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

      // Generate stable IDs once so retries cannot create new merge identities.
      const mergeEvents = result.mergedTiles.map(mergedTile => ({
        eventId: globalThis.crypto.randomUUID(),
        mergedTile
      }))

      const moveEvent = {
        eventId: globalThis.crypto.randomUUID(),
        mergeCount: result.mergedTiles.length,
        mergedTiles: result.mergedTiles
      }

      const queuedSave = stateQueueRef.current
        .catch(() => {})
        .then(async () => {
          const session = await gameSessionPromise

          const savedState = await saveGameState(
            session.sessionId,
            result.board,
            updatedScore,
            updatedWon,
            updatedGameOver
          )

          // Record this successful move, including moves without merges.
          await recordMoveEvent(
            session.sessionId,
            moveEvent.eventId,
            moveEvent.mergeCount,
            moveEvent.mergedTiles
          )

          // Record actual merges sequentially after the matching board save.
          for (const mergeEvent of mergeEvents) {
            await recordMergeEvent(
              session.sessionId,
              mergeEvent.eventId,
              mergeEvent.mergedTile
            )
          }

          return savedState
        })

      stateQueueRef.current = queuedSave
    }

    // Queue cumulative score-to-gas requests sequentially.
    if (result.gained > 0 && !updatedGameOver && sessionPromiseRef.current) {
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
  }, [
    gameOver,
    won,
    gameSessionReady,
    needsInvestment,
    refreshInvestmentWallet,
    authReady,
    account?.playerId
  ])

  useEffect(() => {
    function handleKeyDown(event) {
      if (route !== '/play') return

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
  }, [move, startNewGame, route])

  function handleAuthenticated(user) {
  setAccount(user)
  setAccountModalOpen(false)
}

function handleSignedOut() {
  setAccount(null)
  setAccountModalOpen(false)

  setCredits(null)
  setCreditsLoading(false)
  setCreditsError('')

  setInvestmentModalOpen(false)
  setInvestmentAmount('')
  setInvestmentWalletBalance('0.00')
  setInvestmentCurrency('KES')
  setInvestmentWallets([])
  setInvestmentWalletId('')
  setInvestmentLoading(false)
  setInvestmentError('')
  setInvestmentEconomySessionId(null)
  setNeedsInvestment(false)
  investmentPromptRef.current = false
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

  const livePnl = liveEconomyState
    ? liveEconomyState.balance - liveEconomyState.initialBalance
    : null

  const livePnlDisplay = livePnl === null
    ? '—'
    : `${livePnl > 0 ? '+' : livePnl < 0 ? '−' : ''}${investmentCurrency} ${Math.abs(livePnl).toLocaleString(undefined, {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2
      })}`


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

      <nav className="route-nav">
        {[
          ['/', 'Home'],
          ['/play', 'Play'],
          ['/wallet', 'Wallet'],
          ['/economy', 'Economy'],
          ['/game-explorer', 'Game Explorer'],
          ['/admin/game-explorer', 'Admin Explorer'],
          ['/account', 'Account']
        ].map(([path, label]) => (
          <button
            key={path}
            className={(path === '/wallet' ? route.startsWith('/wallet') : route === path) ? 'route-nav-active' : ''}
            onClick={() => navigate(path)}
          >
            {label}
          </button>
        ))}
      </nav>

      {route.startsWith('/wallet') && (
        <nav className="wallet-subnav" aria-label="Wallet navigation">
          {[
            ['/wallet', 'Overview'],
            ['/wallet/manage', 'Manage'],
            ['/wallet/transfer', 'Transfer'],
            ['/wallet/exchange', 'Exchange'],
            ['/wallet/market', 'Market'],
            ['/wallet/transactions', 'Activity']
          ].map(([path, label]) => (
            <button
              key={path}
              className={route === path ? 'wallet-subnav-active' : ''}
              onClick={() => navigate(path)}
            >
              {label}
            </button>
          ))}
        </nav>
      )}

      {route !== '/' && route !== '/play' && (
        <section className="route-heading">
          <span className="eyebrow">DRISSNOW</span>
          <h2>
            {{
              '/wallet': 'Wallet Overview',
              '/wallet/manage': 'Manage Wallets',
              '/wallet/transfer': 'Wallet Transfers',
              '/wallet/exchange': 'DRN Exchange',
              '/wallet/market': 'DRN/KES Live Market',
              '/wallet/transactions': 'Wallet Activity',
              '/economy': 'Your Economy',
              '/game-explorer': 'Game Explorer',
              '/admin/game-explorer': 'Platform Explorer',
              '/account': 'Your Account'
            }[route]}
          </h2>
        </section>
      )}

      {route === '/play' && (
      <section className="game-section">
        <div className="stats play-stats">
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

            <button
              type="button"
              className="credits-value-button"
              onClick={loadCredits}
              disabled={creditsLoading}
              aria-label="Refresh Peanut Credits"
              title="Refresh Peanut Credits"
            >
              <strong>
                {creditsLoading
                  ? '...'
                  : credits !== null
                    ? credits.toLocaleString()
                    : '--'}
              </strong>
            </button>

            {creditsError && (
              <small className="credits-error">
                {creditsError}
              </small>
            )}
          </div>
          <div className="stat-card live-pnl-stat">
            <span>LIVE P&amp;L</span>
            <strong
              className={
                livePnl === null
                  ? ''
                  : livePnl > 0
                    ? 'pnl-positive'
                    : livePnl < 0
                      ? 'pnl-negative'
                      : 'pnl-neutral'
              }
              aria-live="polite"
            >
              {livePnlDisplay}
            </strong>
            <small>
              {liveEconomyState
                ? liveEconomyState.status === 'settled'
                  ? 'SETTLED'
                  : 'LIVE'
                : 'NO ACTIVE SESSION'}
            </small>
          </div>

          <div className="stat-card new-game-stat">
            <span>NEW GAME</span>
            <button
              type="button"
              className="credits-value-button new-game-button"
              onClick={startNewGame}
            >
              NEW
            </button>
          </div>
        </div>


        
        <button
          type="button"
          className="live-outcome-trigger"
          onClick={() => setOutcomeDashboardOpen(true)}
          aria-haspopup="dialog"
          aria-expanded={outcomeDashboardOpen}
        >
          <span className="live-outcome-trigger-left">
            <span className="live-outcome-trigger-dot" />
            <span>
              <strong>LIVE TICKS</strong>
              <small>
                {liveTradeOutcomes[0]
                  ? `LATEST: ${String(liveTradeOutcomes[0].outcome).toUpperCase()}`
                  : 'WAITING FOR FIRST TICK'}
              </small>
            </span>
          </span>
          <span className="live-outcome-trigger-right">
            VIEW DASHBOARD <span aria-hidden="true">↗</span>
          </span>
        </button>

        {outcomeDashboardOpen && (
          <div
            className="outcome-dashboard-overlay"
            onClick={() => setOutcomeDashboardOpen(false)}
          >
            <div
              className="outcome-dashboard-modal"
              role="dialog"
              aria-modal="true"
              aria-label="Live trading outcomes dashboard"
              onClick={event => event.stopPropagation()}
            >
              <div className="outcome-dashboard-modal-header">
                <div>
                  <span className="outcome-kicker">DRISSNOW • LIVE MONITOR</span>
                  <h3>Trading outcomes</h3>
                </div>
                <button
                  type="button"
                  className="outcome-dashboard-close"
                  onClick={() => setOutcomeDashboardOpen(false)}
                  aria-label="Close live outcomes dashboard"
                >
                  ×
                </button>
              </div>
<section className="live-outcome-tracker" aria-live="polite">
          <div className="outcome-tracker-heading">
            <div>
              <span className="outcome-kicker">LIVE TRADING OUTCOMES</span>
              <strong>
                YOUR POSITION: {String(tradingPosition || 'odd').toUpperCase()}
              </strong>
            </div>
            <span className="outcome-live-indicator">
              <i /> 5-SECOND TICKS
            </span>
          </div>

          {(() => {
            const latest = liveTradeOutcomes[0]
            const position = String(tradingPosition || 'odd').toLowerCase()
            const outcome = String(latest?.outcome || '').toLowerCase()
            const isValid = outcome === 'odd' || outcome === 'even'
            const isWin = isValid && outcome === position
            const isLoss = isValid && outcome !== position
            const oddCount = liveTradeOutcomes.filter(x => x.outcome === 'odd').length
            const evenCount = liveTradeOutcomes.filter(x => x.outcome === 'even').length
            const wins = liveTradeOutcomes.filter(x =>
              (x.outcome === 'odd' || x.outcome === 'even') &&
              x.outcome === position
            ).length
            const losses = liveTradeOutcomes.filter(x =>
              (x.outcome === 'odd' || x.outcome === 'even') &&
              x.outcome !== position
            ).length

            const currency = investmentCurrency || 'KES'
            const formatPnl = value => {
              const amount = Number(value || 0)
              const sign = amount > 0 ? '+' : amount < 0 ? '−' : ''
              return `${sign}${Math.abs(amount).toLocaleString(undefined, {
                minimumFractionDigits: 2,
                maximumFractionDigits: 2
              })} ${currency}`
            }
            const latestTickPnl = latest ? Number(latest.tickProfitLoss || 0) : null
            const cumulativePnl = latest ? Number(latest.cumulativeProfitLoss || 0) : null

            return (
              <>
                <div className="outcome-latest-row">
                  <div className="outcome-latest">
                    <span>LATEST OUTCOME</span>
                    <strong className={isValid ? `outcome-${outcome}` : ''}>
                      {isValid ? outcome.toUpperCase() : 'PENDING'}
                    </strong>
                  </div>
                  <div className={`outcome-result ${isWin ? 'is-win' : isLoss ? 'is-loss' : ''}`}>
                    {isWin ? 'WIN' : isLoss ? 'LOSS' : 'AWAITING TICK'}
                  </div>
                  <small>
                    {latest ? `PERIOD #${latest.periodIndex}` : 'NO COMPLETED PERIOD'}
                  </small>
                </div>

                <div className="outcome-pnl-grid">
                  <div className="outcome-pnl-card">
                    <span>LATEST TICK P/L</span>
                    <strong className={
                      latestTickPnl === null
                        ? ''
                        : latestTickPnl > 0
                          ? 'pnl-positive'
                          : latestTickPnl < 0
                            ? 'pnl-negative'
                            : 'pnl-neutral'
                    }>
                      {latestTickPnl === null ? '—' : formatPnl(latestTickPnl)}
                    </strong>
                    <small>Actual balance movement this tick</small>
                  </div>
                  <div className="outcome-pnl-card">
                    <span>CUMULATIVE SESSION P/L</span>
                    <strong className={
                      cumulativePnl === null
                        ? ''
                        : cumulativePnl > 0
                          ? 'pnl-positive'
                          : cumulativePnl < 0
                            ? 'pnl-negative'
                            : 'pnl-neutral'
                    }>
                      {cumulativePnl === null ? '—' : formatPnl(cumulativePnl)}
                    </strong>
                    <small>All completed ticks since session start</small>
                  </div>
                </div>

                <div className="outcome-counts">
                  <div><span>ODD</span><strong>{oddCount}</strong></div>
                  <div><span>EVEN</span><strong>{evenCount}</strong></div>
                  <div><span>WINS</span><strong>{wins}</strong></div>
                  <div><span>LOSSES</span><strong>{losses}</strong></div>
                </div>

                <div className="outcome-history">
                  <span>RECENT TICKS</span>
                  <div className="outcome-history-list">
                    {liveTradeOutcomes.length ? liveTradeOutcomes.slice(0, 12).map(item => (
                      <span
                        key={item.periodIndex}
                        className={`outcome-history-chip ${item.outcome === 'odd' ? 'outcome-odd' : 'outcome-even'}`}
                        title={`Period ${item.periodIndex}: ${String(item.outcome).toUpperCase()}`}
                      >
                        <strong>{String(item.outcome || '?').toUpperCase()}</strong>
                        <small className={
                          Number(item.tickProfitLoss || 0) > 0
                            ? 'pnl-positive'
                            : Number(item.tickProfitLoss || 0) < 0
                              ? 'pnl-negative'
                              : 'pnl-neutral'
                        }>
                          {formatPnl(item.tickProfitLoss)}
                        </small>
                      </span>
                    )) : <small>Waiting for the first completed tick…</small>}
                  </div>
                </div>
              </>
            )
          })()}

          {outcomeTrackerError && (
            <small className="outcome-tracker-error">{outcomeTrackerError}</small>
          )}
        </section>
            </div>
          </div>
        )}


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

                {gameSettlement && (
                  <div className="game-settlement-result">
                    {gameSettlement.payoutCurrency === 'DRN' ? (
                      <>
                        <strong>DRN REWARD RECEIVED</strong>
                        <div>
                          {gameSettlement.drnPayout.toLocaleString('en-KE', {
                            minimumFractionDigits: 2,
                            maximumFractionDigits: 8
                          })} DRN
                        </div>
                        <small>
                          KES equivalent: KSh {gameSettlement.kesPayout.toLocaleString('en-KE', {
                            minimumFractionDigits: 2,
                            maximumFractionDigits: 2
                          })}
                        </small>
                        {gameSettlement.exchangeRate > 0 && (
                          <small>
                            Rate: 1 DRN = KSh {gameSettlement.exchangeRate.toLocaleString('en-KE', {
                              minimumFractionDigits: 4,
                              maximumFractionDigits: 8
                            })}
                          </small>
                        )}
                        <small>Credited to your DRN inventory. Your KES wallet was not credited.</small>
                      </>
                    ) : (
                      <>
                        <strong>KES PAYOUT</strong>
                        <div>
                          KSh {gameSettlement.kesPayout.toLocaleString('en-KE', {
                            minimumFractionDigits: 2,
                            maximumFractionDigits: 2
                          })}
                        </div>
                        <small>Credited to your KES wallet.</small>
                      </>
                    )}
                  </div>
                )}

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
      )}

      {route.startsWith('/wallet') && (
        account?.playerId
          ? (
            <FinancialWallet
              key={account.playerId}
              view={{
                '/wallet': 'overview',
                '/wallet/manage': 'manage',
                '/wallet/transfer': 'transfer',
                '/wallet/exchange': 'exchange',
                '/wallet/market': 'market',
                '/wallet/transactions': 'transactions'
              }[route]}
            />
          )
          : <p className="route-message">Sign in to view your financial wallet.</p>
      )}

      <div hidden={route !== '/economy'}>
        <EconomyPanel />
      </div>

      {route === '/game-explorer' && (
        account?.playerId
          ? <GameExplorer key={account.playerId} />
          : <p className="route-message">Sign in to view your Game Explorer.</p>
      )}

      {route === '/admin/game-explorer' && account?.playerId && (
        <AdminGameExplorer />
      )}

      {route === '/admin/drn-market' && (
        account?.playerId
          ? <DrnMarketAdmin />
          : <p className="route-message">Sign in with an administrator account to manage the DRN market.</p>
      )}

      {route === '/account' && (
        <section className="route-message">
          {account ? (
            <>
              <h3>{account.username || account.email || 'Signed-in account'}</h3>
              <p>Your Drissnow account is active.</p>
              <button
                className="new-game-button"
                onClick={() => setAccountModalOpen(true)}
              >
                Manage account
              </button>
            </>
          ) : (
            <>
              <p>Sign in to access your account.</p>
              <button
                className="new-game-button"
                onClick={() => setAccountModalOpen(true)}
              >
                Sign in
              </button>
            </>
          )}
        </section>
      )}

      {route === '/' && (
        <section className="home-guide-deep-dive">
          <div className="home-guide-hero">
            <span className="eyebrow">THE DRISSNOW PLAYBOOK</span>
            <h2>Understand the game.<br /><span>Master your decisions.</span></h2>
            <p>
              Drissnow combines the strategic challenge of 2048 with a
              Collatz-inspired, provably-fair economy engine. Learn how
              the puzzle works, how activity influences volatility and
              how to evaluate your financial results.
            </p>
            <button className="home-guide-cta" onClick={() => navigate('/play')}>
              START PLAYING <span>→</span>
            </button>
          </div>

          <div className="home-guide-block">
            <span className="eyebrow">01 / GAME MECHANICS</span>
            <h3>How the 2048 game works</h3>
            <p>
              The board is a grid containing numbered tiles and empty cells.
              Your job is to combine tiles with equal values until you create
              the 2048 tile. Every decision changes the arrangement of the
              entire board.
            </p>
            <div className="home-guide-cards">
              <article>
                <b>01 — Movement</b>
                <h4>Move in four directions</h4>
                <p>
                  Use the arrow keys or swipe on a touchscreen. All tiles
                  slide in the chosen direction until they reach the edge
                  or another tile.
                </p>
              </article>
              <article>
                <b>02 — Merging</b>
                <h4>Combine equal values</h4>
                <p>
                  Two matching tiles combine into one tile with twice
                  their value. For example, 2 + 2 = 4, 4 + 4 = 8,
                  8 + 8 = 16 and 16 + 16 = 32.
                </p>
              </article>
              <article>
                <b>03 — Scoring</b>
                <h4>Build your score</h4>
                <p>
                  Merges add the value of the resulting tile to your score.
                  Your score, best score and highest tile measure puzzle
                  progress, not financial profit.
                </p>
              </article>
              <article>
                <b>04 — Board pressure</b>
                <h4>Manage limited space</h4>
                <p>
                  A valid move can introduce a new tile. As the board fills,
                  available moves become limited. The game ends when no
                  valid moves remain.
                </p>
              </article>
            </div>
          </div>

          <div className="home-guide-block">
            <span className="eyebrow">02 / PLAYING STRATEGY</span>
            <h3>How to play intelligently</h3>
            <p>
              Reaching 2048 requires more than making individual merges.
              The strongest approach is to preserve a useful board
              arrangement and plan several moves ahead.
            </p>
            <div className="home-guide-cards">
              <article>
                <h4>Keep a corner anchor</h4>
                <p>
                  Try to keep your largest tile in one corner. Build
                  progressively smaller values beside it instead of
                  moving the largest tile around unnecessarily.
                </p>
              </article>
              <article>
                <h4>Organise your values</h4>
                <p>
                  Keep large tiles in a descending sequence where possible.
                  This makes it easier to combine neighbouring values
                  without breaking your arrangement.
                </p>
              </article>
              <article>
                <h4>Preserve empty cells</h4>
                <p>
                  Empty cells give you room to manoeuvre. Avoid unnecessary
                  moves that scatter tiles or fill the board without
                  creating useful combinations.
                </p>
              </article>
              <article>
                <h4>Think beyond the next merge</h4>
                <p>
                  Before moving, consider where every tile will end up.
                  A move that creates one merge may still be harmful if
                  it blocks two more useful combinations.
                </p>
              </article>
            </div>
          </div>

          <div className="home-guide-block">
            <span className="eyebrow">03 / REWARDS</span>
            <h3>Milestones and Peanut Credits</h3>
            <p>
              Tile milestones can award Peanut Credits per game. The
              current milestone rewards are:
            </p>
            <div className="home-guide-rewards">
              <div><b>16</b><span>+1 credit</span></div>
              <div><b>32</b><span>+1 credit</span></div>
              <div><b>64</b><span>+2 credits</span></div>
              <div><b>128</b><span>+2 credits</span></div>
              <div><b>256</b><span>+3 credits</span></div>
              <div><b>512</b><span>+5 credits</span></div>
              <div><b>1024</b><span>+8 credits</span></div>
              <div><b>2048</b><span>+15 credits</span></div>
            </div>
            <p>
              Score bonuses can also award credits. Peanut Credits are
              platform runtime credits, separate from the money in your
              financial wallet. Economy runtime uses 10 credits for
              30 seconds.
            </p>
          </div>

          <div className="home-guide-block home-guide-economy">
            <span className="eyebrow">04 / THE ECONOMY ENGINE</span>
            <h3>How the Collatz economy works</h3>
            <p>
              An economy-enabled game links a financial session to its
              corresponding game session. The engine processes recorded
              activity in five-second periods. Each completed period can
              produce a rate and a new compounded balance.
            </p>
            <div className="home-guide-cards">
              <article>
                <h4>Session allocation</h4>
                <p>
                  You select a financial wallet, an allocation amount,
                  a risk percentage and an ODD or EVEN session position.
                  The allocation is the starting balance for that session.
                </p>
              </article>
              <article>
                <h4>Five-second periods</h4>
                <p>
                  The engine evaluates activity in five-second intervals.
                  Recorded moves, merges and Collatz calculations contribute
                  to the period's activity information.
                </p>
              </article>
              <article>
                <h4>Merge efficiency</h4>
                <p>
                  Merge efficiency and gameplay activity influence the
                  volatility calculation. This affects the magnitude
                  of possible movement, not whether the movement must
                  be positive.
                </p>
              </article>
              <article>
                <h4>Compounded balance</h4>
                <p>
                  A period's rate is applied to the previous balance.
                  That resulting balance becomes the starting point
                  for the next period. Inactive periods have a zero
                  rate and do not change the balance.
                </p>
              </article>
            </div>
          </div>

          <div className="home-guide-block">
            <span className="eyebrow">05 / RISK AND FAIRNESS</span>
            <h3>What your risk setting really means</h3>
            <p>
              The selectable risk percentage ranges from 1% to 100%.
              It represents the maximum absolute rate cap for a period.
              It is not a guaranteed return, a target profit or a
              prediction of the next movement.
            </p>
            <p>
              The rate can be positive or negative. A higher cap allows
              larger possible movements in either direction. Gameplay
              activity can influence volatility, but productive merges
              do not guarantee positive rates.
            </p>
            <div className="home-guide-warning">
              <h4>ODD / EVEN is not a profit prediction</h4>
              <p>
                Your ODD or EVEN choice is recorded as a session setting.
                The current economy rate is generated from a symmetric,
                provably-fair shock calculation. Do not assume that
                selecting ODD or EVEN predicts whether the balance
                will increase or decrease.
              </p>
            </div>
            <div className="home-guide-warning">
              <h4>What provable fairness establishes</h4>
              <p>
                The system derives period proofs from committed seed
                material and recorded session data. When the seed has
                been revealed and the proof lifecycle is complete,
                the calculation can be independently checked.
                Provable fairness makes the calculation verifiable;
                it does not make the result profitable or predictable.
              </p>
            </div>
          </div>

          <div className="home-guide-block">
            <span className="eyebrow">06 / PROFITABILITY GUIDE</span>
            <h3>How to evaluate your financial performance</h3>
            <p>
              Profitability must be measured from actual settled balances,
              not from a temporary increase during a live session.
              Understand these calculations before evaluating a strategy.
            </p>
            <div className="home-guide-formula">
              <span>NET RESULT</span>
              <strong>Final settled balance − Initial allocation</strong>
            </div>
            <div className="home-guide-formula">
              <span>PERCENTAGE RETURN</span>
              <strong>(Net result ÷ Initial allocation) × 100</strong>
            </div>
            <div className="home-guide-cards">
              <article>
                <h4>1. Understand compounding</h4>
                <p>
                  Percentage gains and losses apply to the changing
                  balance. A 10% gain followed by a 10% loss leaves
                  99% of the original balance, not 100%.
                </p>
              </article>
              <article>
                <h4>2. Don't chase volatility</h4>
                <p>
                  Higher volatility increases the possible size of
                  both gains and losses. It does not create a reliable
                  advantage or guarantee a higher final balance.
                </p>
              </article>
              <article>
                <h4>3. Review settled sessions</h4>
                <p>
                  Compare total allocations with total final balances.
                  Review average and median returns, losing-session
                  frequency and the largest drawdown.
                </p>
              </article>
              <article>
                <h4>4. Include actual costs</h4>
                <p>
                  Keep financial-wallet returns separate from Peanut
                  Credit consumption. If credits were purchased with
                  money, include the actual purchase cost when
                  calculating overall net results.
                </p>
              </article>
              <article>
                <h4>5. Protect your capital</h4>
                <p>
                  A period rate cap does not guarantee that a whole
                  session is safe. Never use essential living funds
                  or borrowed money, and do not chase losses.
                </p>
              </article>
              <article>
                <h4>6. Measure a meaningful sample</h4>
                <p>
                  One winning session is not evidence of a profitable
                  strategy. Examine many completed sessions before
                  drawing conclusions about performance.
                </p>
              </article>
            </div>
            <div className="home-guide-warning">
              <h4>The mathematics: zero expected rate is not guaranteed profit</h4>
              <p>
                The current rate model targets approximately zero
                arithmetic expected rate before compounding through
                symmetric shocks. This is not a positive expected-return
                strategy. Repeated percentage changes can produce a
                negative geometric growth rate because volatility can
                erode the balance over time.
              </p>
              <p>
                You can lose part or all of the allocated amount.
                There is no guaranteed winning sequence, risk setting
                or gameplay technique.
              </p>
            </div>
          </div>

          <div className="home-guide-block">
            <span className="eyebrow">07 / REVIEW YOUR PERFORMANCE</span>
            <h3>Your session review checklist</h3>
            <ol className="home-guide-checklist">
              <li>Record the initial allocation and selected risk cap.</li>
              <li>Monitor live balance and period-by-period movement.</li>
              <li>Review moves, merges and inactive periods.</li>
              <li>Wait until the economy session has settled.</li>
              <li>Compare the final balance with the original allocation.</li>
              <li>Review results across multiple completed sessions.</li>
            </ol>
            <p>
              Use the Economy page to monitor your session and Game
              Explorer to inspect recorded activity and performance.
            </p>
          </div>

          <div className="home-guide-ending">
            <span className="eyebrow">YOUR NEXT MOVE</span>
            <h3>Play with a plan. Understand every risk.</h3>
            <p>
              Build your 2048 strategy, follow your progress and make
              financial decisions only when you understand the possible
              outcomes.
            </p>
            <button className="home-guide-cta" onClick={() => navigate('/play')}>
              PLAY DRISSNOW <span>→</span>
            </button>
          </div>
        </section>
      )}

      {route === '/' && (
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
      )}

      <footer>
        <span>DRISSNOW</span>
        <span>REAL PLAY. REAL PROGRESS.</span>
      </footer>
      
{investmentModalOpen && (
  <div
    className="account-backdrop investment-modal-backdrop"
    onClick={() => {
      if (investmentLoading) return
      setInvestmentModalOpen(false)
      setInvestmentError('')
      setGameSessionReady(Boolean(sessionPromiseRef.current) && !gameOver)
    }}
  >
    <form
      className="account-modal investment-modal"
      onClick={event => event.stopPropagation()}
      onSubmit={submitInvestment}
    >
      <button
        type="button"
        className="account-close"
        aria-label="Close investment modal"
        disabled={investmentLoading}
        onClick={() => {
          setInvestmentModalOpen(false)
          setInvestmentError('')
          setGameSessionReady(Boolean(sessionPromiseRef.current) && !gameOver)
        }}
      >×</button>

      {investmentEconomySessionId ? (
        <>
          <span className="eyebrow">DRISSNOW ECONOMY</span>
          <h2>Economy Session Running</h2>
          <p className="account-description">
            Your investment is active. Live rates and compounded balance update from the server.
          </p>

          <CollatzRateVisualizer sessionId={investmentEconomySessionId} />

          <button
            type="button"
            className="account-submit"
            onClick={() => {
              setInvestmentModalOpen(false)
              setGameSessionReady(true)
            }}
          >
            Continue to Game
          </button>
        </>
      ) : (
        <>
          <div className="visible-trading-position">
            <span className="trading-position-label">TRADING POSITION</span>
            <fieldset className="trading-position-fieldset" disabled={investmentLoading}>
              <legend>Trading position</legend>
              <label>
                <input type="radio" name="trading-position" value="odd"
                  checked={tradingPosition === 'odd'}
                  onChange={() => setTradingPosition('odd')} />
                ODD
              </label>
              <label>
                <input type="radio" name="trading-position" value="even"
                  checked={tradingPosition === 'even'}
                  onChange={() => setTradingPosition('even')} />
                EVEN
              </label>
            </fieldset>
          </div>

          <div className="investment-wallet-advanced-row">
            <div className="investment-wallet-select-field">
              <label htmlFor="investment-wallet">SELECT WALLET</label>
          <select
            id="investment-wallet"
            value={investmentWalletId}
            onChange={event => {
              const selected = investmentWallets.find(
                item => String(item.id) === event.target.value
              )
              if (selected) {
                setInvestmentWalletId(selected.id)
                setInvestmentWalletBalance(String(selected.balance ?? '0.00'))
                setInvestmentCurrency(selected.currency || 'KES')
              }
            }}
          >
            {investmentWallets.map(wallet => (
              <option key={wallet.id} value={wallet.id}>
                {wallet.wallet_name} ({String(wallet.wallet_type).toUpperCase()})
                {' — '}
                {wallet.currency} {Number(wallet.balance).toFixed(2)}
              </option>
            ))}
          </select>
            </div>
            <div className="investment-advanced-slot">
              
            </div>
          </div>

          <div className="investment-input-balance-row">
            <div className="investment-amount-field">
          <label htmlFor="investment-amount">
            Investment amount ({investmentCurrency})
          </label>

          <input
            id="investment-amount"
            autoFocus
            type="number"
            min="0.01"
            step="0.01"
            value={investmentAmount}
            onChange={event => setInvestmentAmount(event.target.value)}
            placeholder="Enter amount"
            disabled={investmentLoading}
            required
          />
            </div>
<div className="investment-wallet-balance">
            <span>AVAILABLE WALLET BALANCE</span>
            <strong>
              {investmentCurrency} {Number(investmentWalletBalance).toLocaleString(undefined, {
                minimumFractionDigits: 2,
                maximumFractionDigits: 2
              })}
            </strong>
          </div>
          </div>



          <section className="investment-quick-risk">
            <div className="investment-risk-heading">
              <label htmlFor="investment-risk">Risk per 5-second period</label>
              <strong>{riskPercent}%</strong>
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
            />
            <div className="investment-risk-limits">
              <span>1% · Lower</span>
              <span>100% · Maximum</span>
            </div>
            <p>
              At {riskPercent}% risk, up to{' '}
              <strong>{investmentCurrency} {(Math.max(0, Number(investmentAmount) || 0) * riskPercent / 100).toFixed(2)}</strong>
              {' '}of the current balance is exposed per active period.
              Losses can compound.
            </p>
          </section>

          <details className="investment-advanced">
            <summary>Advanced settings <span>Fairness</span></summary>

            

            <ProvablyFairPanel
              commitment={commitment}
              clientSeed={clientSeed}
              loading={fairnessLoading}
              error={fairnessError}
              onRefresh={prepareFairness}
            />
          </details>


          {investmentError && (
            <p className="account-error" role="alert">{investmentError}</p>
          )}

          {Number(investmentWalletBalance) <= 0 && (
            <p className="account-error">
              Your wallet has no funds available. Deposit funds before starting.
            </p>
          )}

          <button
            type="submit"
            className="account-submit"
            disabled={investmentLoading || Number(investmentWalletBalance) <= 0}
          >
            {investmentLoading ? 'Starting...' : 'Start Economy Session'}
          </button>
        </>
      )}
    </form>
  </div>
)}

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
