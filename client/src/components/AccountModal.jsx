
import { useEffect, useState } from 'react'
import {
  signin,
  signup,
  signout,
  saveAuthSession,
  clearAuthSession
} from '../api/api'

export default function AccountModal({
  account,
  onClose,
  onAuthenticated,
  onSignedOut
}) {
  const [mode, setMode] = useState(account ? 'account' : 'signin')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!error) return

    const timeout = setTimeout(() => {
      setError('')
    }, 5000)

    return () => clearTimeout(timeout)
  }, [error])

  async function handleSubmit(event) {
    event.preventDefault()

    setLoading(true)
    setError('')

    try {
      const response = mode === 'signup'
        ? await signup(email, password)
        : await signin(email, password)

      saveAuthSession(response)

      onAuthenticated(response.user)
    } catch (err) {
      setError(err.message || 'Authentication failed')
    } finally {
      setLoading(false)
    }
  }

  async function handleSignout() {
    setLoading(true)
    setError('')

    const request = signout()
    clearAuthSession()
    onSignedOut()

    try {
      await request
    } catch (err) {
      setError(err.message || 'Signed out locally; server signout failed')
    } finally {
      setLoading(false)
    }
  }

  return (
    <div
      className="account-backdrop"
      onClick={onClose}
    >
      <section
        className="account-modal"
        onClick={event => event.stopPropagation()}
      >
        <button
          className="account-close"
          onClick={onClose}
          aria-label="Close account"
        >
          ×
        </button>

        <span className="eyebrow">DRISSNOW ACCOUNT</span>

        {account ? (
          <>
            <h2>Your account</h2>

            <div className="account-details">
              <span>EMAIL ADDRESS</span>
              <strong>{account.email}</strong>

              <span>PLAYER ID</span>
              <small>{account.playerId}</small>

              <span>ACCOUNT STATUS</span>
              <strong className="account-active">
                Active
              </strong>
            </div>

            {error && (
              <p className="account-error">{error}</p>
            )}

            <button
              className="account-submit"
              onClick={handleSignout}
              disabled={loading}
            >
              {loading ? 'Signing out...' : 'Sign out'}
            </button>
          </>
        ) : (
          <>
            <h2>
              {mode === 'signup'
                ? 'Create account'
                : 'Welcome back'}
            </h2>

            <p className="account-description">
              {mode === 'signup'
                ? 'Create your Drissnow player account.'
                : 'Sign in to access your player account.'}
            </p>

            <form onSubmit={handleSubmit}>
              <label htmlFor="account-email">
                Email address
              </label>

              <input
                id="account-email"
                type="email"
                value={email}
                onChange={event => setEmail(event.target.value)}
                placeholder="you@example.com"
                autoComplete="email"
                required
              />

              <label htmlFor="account-password">
                Password
              </label>

              <input
                id="account-password"
                type="password"
                value={password}
                onChange={event => setPassword(event.target.value)}
                placeholder="At least 8 characters"
                autoComplete={
                  mode === 'signup'
                    ? 'new-password'
                    : 'current-password'
                }
                minLength={mode === 'signup' ? 8 : undefined}
                required
              />

              {error && (
                <p className="account-error">{error}</p>
              )}

              <button
                type="submit"
                className="account-submit"
                disabled={loading}
              >
                {loading
                  ? 'Please wait...'
                  : mode === 'signup'
                    ? 'Create account'
                    : 'Sign in'}
              </button>
            </form>

            <div className="account-switch">
              {mode === 'signup'
                ? 'Already have an account?'
                : "Don't have an account?"}

              <button
                type="button"
                onClick={() => {
                  setMode(mode === 'signup' ? 'signin' : 'signup')
                  setError('')
                }}
              >
                {mode === 'signup' ? 'Sign in' : 'Sign up'}
              </button>
            </div>
          </>
        )}
      </section>
    </div>
  )
}
