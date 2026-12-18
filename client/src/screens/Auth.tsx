import React, { useEffect, useRef, useState } from 'react';
import { AtSign, Check, Copy, KeyRound, Loader2, Lock, ShieldCheck, UserRound, X } from 'lucide-react';
import { useApp } from '../state';
import { api, ApiError } from '../lib/api';
import { Logo, Spinner } from '../components/ui';

type Mode = 'login' | 'register' | 'recover';

export function RecoveryPanel({ code, onDone }: { code: string; onDone: () => void }) {
  const [copied, setCopied] = useState(false);
  const [saved, setSaved] = useState(false);
  const copy = async () => {
    try { await navigator.clipboard.writeText(code); setCopied(true); setTimeout(() => setCopied(false), 1600); } catch { /* clipboard unavailable */ }
  };
  return (
    <div className="auth-card recovery-card">
      <div className="recovery-icon"><ShieldCheck size={26} /></div>
      <h2>Save your recovery code</h2>
      <p className="auth-sub">
        This code is the only way to reset your password and unlock your encrypted messages if you forget it.
        VYRO cannot recover it for you. Keep it somewhere safe and private.
      </p>
      <div className="recovery-code" aria-label="Recovery code">
        <code>{code}</code>
        <button type="button" className="btn btn-ghost btn-sm" onClick={copy}>
          {copied ? <Check size={15} /> : <Copy size={15} />} {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <label className="check-row">
        <input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} />
        <span>I saved my recovery code in a safe place</span>
      </label>
      <button className="btn btn-primary btn-block" disabled={!saved} onClick={onDone}>Continue to VYRO</button>
    </div>
  );
}

export function AuthScreen() {
  const { login, register, recover, toast } = useApp();
  const [mode, setMode] = useState<Mode>('login');
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [recoveryCode, setRecoveryCode] = useState<string | null>(null);
  const [check, setCheck] = useState<{ state: 'idle' | 'checking' | 'ok' | 'bad'; reason?: string | null }>({ state: 'idle' });
  const timer = useRef<any>(null);

  useEffect(() => {
    if (mode !== 'register') { setCheck({ state: 'idle' }); return; }
    const u = username.trim().toLowerCase();
    setCheck({ state: 'idle' });
    clearTimeout(timer.current);
    if (!u) return;
    if (!/^[a-z0-9_.]{3,20}$/.test(u)) { setCheck({ state: 'bad', reason: 'Use 3 to 20 characters: a-z, 0-9, dot or underscore.' }); return; }
    setCheck({ state: 'checking' });
    timer.current = setTimeout(async () => {
      try {
        const r = await api<{ available: boolean; reason: string | null }>('GET', '/api/auth/check-username?u=' + encodeURIComponent(u));
        setCheck(r.available ? { state: 'ok', reason: null } : { state: 'bad', reason: r.reason });
      } catch { setCheck({ state: 'idle' }); }
    }, 350);
    return () => clearTimeout(timer.current);
  }, [username, mode]);

  if (recoveryCode) {
    return (
      <div className="auth-page">
        <RecoveryPanel code={recoveryCode} onDone={() => { setRecoveryCode(null); setPassword(''); setConfirm(''); setCode(''); }} />
      </div>
    );
  }

  const switchMode = (m: Mode) => { setMode(m); setError(''); setPassword(''); setConfirm(''); };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (busy) return;
    const u = username.trim().toLowerCase();
    if (!u) { setError('Enter your username.'); return; }
    if (mode === 'register') {
      if (check.state === 'bad') { setError(check.reason || 'This username cannot be used.'); return; }
      if (password.length < 8) { setError('Password must have at least 8 characters.'); return; }
      if (password !== confirm) { setError('The two passwords do not match.'); return; }
    } else if (mode === 'recover') {
      if (!code.trim()) { setError('Enter your recovery code.'); return; }
      if (password.length < 8) { setError('New password must have at least 8 characters.'); return; }
      if (password !== confirm) { setError('The two passwords do not match.'); return; }
    } else if (!password) { setError('Enter your password.'); return; }
    setBusy(true);
    try {
      if (mode === 'login') {
        await login(u, password);
      } else if (mode === 'register') {
        const r = await register(u, displayName.trim() || u, password);
        setRecoveryCode(r.recoveryCode);
      } else {
        const r = await recover(u, code, password);
        setRecoveryCode(r.recoveryCode);
      }
    } catch (err: any) {
      if (err instanceof ApiError) setError(err.message);
      else if (err?.message === 'WRONG_SECRET') setError('This password cannot unlock your encryption keys.');
      else setError(err?.message || 'Something went wrong. Try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth-page">
      <div className="auth-hero">
        <Logo size={64} />
        <h1>VYRO</h1>
        <p>Private conversations. Real-time connection.</p>
      </div>
      <form className="auth-card" onSubmit={submit} noValidate>
        <div className="seg" role="tablist">
          <button type="button" role="tab" aria-selected={mode === 'login'} className={mode === 'login' ? 'on' : ''} onClick={() => switchMode('login')}>Sign in</button>
          <button type="button" role="tab" aria-selected={mode === 'register'} className={mode === 'register' ? 'on' : ''} onClick={() => switchMode('register')}>Create account</button>
          <button type="button" role="tab" aria-selected={mode === 'recover'} className={mode === 'recover' ? 'on' : ''} onClick={() => switchMode('recover')}>Recover</button>
        </div>

        {mode === 'register' && (
          <div className="field">
            <span className="field-label">Display name</span>
            <div className="input-wrap">
              <UserRound size={17} />
              <input value={displayName} onChange={(e) => setDisplayName(e.target.value)} placeholder="How friends see you" maxLength={40} autoComplete="name" />
            </div>
          </div>
        )}

        <div className="field">
          <span className="field-label">Username</span>
          <div className="input-wrap">
            <AtSign size={17} />
            <input value={username} onChange={(e) => setUsername(e.target.value.toLowerCase().replace(/\s/g, ''))} placeholder="yourname" autoCapitalize="none" autoCorrect="off" spellCheck={false} maxLength={20} autoComplete="username" />
            {mode === 'register' && check.state === 'checking' && <Loader2 size={16} className="spin" />}
            {mode === 'register' && check.state === 'ok' && <Check size={16} className="ok-ico" />}
            {mode === 'register' && check.state === 'bad' && <X size={16} className="bad-ico" />}
          </div>
          {mode === 'register' && (
            <span className={'field-hint ' + (check.state === 'bad' ? 'hint-bad' : check.state === 'ok' ? 'hint-ok' : '')}>
              {check.state === 'ok' ? '@' + username.trim().toLowerCase() + ' is available' : check.state === 'bad' ? check.reason : 'Your username is your public identity. No phone number needed.'}
            </span>
          )}
        </div>

        {mode === 'recover' && (
          <div className="field">
            <span className="field-label">Recovery code</span>
            <div className="input-wrap">
              <KeyRound size={17} />
              <input value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} placeholder="VYRO-XXXXX-XXXXX-XXXXX-XXXXX" autoCapitalize="characters" spellCheck={false} autoComplete="off" />
            </div>
          </div>
        )}

        <div className="field">
          <span className="field-label">{mode === 'recover' ? 'New password' : 'Password'}</span>
          <div className="input-wrap">
            <Lock size={17} />
            <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder={mode === 'login' ? 'Your password' : 'At least 8 characters'} autoComplete={mode === 'login' ? 'current-password' : 'new-password'} maxLength={128} />
          </div>
        </div>

        {mode !== 'login' && (
          <div className="field">
            <span className="field-label">Confirm password</span>
            <div className="input-wrap">
              <Lock size={17} />
              <input type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} placeholder="Type it again" autoComplete="new-password" maxLength={128} />
            </div>
          </div>
        )}

        {error && <div className="form-error" role="alert">{error}</div>}

        <button type="submit" className="btn btn-primary btn-block btn-lg" disabled={busy}>
          {busy ? <Spinner size={18} /> : mode === 'login' ? 'Sign in' : mode === 'register' ? 'Create account' : 'Reset password & sign in'}
        </button>

        <p className="auth-note">
          {mode === 'login'
            ? 'Your messages are end-to-end encrypted. Your password unlocks your private key on this device.'
            : 'Your password protects your private encryption key. VYRO cannot read your chats.'}
        </p>
      </form>
    </div>
  );
}

