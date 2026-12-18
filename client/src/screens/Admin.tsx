import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity, ArrowLeft, Ban, CheckCircle2, ChevronDown, Flag, Gauge, MessageSquare, Search, ShieldCheck, Users, XCircle, RefreshCw, HardDrive, Radio,
} from 'lucide-react';
import { useApp } from '../state';
import { api } from '../lib/api';
import type { PublicUser } from '../lib/types';
import { cx, formatBytes, formatListTime, timeAgo } from '../lib/util';
import { Avatar, Modal, Spinner } from '../components/ui';

interface Stats {
  users: { total: number; suspended: number; newToday: number };
  messages: { total: number; today: number };
  conversations: { total: number; groups: number };
  calls: { total: number; active: number };
  reports: { open: number; total: number };
  online: number; activeSessions: number; storageBytes: number; statuses: { active: number };
  push: { enabled: boolean; error: string | null }; uptimeSec: number;
}
interface Report {
  id: string; reason: string; details: string; status: string; note: string; createdAt: number; resolvedAt: number | null;
  messageId: string | null; reporter: PublicUser | null; target: (PublicUser & { accountStatus?: string; role?: string; createdAt?: number }) | null;
}
interface AdminUser {
  id: string; username: string; displayName: string; avatar: string | null; role: string; status: string; suspendedReason: string | null;
  createdAt: number; lastSeenAt: number | null; online: boolean; messagesSent: number; reportsAgainst: number; openReports: number;
}
interface Action { id: number; admin: string; action: string; target: string; details: string; createdAt: number; }

