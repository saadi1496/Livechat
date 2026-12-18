import React, { useCallback, useEffect, useState } from 'react';
import { CircleDot, Compass, MessageCircle, MessageSquarePlus, Phone, Settings as SettingsIcon, UserPlus, WifiOff, type LucideIcon } from 'lucide-react';
import { useApp } from './state';
import { AuthScreen, RecoveryPanel, SuspendedNotice, UnlockScreen } from './screens/Auth';
import { ChatList, NewChatModal, NewGroupModal } from './screens/Chats';
import { ChatThread } from './screens/Thread';
import { StatusScreen } from './screens/Status';
import { DiscoverScreen } from './screens/Discover';
import { CallsScreen } from './screens/Calls';
import { SettingsScreen } from './screens/Settings';
import { AdminScreen } from './screens/Admin';
import { CallOverlay } from './components/CallOverlay';
import { Avatar, Logo, Modal, Spinner, ToastStack } from './components/ui';
import { api } from './lib/api';
import { cx } from './lib/util';

type Tab = 'chats' | 'calls' | 'status' | 'discover' | 'settings';
const TABS: { id: Tab; label: string; icon: LucideIcon }[] = [
  { id: 'chats', label: 'Chats', icon: MessageCircle },
  { id: 'calls', label: 'Calls', icon: Phone },
  { id: 'status', label: 'Status', icon: CircleDot },
  { id: 'discover', label: 'Discover', icon: Compass },
  { id: 'settings', label: 'Settings', icon: SettingsIcon },
];

function Splash() {
  return (
    <div className="splash">
      <Logo size={76} />
      <div className="splash-word">VYRO</div>
      <p>Private conversations. Real-time connection.</p>
      <Spinner size={20} />
    </div>
  );
}

function WelcomePane({ onNewChat, onDiscover }: { onNewChat: () => void; onDiscover: () => void }) {
  return (
    <div className="thread-welcome">
      <Logo size={64} />
      <h2>Your conversations, private by default.</h2>
      <p>Pick a chat to start talking, or find someone new by their @username. Every private message, group chat, file and call is protected end to end.</p>
      <div className="welcome-actions">
        <button className="btn btn-primary" onClick={onNewChat}><MessageSquarePlus size={17} /> Start a chat</button>
        <button className="btn btn-ghost" onClick={onDiscover}><UserPlus size={17} /> Discover people</button>
      </div>
      <div className="welcome-badges">
        <span className="pill ok">End-to-end encrypted</span>
        <span className="pill">Voice &amp; video calls</span>
        <span className="pill">No phone number needed</span>
      </div>
    </div>
  );
}