export function UnlockScreen() {
  const { unlock, logout, me, toast } = useApp();
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      await unlock(password);
      toast('Encryption keys unlocked.', 'ok');
    } catch (err: any) {
      const code = err?.code || err?.message;
      if (code === 'WRONG_SECRET' || code === 'INVALID_PASSWORD' || code === 'KEY_UNLOCK') setError('That password did not unlock your keys.');
      else if (err instanceof ApiError) setError(err.message);
      else setError('Could not unlock. Try again.');
    } finally { setBusy(false); }
  };
  return (
    <div className="auth-page">
      <div className="auth-hero">
        <Logo size={56} />
        <h1>Welcome back{me ? ', ' + me.displayName.split(' ')[0] : ''}</h1>
        <p>Enter your password to unlock your encrypted chats on this device.</p>
      </div>
      <form className="auth-card" onSubmit={submit}>
        <div className="field">
          <span className="field-label">Password</span>
          <div className="input-wrap">
            <Lock size={17} />
            <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Your password" autoFocus autoComplete="current-password" />
          </div>
        </div>
        {error && <div className="form-error" role="alert">{error}</div>}
        <button type="submit" className="btn btn-primary btn-block btn-lg" disabled={busy || !password}>{busy ? <Spinner size={18} /> : 'Unlock'}</button>
        <button type="button" className="btn btn-ghost btn-block" onClick={() => logout()}>Sign out instead</button>
        <p className="auth-note">You can also sign in with your recovery code from the sign-in screen if you forgot your password.</p>
      </form>
    </div>
  );
}

export function SuspendedNotice() {
  const { me, logout } = useApp();
  return (
    <div className="auth-page">
      <div className="auth-card">
        <div className="recovery-icon warn"><ShieldCheck size={26} /></div>
        <h2>Account suspended</h2>
        <p className="auth-sub">This account is suspended{me?.suspendedReason ? ': ' + me.suspendedReason : '.'} You cannot send messages or use calling while it is suspended.</p>
        <button className="btn btn-primary btn-block" onClick={() => logout()}>Sign out</button>
      </div>
    </div>
  );
}
