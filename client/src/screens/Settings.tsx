import React, { useEffect, useRef, useState } from 'react';
import {
  Bell, BellRing, Camera, Check, ChevronRight, Copy, Eye, KeyRound, Languages, Lock, LogOut, Monitor, Moon, ShieldCheck,
  Smartphone, Sun, Trash2, UserRound, UserX, Palette, Info, RefreshCw, Ban,
} from 'lucide-react';
import { useApp } from '../state';
import { api } from '../lib/api';
import { Avatar, Field, Modal, Spinner, SwitchRow, Toggle } from '../components/ui';
import { cx, formatListTime, timeAgo } from '../lib/util';

interface Session { id: string; device: string; createdAt: number; lastActiveAt: number; current: boolean; }

export function SettingsScreen({ onOpenAdmin }: { onOpenAdmin: () => void }) {
  const app = useApp();
  const {
    me, config, updateProfile, uploadAvatar, updateSettings, updatePrivacy, changePassword, deleteAccount, logout,
    enablePush, disablePush, pushState, checkPush, toast, refreshMe,
  } = app;
  const [displayName, setDisplayName] = useState(me?.displayName || '');
  const [bio, setBio] = useState(me?.bio || '');
  const [savingProfile, setSavingProfile] = useState(false);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [blocked, setBlocked] = useState<any[]>([]);
  const [pwOpen, setPwOpen] = useState(false);
  const [delOpen, setDelOpen] = useState(false);
  const [pushBusy, setPushBusy] = useState(false);
  const avatarRef = useRef<HTMLInputElement>(null);

  useEffect(() => { setDisplayName(me?.displayName || ''); setBio(me?.bio || ''); }, [me?.displayName, me?.bio]);
  const loadSessions = () => api<{ sessions: Session[] }>('GET', '/api/me/sessions').then((r) => setSessions(r.sessions)).catch(() => {});
  const loadBlocked = () => api<{ users: any[] }>('GET', '/api/users/blocks/list').then((r) => setBlocked(r.users)).catch(() => {});
  useEffect(() => { loadSessions(); loadBlocked(); checkPush(); }, [checkPush]);

  if (!me) return null;
  const dirty = displayName.trim() !== me.displayName || bio.trim() !== me.bio;
  const langs = Object.entries(config?.languages || { en: 'English' }).sort((a, b) => a[1].localeCompare(b[1]));

  const saveProfile = async () => {
    if (!displayName.trim()) { toast('Display name cannot be empty.', 'error'); return; }
    setSavingProfile(true);
    try { await updateProfile({ displayName: displayName.trim(), bio: bio.trim() }); toast('Profile saved.', 'ok'); }
    catch (e: any) { toast(e?.message || 'Could not save your profile.', 'error'); }
    finally { setSavingProfile(false); }
  };
  const onAvatar = async (f: File | null) => {
    if (!f) return;
    if (!/^image\/(jpeg|png|webp|gif)$/.test(f.type)) { toast('Use a JPEG, PNG, WebP or GIF image.', 'error'); return; }
    if (f.size > (config?.maxAvatarBytes || 5 * 1024 * 1024)) { toast('Image is too large (max 5 MB).', 'error'); return; }
    try { await uploadAvatar(f); toast('Profile photo updated.', 'ok'); }
    catch (e: any) { toast(e?.message || 'Could not upload the photo.', 'error'); }
  };
  const doPush = async (enable: boolean) => {
    setPushBusy(true);
    try {
      if (enable) { await enablePush(); toast('Push notifications are on for this device.', 'ok'); }
      else { await disablePush(); toast('Push notifications are off for this device.', 'ok'); }
    } catch (e: any) { toast(e?.message || 'Could not change notification settings.', 'error'); }
    finally { setPushBusy(false); }
  };
  const revoke = async (s: Session) => {
    try { await api('DELETE', '/api/me/sessions/' + s.id); if (s.current) { await logout(); return; } toast('Device signed out.', 'ok'); loadSessions(); }
    catch (e: any) { toast(e?.message || 'Could not sign out that device.', 'error'); }
  };
  const revokeOthers = async () => {
    try { await api('DELETE', '/api/me/sessions'); toast('Other devices signed out.', 'ok'); loadSessions(); }
    catch (e: any) { toast(e?.message || 'Could not sign out other devices.', 'error'); }
  };
  const unblock = async (u: any) => {
    try { await api('DELETE', '/api/users/blocks/' + u.id); setBlocked((b) => b.filter((x) => x.id !== u.id)); toast(`Unblocked @${u.username}.`, 'ok'); }
    catch (e: any) { toast(e?.message || 'Could not unblock.', 'error'); }
  };

  return (
    <div className="page-pane">
      <div className="pane-head"><div><h2>Settings</h2><span className="pane-sub">@{me.username} · VYRO {config?.version || '1.0.0'}</span></div></div>
      <div className="page-scroll settings-scroll">

        {/* profile */}
        <section className="card settings-card">
          <div className="profile-head">
            <button className="avatar-upload" onClick={() => avatarRef.current?.click()} title="Change profile photo" aria-label="Change profile photo">
              <Avatar user={{ id: me.id, displayName: me.displayName, avatar: me.avatar }} size={72} />
              <span className="avatar-edit"><Camera size={14} /></span>
            </button>
            <input ref={avatarRef} type="file" hidden accept="image/jpeg,image/png,image/webp,image/gif" onChange={(e) => { onAvatar(e.target.files?.[0] || null); e.target.value = ''; }} />
            <div>
              <div className="profile-name">{me.displayName}</div>
              <div className="profile-handle">@{me.username}</div>
              {me.role !== 'user' && <span className="role-badge">{me.role}</span>}
            </div>
            {me.avatar && <button className="btn btn-ghost btn-sm" onClick={() => updateProfile({ avatar: null }).catch(() => toast('Could not remove photo.', 'error'))}>Remove photo</button>}
          </div>
          <div className="form-grid">
            <Field label="Display name"><input className="input" value={displayName} onChange={(e) => setDisplayName(e.target.value)} maxLength={40} /></Field>
            <Field label="Bio"><textarea className="textarea" rows={2} value={bio} onChange={(e) => setBio(e.target.value)} maxLength={200} placeholder="A few words about you" /></Field>
            <button className="btn btn-primary btn-sm align-start" disabled={!dirty || savingProfile} onClick={saveProfile}>{savingProfile ? <Spinner size={14} /> : 'Save profile'}</button>
          </div>
        </section>

        {/* appearance & language */}
        <section className="card settings-card">
          <h3><Palette size={17} /> Appearance & language</h3>
          <div className="row-item">
            <div className="row-text"><div className="row-title">Theme</div><div className="row-sub">Choose light, dark or follow your device</div></div>
            <div className="seg small">
              <button className={cx(me.settings.theme === 'light' && 'on')} onClick={() => updateSettings({ theme: 'light' }).catch(() => {})}><Sun size={14} /> Light</button>
              <button className={cx(me.settings.theme === 'dark' && 'on')} onClick={() => updateSettings({ theme: 'dark' }).catch(() => {})}><Moon size={14} /> Dark</button>
              <button className={cx(me.settings.theme === 'system' && 'on')} onClick={() => updateSettings({ theme: 'system' }).catch(() => {})}><Monitor size={14} /> Auto</button>
            </div>
          </div>
          <div className="row-item">
            <div className="row-text"><div className="row-title"><Languages size={15} /> Translation language</div><div className="row-sub">Messages are translated into this language when you ask for a translation.</div></div>
            <select className="select" value={me.settings.language} onChange={(e) => updateSettings({ language: e.target.value }).catch(() => {})} aria-label="Translation language">
              {langs.map(([code, name]) => <option key={code} value={code}>{name}</option>)}
            </select>
          </div>
          <SwitchRow
            title="Translate incoming messages automatically"
            text="When this is on, text messages you receive are translated automatically into your language. Translation sends the decrypted text of those messages to a translation service — by default Google Translate. VYRO's own server never sees your message text. Turn this off if you prefer to translate only message by message."
            checked={me.settings.autoTranslate}
            onChange={(v) => updateSettings({ autoTranslate: v }).catch(() => {})}
          />
        </section>

        {/* privacy */}
        <section className="card settings-card">
          <h3><Eye size={17} /> Privacy</h3>
          <div className="row-item">
            <div className="row-text"><div className="row-title">Last seen &amp; online</div><div className="row-sub">Who can see when you were last online</div></div>
            <select className="select" value={me.privacy.lastSeen} onChange={(e) => updatePrivacy({ lastSeen: e.target.value as any }).catch(() => {})} aria-label="Last seen privacy">
              <option value="everyone">Everyone</option><option value="contacts">My contacts</option><option value="nobody">Nobody</option>
            </select>
          </div>
          <SwitchRow title="Read receipts" text="When off, people do not see when you read their messages. You also will not see theirs." checked={me.privacy.readReceipts} onChange={(v) => updatePrivacy({ readReceipts: v }).catch(() => {})} />
          <SwitchRow title="Typing indicator" text="Let people see when you are typing." checked={me.privacy.showTyping} onChange={(v) => updatePrivacy({ showTyping: v }).catch(() => {})} />
          <div className="row-item">
            <div className="row-text"><div className="row-title">Status privacy</div><div className="row-sub">Default audience for new status updates</div></div>
            <select className="select" value={me.privacy.statusPrivacy} onChange={(e) => updatePrivacy({ statusPrivacy: e.target.value as any }).catch(() => {})} aria-label="Status privacy">
              <option value="contacts">My contacts</option><option value="everyone">Everyone</option>
            </select>
          </div>
          <div className="row-item">
            <div className="row-text"><div className="row-title">Who can add me to groups</div><div className="row-sub">“My contacts” are people who share a chat with you</div></div>
            <select className="select" value={me.privacy.addToGroups} onChange={(e) => updatePrivacy({ addToGroups: e.target.value as any }).catch(() => {})} aria-label="Group privacy">
              <option value="contacts">My contacts</option><option value="everyone">Everyone</option>
            </select>
          </div>
          <p className="fine-print"><ShieldCheck size={13} /> Your email and authentication data are never shown to other users. Your username is your public identity.</p>
        </section>

        {/* notifications */}
        <section className="card settings-card">
          <h3><Bell size={17} /> Notifications</h3>
          <div className="row-item">
            <div className="row-text">
              <div className="row-title">Push notifications on this device</div>
              <div className="row-sub">
                {pushState === 'unsupported' ? 'This browser does not support push notifications. In-app sound and desktop notifications still work while VYRO is open.'
                  : pushState === 'enabled' ? 'On. Notifications never show message text on the lock screen or in the notification body.'
                    : 'Off. Turn on to get notified about new messages, calls and missed calls when VYRO is closed.'}
              </div>
            </div>
            {pushState !== 'unsupported' && (
              <button className="btn btn-sm btn-primary" disabled={pushBusy || pushState === 'unknown'} onClick={() => doPush(pushState !== 'enabled')}>
                {pushBusy ? <Spinner size={14} /> : pushState === 'enabled' ? 'Turn off' : 'Turn on'}
              </button>
            )}
          </div>
          <SwitchRow title="Message notifications" text="Alerts for new private and group messages." checked={me.settings.notifyMessages} onChange={(v) => updateSettings({ notifyMessages: v }).catch(() => {})} />
          <SwitchRow title="Call notifications" text="Incoming and missed call alerts." checked={me.settings.notifyCalls} onChange={(v) => updateSettings({ notifyCalls: v }).catch(() => {})} />
          <SwitchRow title="Status notifications" text="Tell me when contacts post a new status." checked={me.settings.notifyStatus} onChange={(v) => updateSettings({ notifyStatus: v }).catch(() => {})} />
          <p className="fine-print"><Lock size={13} /> Notification content is private by design: pushes say “New message” or “Missed call”, never the message itself. The server cannot read encrypted messages.</p>
        </section>

        {/* security */}
        <section className="card settings-card">
          <h3><ShieldCheck size={17} /> Security</h3>
          <div className="row-item">
            <div className="row-text"><div className="row-title">End-to-end encryption</div><div className="row-sub">Active on this device. Chats and files use libsodium (X25519 + XSalsa20-Poly1305). The server stores only ciphertext.</div></div>
            <span className="pill ok"><Check size={13} /> Active</span>
          </div>
          <div className="row-item">
            <div className="row-text"><div className="row-title">Password</div><div className="row-sub">Changing your password re-wraps your private key. Recovery code stays valid until you use it.</div></div>
            <button className="btn btn-ghost btn-sm" onClick={() => setPwOpen(true)}><KeyRound size={14} /> Change</button>
          </div>
          <div className="row-item">
            <div className="row-text"><div className="row-title">Signed-in devices</div><div className="row-sub">Sessions where your account is active</div></div>
            <button className="btn btn-ghost btn-sm" onClick={loadSessions}><RefreshCw size={14} /> Refresh</button>
          </div>
          <div className="session-list">
            {sessions.map((s) => (
              <div key={s.id} className="session-row">
                <Smartphone size={16} />
                <div className="user-row-text">
                  <div className="user-row-name">{s.device || 'Unknown device'} {s.current && <span className="pill">This device</span>}</div>
                  <div className="user-row-sub">Active {timeAgo(s.lastActiveAt)} · signed in {formatListTime(s.createdAt)}</div>
                </div>
                <button className="btn btn-ghost btn-sm" onClick={() => revoke(s)}>{s.current ? 'Sign out' : 'Revoke'}</button>
              </div>
            ))}
            {sessions.length > 1 && <button className="btn btn-danger-ghost btn-sm" onClick={revokeOthers}>Sign out all other devices</button>}
          </div>
          <p className="fine-print">Your private key is unlocked with your password on each device. If you forgot your password, use your recovery code on the sign-in screen to regain access and decrypt your chats.</p>
        </section>

        {/* blocked */}
        <section className="card settings-card">
          <h3><UserX size={17} /> Blocked users</h3>
          {!blocked.length && <p className="fine-print">You have not blocked anyone. Block someone from their profile or from a chat.</p>}
          {blocked.map((u) => (
            <div key={u.id} className="user-row">
              <Avatar user={u} size={38} />
              <div className="user-row-text"><div className="user-row-name">{u.displayName}</div><div className="user-row-sub">@{u.username}</div></div>
              <button className="btn btn-ghost btn-sm" onClick={() => unblock(u)}>Unblock</button>
            </div>
          ))}
        </section>

        {/* staff */}
        {me.role !== 'user' && (
          <section className="card settings-card">
            <h3><ShieldCheck size={17} /> Administration</h3>
            <div className="row-item">
              <div className="row-text"><div className="row-title">Moderation &amp; service health</div><div className="row-sub">Review reports, manage accounts, view operational metrics. Message content stays encrypted and is not visible here.</div></div>
              <button className="btn btn-primary btn-sm" onClick={onOpenAdmin}>Open console <ChevronRight size={14} /></button>
            </div>
          </section>
        )}

        <section className="card settings-card">
          <div className="row-item">
            <div className="row-text"><div className="row-title">About VYRO</div><div className="row-sub">Version {config?.version || '1.0.0'} · Global encrypted messaging</div></div>
            <span className="pill"><Info size={13} /> PWA</span>
          </div>
          <div className="settings-danger">
            <button className="btn btn-ghost" onClick={() => logout()}><LogOut size={16} /> Sign out</button>
            <button className="btn btn-danger-ghost" onClick={() => setDelOpen(true)}><Trash2 size={16} /> Delete account</button>
          </div>
        </section>
        <p className="fine-print center">VYRO · Private by design</p>
      </div>

      <ChangePasswordModal open={pwOpen} onClose={() => setPwOpen(false)} onSubmit={changePassword} onDone={() => { setPwOpen(false); toast('Password changed. Other devices were signed out.', 'ok'); }} />
      <DeleteAccountModal open={delOpen} onClose={() => setDelOpen(false)} onSubmit={deleteAccount} />
    </div>
  );
}

