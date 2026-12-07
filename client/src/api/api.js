const ANONYMOUS_ID_KEY = 'drissnow-anonymous-player-id'
const AUTH_TOKEN_KEY = 'drissnow-auth-token'
const AUTH_USER_KEY = 'drissnow-auth-user'

function createUUID() {
  if (crypto.randomUUID) {
    return crypto.randomUUID()
  }

  const bytes = crypto.getRandomValues(new Uint8Array(16))

  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80

  const hex = Array.from(bytes, byte =>
    byte.toString(16).padStart(2, '0')
  )

  return [
    hex.slice(0, 4).join(''),
    hex.slice(4, 6).join(''),
    hex.slice(6, 8).join(''),
    hex.slice(8, 10).join(''),
    hex.slice(10, 16).join('')
  ].join('-')
}

export function getAnonymousPlayerId() {
  let playerId = localStorage.getItem(ANONYMOUS_ID_KEY)

  if (!playerId) {
    playerId = createUUID()
    localStorage.setItem(ANONYMOUS_ID_KEY, playerId)
  }

  return playerId
}

export function getAuthToken() {
  return localStorage.getItem(AUTH_TOKEN_KEY)
}

export function getAuthUser() {
  try {
    const user = localStorage.getItem(AUTH_USER_KEY)
    return user ? JSON.parse(user) : null
  } catch {
    return null
  }
}

export function getActivePlayerId() {
  const token = getAuthToken()
  const user = getAuthUser()

  if (token && user?.playerId) {
    return user.playerId
  }

  return getAnonymousPlayerId()
}

export function saveAuthSession(data) {
  if (!data?.token || !data?.user?.playerId) {
    throw new Error('Invalid authentication response')
  }

  localStorage.setItem(AUTH_TOKEN_KEY, data.token)
  localStorage.setItem(AUTH_USER_KEY, JSON.stringify(data.user))
}

export function clearAuthSession() {
  localStorage.removeItem(AUTH_TOKEN_KEY)
  localStorage.removeItem(AUTH_USER_KEY)

  // Preserve the anonymous identity for this device.
  getAnonymousPlayerId()
}

export async function apiRequest(path, options = {}) {
  const headers = {
    'Content-Type': 'application/json',
    'X-Player-Id': getActivePlayerId(),
    ...options.headers
  }

  const token = getAuthToken()

  if (token) {
    headers.Authorization = `Bearer ${token}`
  }

  const response = await fetch(path, {
    ...options,
    headers
  })

  const responsePlayerId = response.headers.get('X-Player-Id')

  if (
    responsePlayerId &&
    !getAuthToken()
  ) {
    localStorage.setItem(ANONYMOUS_ID_KEY, responsePlayerId)
  }

  let data

  try {
    data = await response.json()
  } catch {
    throw new Error(`Invalid server response (${response.status})`)
  }

  if (!response.ok || data.success === false) {
    throw new Error(data.message || `Request failed (${response.status})`)
  }

  return data
}

// AUTHENTICATION

export function signup(email, password) {
  return apiRequest('/api/auth/signup', {
    method: 'POST',
    body: JSON.stringify({ email, password })
  })
}

export function signin(email, password) {
  return apiRequest('/api/auth/signin', {
    method: 'POST',
    body: JSON.stringify({ email, password })
  })
}

export function getCurrentAccount() {
  return apiRequest('/api/auth/me')
}

export function signout() {
  return apiRequest('/api/auth/signout', {
    method: 'POST'
  })
}

// FINANCIAL WALLETS

export function getWallet() {
  return apiRequest('/api/wallet')
}

export function createWallet(wallet_type, wallet_name) {
  return apiRequest('/api/wallet', {
    method: 'POST',
    body: JSON.stringify({ wallet_type, wallet_name })
  })
}

export function depositRealWallet(walletId, amount, idempotencyKey) {
  return apiRequest('/api/wallet/deposit', {
    method: 'POST',
    body: JSON.stringify({
      wallet_id: walletId,
      amount,
      idempotency_key: idempotencyKey
    })
  })
}

export function fundDemoWallet(walletId, idempotencyKey) {
  return apiRequest('/api/wallet/demo/top-up', {
    method: 'POST',
    body: JSON.stringify({
      wallet_id: walletId,
      idempotency_key: idempotencyKey
    })
  })
}

