import type { Conversation, Message, Payload, PublicUser } from './types';

export function convPeer(conv: Conversation, myId: string | undefined): PublicUser | undefined {
  return conv.members.find((m) => m.id !== myId) || conv.members[0];
}
export function convTitle(conv: Conversation, myId: string | undefined): string {
  if (conv.type === 'group') return conv.name || 'Group';
  const p = convPeer(conv, myId);
  return p ? (p.deleted ? 'Deleted user' : p.displayName) : 'Chat';
}
export function convAvatarUser(conv: Conversation, myId: string | undefined): { id: string; displayName: string; avatar: string | null } {
  if (conv.type === 'group') return { id: conv.id, displayName: conv.name || 'Group', avatar: conv.avatar };
  const p = convPeer(conv, myId);
  return { id: p?.id || conv.id, displayName: p?.displayName || 'Chat', avatar: p?.avatar || null };
}

export function mediaLabel(p: Payload | null): string {
  if (!p) return 'Encrypted message';
  if (p.x) return p.x;
  const a = p.a?.[0];
  if (!a) return 'Message';
  if (a.kind === 'image') return 'Photo';
  if (a.kind === 'video') return 'Video';
  if (a.kind === 'audio') return 'Voice message';
  return a.name || 'File';
}

export function messagePreview(conv: Conversation, last: Message | null, myId: string | undefined, decrypt: (m: Message, c: Conversation) => Payload | null): string {
  if (!last) return 'No messages yet';
  if (last.deletedAt) return 'This message was deleted';
  if (last.kind === 'system') return last.cipher || 'Update';
  const p = decrypt(last, conv);
  if (!p) return 'Encrypted message';
  const own = last.senderId === myId ? 'You: ' : '';
  return own + mediaLabel(p);
}

export function presenceLine(userId: string | undefined, presence: Record<string, { online?: boolean; lastSeen?: number | null }>, user?: PublicUser): { online: boolean; text: string } {
  if (!userId) return { online: false, text: '' };
  const p = presence[userId];
  const online = p ? !!p.online : !!user?.online;
  if (online) return { online: true, text: 'online' };
  const lastSeen = p?.lastSeen ?? user?.lastSeen ?? null;
  if (p && p.lastSeen === undefined && !user?.lastSeen) return { online: false, text: 'offline' };
  if (!p && user?.lastSeen === undefined) return { online: false, text: 'offline' };
  if (lastSeen) {
    const diff = Date.now() - lastSeen;
    if (diff < 60_000) return { online: false, text: 'last seen just now' };
    if (diff < 3600_000) return { online: false, text: `last seen ${Math.floor(diff / 60_000)} min ago` };
    const d = new Date(lastSeen);
    const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    if (d.toDateString() === new Date().toDateString()) return { online: false, text: `last seen today at ${time}` };
    if (Date.now() - lastSeen < 2 * 86400_000) return { online: false, text: `last seen yesterday at ${time}` };
    return { online: false, text: `last seen ${d.toLocaleDateString([], { day: 'numeric', month: 'short' })}` };
  }
  return { online: false, text: 'offline' };
}