export function AdminScreen({ onBack }: { onBack: () => void }) {
  const { me, toast } = useApp();
  const [tab, setTab] = useState<'reports' | 'users' | 'log'>('reports');
  const [stats, setStats] = useState<Stats | null>(null);
  const [reports, setReports] = useState<Report[]>([]);
  const [filter, setFilter] = useState('open');
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [userQuery, setUserQuery] = useState('');
  const [actions, setActions] = useState<Action[]>([]);
  const [loading, setLoading] = useState(false);
  const [noteFor, setNoteFor] = useState<Report | null>(null);
  const [note, setNote] = useState('');
  const [suspendTarget, setSuspendTarget] = useState<AdminUser | null>(null);
  const [suspendReason, setSuspendReason] = useState('');

  const loadStats = useCallback(async () => {
    try { setStats(await api<Stats>('GET', '/api/admin/stats')); }
    catch (e: any) { toast(e?.message || 'Could not load service metrics.', 'error'); }
  }, [toast]);
  const loadReports = useCallback(async (f: string) => {
    setLoading(true);
    try { const r = await api<{ reports: Report[] }>('GET', '/api/admin/reports' + (f === 'all' ? '' : '?status=' + f)); setReports(r.reports); }
    catch (e: any) { toast(e?.message || 'Could not load reports.', 'error'); }
    finally { setLoading(false); }
  }, [toast]);
  const loadUsers = useCallback(async (q: string) => {
    setLoading(true);
    try { const r = await api<{ users: AdminUser[] }>('GET', '/api/admin/users?q=' + encodeURIComponent(q)); setUsers(r.users); }
    catch (e: any) { toast(e?.message || 'Could not search users.', 'error'); }
    finally { setLoading(false); }
  }, [toast]);
  const loadActions = useCallback(async () => {
    try { const r = await api<{ actions: Action[] }>('GET', '/api/admin/actions'); setActions(r.actions); }
    catch (e: any) { toast(e?.message || 'Could not load the audit log.', 'error'); }
  }, [toast]);

  useEffect(() => { loadStats(); loadReports('open'); loadActions(); }, [loadStats, loadReports, loadActions]);
  useEffect(() => { const t = setTimeout(() => loadUsers(userQuery), 300); return () => clearTimeout(t); }, [userQuery, loadUsers]);
  useEffect(() => { loadReports(filter); }, [filter, loadReports]);

  const resolve = async (r: Report, status: string, text: string) => {
    try {
      await api('PATCH', '/api/admin/reports/' + r.id, { status, note: text });
      toast(`Report marked ${status}.`, 'ok');
      setNoteFor(null); setNote('');
      loadReports(filter); loadStats(); loadActions();
    } catch (e: any) { toast(e?.message || 'Could not update the report.', 'error'); }
  };
  const setSuspend = async () => {
    const u = suspendTarget;
    if (!u) return;
    try {
      await api('POST', `/api/admin/users/${u.id}/suspend`, { suspend: u.status !== 'suspended', reason: suspendReason });
      toast(u.status === 'suspended' ? `@${u.username} reinstated.` : `@${u.username} suspended.`, 'ok');
      setSuspendTarget(null); setSuspendReason('');
      loadUsers(userQuery); loadStats(); loadActions();
    } catch (e: any) { toast(e?.message || 'Could not update the account.', 'error'); }
  };
  const setRole = async (u: AdminUser, role: string) => {
    try { await api('POST', `/api/admin/users/${u.id}/role`, { role }); toast(`@${u.username} is now ${role}.`, 'ok'); loadUsers(userQuery); loadActions(); }
    catch (e: any) { toast(e?.message || 'Could not change role.', 'error'); }
  };

  const cards: { label: string; value: string; icon: React.ReactNode }[] = stats ? [
    { label: 'Users', value: `${stats.users.total}`, icon: <Users size={16} /> },
    { label: 'Online now', value: `${stats.online}`, icon: <Radio size={16} /> },
    { label: 'New today', value: `${stats.users.newToday}`, icon: <Activity size={16} /> },
    { label: 'Messages', value: `${stats.messages.total}`, icon: <MessageSquare size={16} /> },
    { label: 'Messages today', value: `${stats.messages.today}`, icon: <Activity size={16} /> },
    { label: 'Groups', value: `${stats.conversations.groups}`, icon: <Users size={16} /> },
    { label: 'Calls (active / total)', value: `${stats.calls.active} / ${stats.calls.total}`, icon: <Gauge size={16} /> },
    { label: 'Open reports', value: `${stats.reports.open}`, icon: <Flag size={16} /> },
    { label: 'Suspended', value: `${stats.users.suspended}`, icon: <Ban size={16} /> },
    { label: 'Active sessions', value: `${stats.activeSessions}`, icon: <ShieldCheck size={16} /> },
    { label: 'Storage used', value: formatBytes(stats.storageBytes), icon: <HardDrive size={16} /> },
    { label: 'Push service', value: stats.push.enabled ? 'Ready' : 'Not configured', icon: <Radio size={16} /> },
  ] : [];

  return (
    <div className="admin-pane">
      <div className="thread-head admin-head">
        <button className="icon-btn" onClick={onBack} aria-label="Back to settings"><ArrowLeft size={20} /></button>
        <div className="thread-peer-text"><b>Administration</b><small>Role: {me?.role} · private message content is never available here</small></div>
        <div className="thread-actions"><button className="icon-btn" onClick={() => { loadStats(); loadReports(filter); loadUsers(userQuery); loadActions(); }} title="Refresh" aria-label="Refresh"><RefreshCw size={17} /></button></div>
      </div>
      <div className="admin-scroll">
        <div className="stat-grid">
          {cards.map((c) => (
            <div key={c.label} className="stat-card"><span className="stat-ico">{c.icon}</span><span className="stat-val">{c.value}</span><span className="stat-label">{c.label}</span></div>
          ))}
        </div>
        <div className="seg admin-tabs">
          <button className={cx(tab === 'reports' && 'on')} onClick={() => setTab('reports')}><Flag size={15} /> Reports</button>
          <button className={cx(tab === 'users' && 'on')} onClick={() => setTab('users')}><Users size={15} /> Users</button>
          <button className={cx(tab === 'log' && 'on')} onClick={() => setTab('log')}><ShieldCheck size={15} /> Audit log</button>
        </div>

        {tab === 'reports' && (
          <div className="admin-section">
            <div className="chips">
              {['open', 'reviewing', 'resolved', 'dismissed', 'all'].map((f) => (
                <button key={f} className={cx('chip', filter === f && 'on')} onClick={() => setFilter(f)}>{f[0].toUpperCase() + f.slice(1)}</button>
              ))}
              {loading && <Spinner size={15} />}
            </div>
            {!reports.length && !loading && <p className="hint-center">No reports in this view.</p>}
            {reports.map((r) => (
              <div key={r.id} className="card admin-card">
                <div className="admin-card-head">
                  <span className="pill warn"><Flag size={12} /> {r.reason}</span>
                  <span className={cx('pill', r.status === 'open' ? 'warn' : r.status === 'resolved' ? 'ok' : '')}>{r.status}</span>
                  <span className="admin-time">{timeAgo(r.createdAt)}</span>
                </div>
                <p className="admin-details">{r.details || 'No details given.'}</p>
                <div className="admin-meta">
                  <span>Reporter: <b>@{r.reporter?.username}</b></span>
                  <span>Reported user: <b>@{r.target?.username}</b> {r.target?.accountStatus === 'suspended' && <em>(suspended)</em>}</span>
                  {r.messageId && <span className="mono">Message ref: {r.messageId} (content is encrypted and not visible to staff)</span>}
                </div>
                {r.note && <p className="admin-note">Note: {r.note}</p>}
                {r.status !== 'resolved' && r.status !== 'dismissed' && (
                  <div className="admin-actions">
                    {r.status === 'open' && <button className="btn btn-ghost btn-sm" onClick={() => resolve(r, 'reviewing', r.note)}>Start reviewing</button>}
                    <button className="btn btn-ghost btn-sm" onClick={() => { setNoteFor(r); setNote(r.note || ''); }}><CheckCircle2 size={14} /> Resolve…</button>
                    <button className="btn btn-danger-ghost btn-sm" onClick={() => resolve(r, 'dismissed', r.note)}><XCircle size={14} /> Dismiss</button>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}

        {tab === 'users' && (
          <div className="admin-section">
            <div className="search-wrap solid">
              <Search size={16} />
              <input value={userQuery} onChange={(e) => setUserQuery(e.target.value)} placeholder="Search users by username or name" aria-label="Search users" />
              {loading && <Spinner size={15} />}
            </div>
            {!users.length && !loading && <p className="hint-center">No users found.</p>}
            {users.map((u) => (
              <div key={u.id} className="card admin-card user-admin-card">
                <div className="admin-user-top">
                  <Avatar user={u} size={42} online={u.online} />
                  <div className="user-row-text">
                    <div className="user-row-name">{u.displayName} <span className="handle">@{u.username}</span></div>
                    <div className="user-row-sub">Joined {formatListTime(u.createdAt)} · {u.messagesSent} messages · {u.reportsAgainst} reports against ({u.openReports} open)</div>
                  </div>
                  <span className={cx('pill', u.status === 'suspended' ? 'danger' : 'ok')}>{u.status}</span>
                </div>
                {u.suspendedReason && <p className="fine-print">Suspension reason: {u.suspendedReason}</p>}
                <div className="admin-actions">
                  {u.role !== 'admin' && (
                    <button className={cx('btn btn-sm', u.status === 'suspended' ? 'btn-ghost' : 'btn-danger-ghost')} onClick={() => { setSuspendTarget(u); setSuspendReason(u.suspendedReason || ''); }}>
                      {u.status === 'suspended' ? 'Reinstate account' : 'Suspend account'}
                    </button>
                  )}
                  {me?.role === 'admin' && u.id !== me.id && (
                    <select className="select small" value={u.role} onChange={(e) => setRole(u, e.target.value)} aria-label={'Role for ' + u.username}>
                      <option value="user">User</option><option value="moderator">Moderator</option><option value="admin">Admin</option>
                    </select>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}

        {tab === 'log' && (
          <div className="admin-section">
            {!actions.length && <p className="hint-center">No moderation actions yet.</p>}
            {actions.map((a) => (
              <div key={a.id} className="card admin-card log-row">
                <b>{a.admin}</b> <span className="pill">{a.action}</span>
                <div className="user-row-sub">{timeAgo(a.createdAt)} · target: {a.target}{a.details ? ' · ' + a.details : ''}</div>
              </div>
            ))}
          </div>
        )}
      </div>

      <Modal open={!!noteFor} onClose={() => setNoteFor(null)} title="Resolve report" footer={(
        <><button className="btn btn-ghost" onClick={() => setNoteFor(null)}>Cancel</button><button className="btn btn-primary" onClick={() => noteFor && resolve(noteFor, 'resolved', note.trim())}>Mark resolved</button></>
      )}>
        <div className="form-grid">
          <div className="field"><span className="field-label">Resolution note (internal)</span><textarea className="textarea" rows={3} value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} placeholder="What action was taken?" /></div>
        </div>
      </Modal>
      <Modal open={!!suspendTarget} onClose={() => setSuspendTarget(null)} title={suspendTarget?.status === 'suspended' ? `Reinstate @${suspendTarget?.username}` : `Suspend @${suspendTarget?.username}?`} footer={(
        <><button className="btn btn-ghost" onClick={() => setSuspendTarget(null)}>Cancel</button>
          <button className={cx('btn', suspendTarget?.status === 'suspended' ? 'btn-primary' : 'btn-danger')} onClick={setSuspend}>{suspendTarget?.status === 'suspended' ? 'Reinstate' : 'Suspend account'}</button></>
      )}>
        <div className="form-grid">
          {suspendTarget?.status !== 'suspended' ? (
            <>
              <p className="confirm-text">A suspended account is signed out everywhere and cannot send messages, upload files, join groups or call. It can still sign in to see the notice, sign out or delete itself.</p>
              <div className="field"><span className="field-label">Reason (shown to the user)</span><input className="input" value={suspendReason} onChange={(e) => setSuspendReason(e.target.value)} maxLength={300} placeholder="e.g. Spam or abuse" /></div>
            </>
          ) : <p className="confirm-text">The account will be able to use VYRO again right away.</p>}
        </div>
      </Modal>
    </div>
  );
}