export function transferWallet(fromWalletId, toWalletId, amount, idempotencyKey) {
  return apiRequest('/api/wallet/transfer', {
    method: 'POST',
    body: JSON.stringify({
      from_wallet_id: fromWalletId,
      to_wallet_id: toWalletId,
      amount,
      idempotency_key: idempotencyKey
    })
  })
}

export function getWalletTransactions(walletId, limit = 50) {
  const params = new URLSearchParams({
    wallet_id: walletId,
    limit: String(limit)
  })
  return apiRequest(`/api/wallet/transactions?${params.toString()}`)
}

// DRISSNOW NATIVE TOKEN (DRN)

export function getNativeWallet(walletType = 'demo') {
  const params = new URLSearchParams({
    wallet_type: walletType
  })
  return apiRequest(`/api/wallet/native?${params.toString()}`)
}

export function getNativeWalletTransactions(
  walletType = 'demo',
  page = 1,
  limit = 20
) {
  const params = new URLSearchParams({
    wallet_type: walletType,
    page: String(page),
    limit: String(limit)
  })
  return apiRequest(`/api/wallet/native/transactions?${params.toString()}`)
}

export function getNativeTokenMarketRate(walletType = 'demo') {
  const params = new URLSearchParams({ wallet_type: walletType })
  return apiRequest(`/api/wallet/native/market-rate?${params.toString()}`)
}

export function getNativeTokenMarketHistory(walletType = 'demo', period = 'all') {
  const params = new URLSearchParams({ wallet_type: walletType })

  if (typeof period === 'number' || /^\\d+$/.test(String(period))) {
    params.set('minutes', String(period))
  } else {
    params.set('range', String(period))
  }

  return apiRequest(`/api/wallet/native/market-history?${params.toString()}`)
}

export function swapNativeToken(walletId, side, amount, idempotencyKey) {
  return apiRequest('/api/wallet/native/swap', {
    method: 'POST',
    body: JSON.stringify({
      wallet_id: walletId,
      side,
      amount,
      idempotency_key: idempotencyKey
    })
  })
}


export function getBackedDrnInventory(walletType = 'demo') {
  const params = new URLSearchParams({ wallet_type: walletType })
  return apiRequest(`/api/wallet/backed-drn?${params.toString()}`)
}

export function sellBackedDrn(walletId, amount, idempotencyKey) {
  return apiRequest('/api/wallet/backed-drn/sell', {
    method: 'POST',
    body: JSON.stringify({
      wallet_id: walletId,
      amount,
      idempotency_key: idempotencyKey
    })
  })
}

// PEANUT CREDITS

export function getCredits() {
  return apiRequest('/api/credits')
}

export function useCredit() {
  return apiRequest('/api/credits/use', {
    method: 'POST'
  })
}

export function redeemCreditCode(code) {
  return apiRequest('/api/credits/redeem', {
    method: 'POST',
    body: JSON.stringify({ code })
  })
}

export function claimMilestone(value, gameSessionId) {
  return apiRequest('/api/credits/milestones', {
    method: 'POST',
    body: JSON.stringify({ value, gameSessionId })
  })
}

export function startGameSession(
  initialAmount,
  walletId,
  tradingPosition,
  commitmentId,
  clientSeed,
  riskPercent = 12
) {
  return apiRequest('/api/credits/game/start', {
    method: 'POST',
    body: JSON.stringify({
      initialAmount,
      wallet_id: walletId,
      tradingPosition,
      commitmentId,
      clientSeed,
      riskPercent
    })
  })
}

export function recordMergeEvent(sessionId, eventId, mergedTile) {
  return apiRequest('/api/credits/game/merge-events', {
    method: 'POST',
    body: JSON.stringify({ sessionId, eventId, mergedTile })
  })
}

export function recordMoveEvent(sessionId, eventId, mergeCount, mergedTiles = []) {
  return apiRequest('/api/credits/game/move-events', {
    method: 'POST',
    body: JSON.stringify({ sessionId, eventId, mergeCount, mergedTiles })
  })
}

export function getCurrentGameSession() {
  return apiRequest('/api/credits/game/current')
}

export function saveGameState(sessionId, board, score, won, gameOver) {
  return apiRequest('/api/credits/game/state', {
    method: 'PUT',
    body: JSON.stringify({
      sessionId,
      board,
      score,
      won,
      gameOver
    })
  })
}

export function claimScoreGas(score, sessionId) {
  return apiRequest('/api/credits/game/score-gas', {
    method: 'POST',
    body: JSON.stringify({
      score,
      sessionId
    })
  })
}