function ChangePasswordModal({ open, onClose, onSubmit, onDone }: { open: boolean; onClose: () => void; onSubmit: (c: string, n: string) => Promise<void>; onDone: () => void }) {
  const { toast } = useApp();
  const [cur, setCur] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { if (open) { setCur(''); setNext(''); setConfirm(''); setError(''); } }, [open]);
  const submit = async () => {
    setError('');
    if (next.length < 8) { setError('New password must have at least 8 characters.'); return; }
    if (next !== confirm) { setError('The new passwords do not match.'); return; }
    setBusy(true);
    try { await onSubmit(cur, next); onDone(); }
    catch (e: any) { setError(e?.message || 'Could not change password.'); }
    finally { setBusy(false); }
  };
  return (
    <Modal open={open} onClose={onClose} title="Change password" footer={(
      <><button className="btn btn-ghost" onClick={onClose}>Cancel</button><button className="btn btn-primary" disabled={busy || !cur || !next} onClick={submit}>{busy ? <Spinner size={16} /> : 'Change password'}</button></>
    )}>
      <div className="form-grid">
        <Field label="Current password"><input className="input" type="password" value={cur} onChange={(e) => setCur(e.target.value)} autoComplete="current-password" /></Field>
        <Field label="New password"><input className="input" type="password" value={next} onChange={(e) => setNext(e.target.value)} autoComplete="new-password" /></Field>
        <Field label="Confirm new password"><input className="input" type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="new-password" /></Field>
        {error && <div className="form-error" role="alert">{error}</div>}
        <p className="auth-note">Your private encryption key is re-wrapped with the new password on this device. Other sessions are signed out.</p>
      </div>
    </Modal>
  );
}

