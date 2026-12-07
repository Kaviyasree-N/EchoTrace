import React, { useState } from 'react';
import type { AuthUser } from '../types';

interface AuthScreenProps {
  onAuthenticated: (user: AuthUser, token: string) => void;
}

export default function AuthScreen({ onAuthenticated }: AuthScreenProps) {
  const [mode, setMode] = useState<'login' | 'signup'>('login');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    const cleanEmail = email.trim().toLowerCase();
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setErrorMsg('Please enter a valid email address.');
      return;
    }

    if (mode === 'signup') {
      if (name.trim().length < 2) {
        setErrorMsg('Please enter your caregiver name (at least 2 characters).');
        return;
      }
      if (password.length < 8) {
        setErrorMsg('Password must be at least 8 characters long.');
        return;
      }
      if (password !== confirmPassword) {
        setErrorMsg('Passwords do not match.');
        return;
      }
    } else if (!password) {
      setErrorMsg('Please enter your password.');
      return;
    }

    setIsSubmitting(true);
    try {
      const endpoint = mode === 'signup' ? '/api/auth/signup' : '/api/auth/login';
      const body =
        mode === 'signup'
          ? { name: name.trim(), email: cleanEmail, password }
          : { email: cleanEmail, password };

      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setErrorMsg(data.error || 'Authentication failed. Please check your credentials.');
        return;
      }

      if (data.user && data.token) {
        onAuthenticated(data.user, data.token);
      } else {
        setErrorMsg('Unexpected authentication response from server.');
      }
    } catch {
      setErrorMsg('Unable to reach EchoTrace server. Please ensure the backend is running.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div
      style={{
        minHeight: '100vh',
        backgroundColor: '#0d1117',
        color: '#e6edf3',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '24px',
        fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
      }}
    >
      <div
        style={{
          width: '100%',
          maxWidth: '430px',
          backgroundColor: '#161b22',
          border: '1px solid #30363d',
          borderRadius: '12px',
          padding: '28px',
          boxShadow: '0 20px 44px rgba(0, 0, 0, 0.55)',
          display: 'flex',
          flexDirection: 'column',
          gap: '20px',
        }}
      >
        {/* Brand Header */}
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '6px' }}>
            <span style={{ fontSize: '1.65rem' }}>🎧</span>
            <div>
              <h1 style={{ margin: 0, fontSize: '1.4rem', fontWeight: 700, color: '#ffffff', letterSpacing: '-0.02em' }}>
                EchoTrace
              </h1>
              <div style={{ fontSize: '0.78rem', color: '#8b949e' }}>
                Privacy-First Ambient Sound Memory · Caregiver Portal
              </div>
            </div>
          </div>
        </div>

        {/* Mode Switcher */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: '1fr 1fr',
            backgroundColor: '#0d1117',
            border: '1px solid #30363d',
            borderRadius: '8px',
            padding: '4px',
            gap: '4px',
          }}
        >
          <button
            type="button"
            onClick={() => {
              setMode('login');
              setErrorMsg(null);
            }}
            style={{
              backgroundColor: mode === 'login' ? '#21262d' : 'transparent',
              color: mode === 'login' ? '#ffffff' : '#8b949e',
              border: mode === 'login' ? '1px solid #30363d' : '1px solid transparent',
              borderRadius: '6px',
              padding: '8px 10px',
              fontSize: '0.84rem',
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            Sign In
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('signup');
              setErrorMsg(null);
            }}
            style={{
              backgroundColor: mode === 'signup' ? '#21262d' : 'transparent',
              color: mode === 'signup' ? '#ffffff' : '#8b949e',
              border: mode === 'signup' ? '1px solid #30363d' : '1px solid transparent',
              borderRadius: '6px',
              padding: '8px 10px',
              fontSize: '0.84rem',
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            Create Account
          </button>
        </div>

        <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
          {mode === 'signup' && (
            <div>
              <label
                htmlFor="auth-name"
                style={{ display: 'block', fontSize: '0.78rem', fontWeight: 600, color: '#c9d1d9', marginBottom: '6px' }}
              >
                Caregiver Name
              </label>
              <input
                id="auth-name"
                type="text"
                autoComplete="name"
                placeholder="e.g., Priya Sharma"
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
                style={{
                  width: '100%',
                  boxSizing: 'border-box',
                  backgroundColor: '#0d1117',
                  border: '1px solid #30363d',
                  borderRadius: '6px',
                  padding: '10px 12px',
                  color: '#e6edf3',
                  fontSize: '0.88rem',
                  outline: 'none',
                }}
              />
            </div>
          )}

          <div>
            <label
              htmlFor="auth-email"
              style={{ display: 'block', fontSize: '0.78rem', fontWeight: 600, color: '#c9d1d9', marginBottom: '6px' }}
            >
              Email Address
            </label>
            <input
              id="auth-email"
              type="email"
              autoComplete="email"
              placeholder="caregiver@example.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
              style={{
                width: '100%',
                boxSizing: 'border-box',
                backgroundColor: '#0d1117',
                border: '1px solid #30363d',
                borderRadius: '6px',
                padding: '10px 12px',
                color: '#e6edf3',
                fontSize: '0.88rem',
                outline: 'none',
              }}
            />
          </div>

          <div>
            <label
              htmlFor="auth-password"
              style={{ display: 'block', fontSize: '0.78rem', fontWeight: 600, color: '#c9d1d9', marginBottom: '6px' }}
            >
              Password {mode === 'signup' && <span style={{ color: '#8b949e', fontWeight: 400 }}>(min 8 characters)</span>}
            </label>
            <input
              id="auth-password"
              type="password"
              autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
              placeholder="••••••••"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
              style={{
                width: '100%',
                boxSizing: 'border-box',
                backgroundColor: '#0d1117',
                border: '1px solid #30363d',
                borderRadius: '6px',
                padding: '10px 12px',
                color: '#e6edf3',
                fontSize: '0.88rem',
                outline: 'none',
              }}
            />
          </div>

          {mode === 'signup' && (
            <div>
              <label
                htmlFor="auth-confirm-password"
                style={{ display: 'block', fontSize: '0.78rem', fontWeight: 600, color: '#c9d1d9', marginBottom: '6px' }}
              >
                Confirm Password
              </label>
              <input
                id="auth-confirm-password"
                type="password"
                autoComplete="new-password"
                placeholder="••••••••"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                required
                style={{
                  width: '100%',
                  boxSizing: 'border-box',
                  backgroundColor: '#0d1117',
                  border: '1px solid #30363d',
                  borderRadius: '6px',
                  padding: '10px 12px',
                  color: '#e6edf3',
                  fontSize: '0.88rem',
                  outline: 'none',
                }}
              />
            </div>
          )}

          {errorMsg && (
            <div
              role="alert"
              style={{
                backgroundColor: 'rgba(218, 54, 51, 0.14)',
                border: '1px solid #f85149',
                borderRadius: '6px',
                padding: '10px 12px',
                fontSize: '0.8rem',
                color: '#ffb3ba',
                lineHeight: 1.4,
              }}
            >
              {errorMsg}
            </div>
          )}

          <button
            type="submit"
            disabled={isSubmitting}
            style={{
              marginTop: '4px',
              backgroundColor: isSubmitting ? '#195b28' : '#238636',
              color: '#ffffff',
              border: '1px solid #2ea043',
              borderRadius: '8px',
              padding: '11px 16px',
              fontSize: '0.9rem',
              fontWeight: 600,
              cursor: isSubmitting ? 'wait' : 'pointer',
            }}
          >
            {isSubmitting
              ? mode === 'signup'
                ? 'Creating Caregiver Account…'
                : 'Signing In…'
              : mode === 'signup'
              ? 'Create Caregiver Account'
              : 'Sign In to EchoTrace'}
          </button>
        </form>

        <div
          style={{
            borderTop: '1px solid #21262d',
            paddingTop: '14px',
            fontSize: '0.75rem',
            color: '#8b949e',
            lineHeight: 1.45,
          }}
        >
          Each caregiver account has an isolated sound timeline, alert history, room configuration, and uploaded audio archive stored locally in SQLite. You can change your password anytime inside Settings once signed in.
        </div>
      </div>
    </div>
  );
}