export function claimScoreBonus(score, sessionId) {
  return apiRequest('/api/credits/score-bonus', {
    method: 'POST',
    body: JSON.stringify({
      score,
      sessionId
    })
  })
}
// ECONOMY

export function getEconomyConfig() {
  return apiRequest('/api/features/economy/config')
}

export function startEconomy(initialBalance, durationSeconds, forceNew = false) {
  return apiRequest('/api/features/economy/start', {
    method: 'POST',
    body: JSON.stringify({
      initialBalance,
      durationSeconds,
      forceNew
    })
  })
}

export function getCurrentEconomy() {
  return apiRequest('/api/features/economy/current', {
    method: 'POST',
    body: JSON.stringify({})
  })
}

export function resumeEconomy(sessionId) {
  return apiRequest('/api/features/economy/resume', {
    method: 'POST',
    body: JSON.stringify({ sessionId })
  })
}

export function getEconomySession(sessionId) {
  return apiRequest('/api/features/economy/session', {
    method: 'POST',
    body: JSON.stringify({ sessionId })
  })
}

export function saveEconomySnapshot(sessionId) {
  return apiRequest('/api/features/economy/snapshot', {
    method: 'POST',
    body: JSON.stringify({ sessionId })
  })
}

export function getEconomySnapshots(sessionId) {
  return apiRequest('/api/features/economy/snapshots', {
    method: 'POST',
    body: JSON.stringify({ sessionId })
  })
}

export function settleEconomy(sessionId) {
  return apiRequest('/api/features/economy/settle', {
    method: 'POST',
    body: JSON.stringify({ sessionId })
  })
}



// ADMIN GAME EXPLORER

export function getAdminGameExplorerOverview() {
  return apiRequest('/api/game-explorer/admin/overview')
}

export function getAdminGameExplorerHistory(page = 1, limit = 10, search = '') {
  const params = new URLSearchParams({ page, limit })
  if (search) params.set('search', search)

  return apiRequest(`/api/game-explorer/admin/history?${params.toString()}`)
}

export function getAdminGameExplorerSession(sessionId) {
  return apiRequest(
    `/api/game-explorer/admin/session/${encodeURIComponent(sessionId)}`
  )
}


export function getAdminTreasury() {
  return apiRequest('/api/game-explorer/admin/treasury')
}

export function configureAdminTreasuryWallet(currency, walletType) {
  return apiRequest('/api/game-explorer/admin/treasury/wallet', {
    method: 'POST',
    body: JSON.stringify({ currency, walletType })
  })
}

export function createAdminTreasuryAdjustment(payload) {
  return apiRequest('/api/game-explorer/admin/treasury/adjustment', {
    method: 'POST',
    body: JSON.stringify(payload)
  })
}

// GAME EXPLORER

export function getGameExplorerOverview() {
  return apiRequest('/api/game-explorer/overview')
}

export function getGameExplorerHistory(page = 1, limit = 20) {
  const params = new URLSearchParams({ page, limit })
  return apiRequest(`/api/game-explorer/history?${params.toString()}`)
}

export function getGameExplorerSession(sessionId) {
  return apiRequest(
    `/api/game-explorer/session/${encodeURIComponent(sessionId)}`
  )
}

export function getCollatzRateState(sessionId) {
  return apiRequest('/api/features/economy/collatz/state', {
    method: 'POST',
    body: JSON.stringify({ sessionId })
  });
}

// ===== PROVABLY FAIR API =====

export async function createFairnessCommitment() {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);

  try {
    return await apiRequest('/api/credits/game/fairness/commit', {
      method: 'POST',
      signal: controller.signal
    });
  } catch (error) {
    if (error.name === 'AbortError') {
      throw new Error(
        'Fairness commitment timed out after 15 seconds. Check the backend and database.'
      );
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

export function generateClientSeed() {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);

  return Array.from(
    bytes,
    byte => byte.toString(16).padStart(2, '0')
  ).join('');
}

export function startProvablyFairGameSession(
  initialAmount,
  walletId,
  tradingPosition,
  commitmentId,
  clientSeed,
  riskPercent = 12
) {
  return apiRequest('/api/credits/game/start', {
    method: 'POST',
    body: JSON.stringify({
      initialAmount,
      wallet_id: walletId,
      tradingPosition,
      commitmentId,
      clientSeed,
      riskPercent
    })
  });
}


export function getGameSessionOutcomes(sessionId) {
  return apiRequest(
    `/api/credits/game/${encodeURIComponent(sessionId)}/outcomes`
  )
}
