import { Component, type ErrorInfo, type ReactNode } from 'react'
import { BG, TEAL, MUTED } from '../theme'

interface Props {
  children: ReactNode
  screenName?: string
  onReset?: () => void
}

interface State {
  error: Error | null
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null }

  static getDerivedStateFromError(error: Error): State {
    return { error }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(`[ErrorBoundary] ${this.props.screenName ?? 'unknown'} crashed:`, error, info)
  }

  handleReset = () => {
    this.setState({ error: null })
    this.props.onReset?.()
  }

  handleReload = () => {
    window.location.reload()
  }

  render() {
    if (!this.state.error) return this.props.children

    return (
      <div style={{
        background: BG,
        minHeight: '100vh',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '24px',
        textAlign: 'center',
      }}>
        <div style={{ fontSize: 40, marginBottom: 16 }}>⚠️</div>
        <div style={{ fontSize: 18, fontWeight: 500, color: '#fff', marginBottom: 8 }}>
          Something went wrong
        </div>
        <div style={{ fontSize: 13, color: MUTED, marginBottom: 20, maxWidth: 320 }}>
          {this.props.screenName ? `${this.props.screenName} hit an error.` : 'The screen hit an error.'} Try going back, or reload the app.
        </div>
        <div style={{ fontSize: 11, color: 'rgba(255,255,255,0.3)', marginBottom: 24, maxWidth: 320, wordBreak: 'break-word' }}>
          {this.state.error.message}
        </div>
        <div style={{ display: 'flex', gap: 12 }}>
          {this.props.onReset && (
            <button
              onClick={this.handleReset}
              style={{
                padding: '10px 20px',
                borderRadius: 8,
                border: `1px solid ${TEAL}`,
                background: 'transparent',
                color: TEAL,
                fontSize: 14,
                cursor: 'pointer',
              }}
            >
              Go back
            </button>
          )}
          <button
            onClick={this.handleReload}
            style={{
              padding: '10px 20px',
              borderRadius: 8,
              border: 'none',
              background: TEAL,
              color: '#000',
              fontSize: 14,
              fontWeight: 500,
              cursor: 'pointer',
            }}
          >
            Reload app
          </button>
        </div>
      </div>
    )
  }
}