function Shell() {
  const app = useApp();
  const { me, boot, connected, conversations, activeConvId, setActiveConvId, openConversation, joinInvite, toast, toasts, dismissToast, statusTick } = app;
  const [tab, setTab] = useState<Tab>('chats');
  const [newChat, setNewChat] = useState(false);
  const [newGroup, setNewGroup] = useState(false);
  const [adminOpen, setAdminOpen] = useState(false);
  const [invite, setInvite] = useState<{ token: string; info: { name: string; description: string; avatar: string | null; memberCount: number } } | null>(null);
  const [joining, setJoining] = useState(false);
  const [inviteError, setInviteError] = useState('');
  const [, setRecoveryTick] = useState(0);
  let pendingRecovery: string | null = null;
  if (boot === 'authed') {
    try { pendingRecovery = sessionStorage.getItem('vyro_pending_recovery'); } catch { /* storage blocked */ }
  }

  const selectConv = useCallback((id: string) => {
    setTab('chats');
    if (activeConvId === id) return;
    setActiveConvId(id);
    openConversation(id);
  }, [activeConvId, openConversation, setActiveConvId]);

  useEffect(() => {
    if (boot !== 'authed') return;
    const params = new URLSearchParams(location.search);
    const c = params.get('c');
    const t = params.get('tab');
    const inv = params.get('invite');
    if (t && ['chats', 'calls', 'status', 'discover', 'settings'].includes(t)) setTab(t as Tab);
    if (c) selectConv(c);
    if (inv) {
      api<{ group: { name: string; description: string; avatar: string | null; memberCount: number } }>('GET', '/api/invites/' + encodeURIComponent(inv))
        .then((r) => setInvite({ token: inv, info: r.group }))
        .catch(() => toast('This invite link is no longer active.', 'error'));
    }
    if (c || t || inv) window.history.replaceState({}, '', location.pathname);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boot]);

  if (boot === 'loading') return <Splash />;
  if (boot === 'anon') return (<><AuthScreen /><ToastStack toasts={toasts} onDismiss={dismissToast} /></>);
  if (boot === 'locked') return (<><UnlockScreen /><ToastStack toasts={toasts} onDismiss={dismissToast} /></>);
  if (!me) return <Splash />;
  if (pendingRecovery) {
    return (
      <div className="auth-page">
        <RecoveryPanel code={pendingRecovery} onDone={() => { try { sessionStorage.removeItem('vyro_pending_recovery'); } catch { /* ignore */ } setRecoveryTick((t) => t + 1); }} />
        <ToastStack toasts={toasts} onDismiss={dismissToast} />
      </div>
    );
  }
  if (me.status === 'suspended') return (<><SuspendedNotice /><ToastStack toasts={toasts} onDismiss={dismissToast} /></>);

  const totalUnread = conversations.reduce((n, c) => n + (c.archived ? 0 : c.unread), 0);

  const acceptInvite = async () => {
    if (!invite) return;
    setInviteError('');
    setJoining(true);
    try {
      const conv = await joinInvite(invite.token);
      setInvite(null);
      toast(`You joined ${conv.name || 'the group'}.`, 'ok');
      selectConv(conv.id);
    } catch (e: any) { setInviteError(e?.message || 'Could not join the group.'); }
    finally { setJoining(false); }
  };

  return (
    <div className="app-shell">
      <nav className="rail" aria-label="Main navigation">
        <div className="rail-logo"><Logo size={38} /></div>
        <div className="rail-nav">
          {TABS.map((t) => {
            const Icon = t.icon;
            return (
              <button key={t.id} className={cx('rail-btn', tab === t.id && 'on')} onClick={() => setTab(t.id)} title={t.label} aria-label={t.label} aria-current={tab === t.id}>
                <Icon size={21} />
                {t.id === 'chats' && totalUnread > 0 && <span className="rail-badge">{totalUnread > 99 ? '99+' : totalUnread}</span>}
              </button>
            );
          })}
        </div>
        <div className="rail-bottom">
          <button className={cx('rail-avatar', tab === 'settings' && 'on')} onClick={() => setTab('settings')} title="Your profile" aria-label="Your profile">
            <Avatar user={{ id: me.id, displayName: me.displayName, avatar: me.avatar }} size={36} />
          </button>
        </div>
      </nav>

      <div className="app-main">
        {!connected && <div className="offline-bar" role="status"><WifiOff size={14} /> Connecting… messages will sync when you are back online.</div>}
        {tab === 'chats' ? (
          <div className={cx('chats-layout', activeConvId && 'thread-open')}>
            <div className="list-col">
              <ChatList onSelect={selectConv} onNewChat={() => setNewChat(true)} onNewGroup={() => setNewGroup(true)} />
            </div>
            <div className="thread-col">
              {activeConvId ? (
                <ChatThread key={activeConvId} convId={activeConvId} onBack={() => setActiveConvId(null)} onOpenConv={selectConv} />
              ) : (
                <WelcomePane onNewChat={() => setNewChat(true)} onDiscover={() => setTab('discover')} />
              )}
            </div>
          </div>
        ) : (
          <div className="page-col">
            {tab === 'calls' && <CallsScreen onOpenConv={selectConv} />}
            {tab === 'status' && <StatusScreen key={statusTick === 0 ? 's0' : 's'} />}
            {tab === 'discover' && <DiscoverScreen onOpenConv={selectConv} />}
            {tab === 'settings' && <SettingsScreen onOpenAdmin={() => setAdminOpen(true)} />}
          </div>
        )}
      </div>

      <nav className="bottom-nav" aria-label="Main navigation">
        {TABS.map((t) => {
          const Icon = t.icon;
          return (
            <button key={t.id} className={cx('nav-btn', tab === t.id && 'on')} onClick={() => setTab(t.id)} aria-label={t.label} aria-current={tab === t.id}>
              <span className="nav-ico"><Icon size={21} />{t.id === 'chats' && totalUnread > 0 && <span className="nav-badge">{totalUnread > 99 ? '99+' : totalUnread}</span>}</span>
              <span>{t.label}</span>
            </button>
          );
        })}
      </nav>

      <NewChatModal open={newChat} onClose={() => setNewChat(false)} onPick={selectConv} />
      <NewGroupModal open={newGroup} onClose={() => setNewGroup(false)} onCreated={selectConv} />

      <Modal
        open={!!invite}
        onClose={() => setInvite(null)}
        title="Group invite"
        footer={(
          <>
            <button className="btn btn-ghost" onClick={() => setInvite(null)}>Not now</button>
            <button className="btn btn-primary" disabled={joining} onClick={acceptInvite}>{joining ? <Spinner size={16} /> : 'Join group'}</button>
          </>
        )}
      >
        {invite && (
          <div className="info-block">
            <div className="info-hero">
              <div className="group-avatar big">{invite.info.avatar ? <img src={invite.info.avatar} alt="" /> : <MessageCircle size={30} />}</div>
              <h3>{invite.info.name}</h3>
              <span className="info-sub">{invite.info.memberCount} member{invite.info.memberCount === 1 ? '' : 's'}</span>
              {invite.info.description && <p className="info-bio">{invite.info.description}</p>}
            </div>
            <p className="confirm-text">You were invited to join this group. Group messages are end-to-end encrypted; you can read messages sent after you join.</p>
            {inviteError && <div className="form-error" role="alert">{inviteError}</div>}
          </div>
        )}
      </Modal>

      {adminOpen && (
        <div className="admin-overlay">
          <AdminScreen onBack={() => setAdminOpen(false)} />
        </div>
      )}
      <CallOverlay />
      <ToastStack toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}

export default function App() {
  return <Shell />;
}