function DeleteAccountModal({ open, onClose, onSubmit }: { open: boolean; onClose: () => void; onSubmit: (pw: string) => Promise<void> }) {
  const [pw, setPw] = useState('');
  const [agree, setAgree] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { if (open) { setPw(''); setAgree(false); setError(''); } }, [open]);
  const submit = async () => {
    setError('');
    setBusy(true);
    try { await onSubmit(pw); }
    catch (e: any) { setError(e?.message || 'Could not delete the account.'); setBusy(false); }
  };
  return (
    <Modal open={open} onClose={onClose} title="Delete account" footer={(
      <><button className="btn btn-ghost" onClick={onClose}>Cancel</button><button className="btn btn-danger" disabled={busy || !agree || !pw} onClick={submit}>{busy ? <Spinner size={16} /> : 'Delete my account'}</button></>
    )}>
      <div className="form-grid">
        <p className="confirm-text">This permanently deletes your profile, chats membership, statuses, sessions and files. Your messages in other people's chats are replaced with “This message was deleted”. <b>This cannot be undone.</b></p>
        <Field label="Confirm with your password"><input className="input" type="password" value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="current-password" /></Field>
        <label className="check-row"><input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} /><span>I understand that my account and data will be deleted permanently</span></label>
        {error && <div className="form-error" role="alert">{error}</div>}
      </div>
    </Modal>
  );
}
