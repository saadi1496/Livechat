export type Role = 'user' | 'moderator' | 'admin';

export interface Privacy {
  lastSeen: 'everyone' | 'contacts' | 'nobody';
  readReceipts: boolean;
  showTyping: boolean;
  statusPrivacy: 'contacts' | 'everyone';
  addToGroups: 'everyone' | 'contacts';
}

export interface UserSettings {
  theme: 'system' | 'light' | 'dark';
  language: string;
  autoTranslate: boolean;
  notifyMessages: boolean;
  notifyCalls: boolean;
  notifyStatus: boolean;
}

export interface Me {
  id: string;
  username: string;
  displayName: string;
  bio: string;
  avatar: string | null;
  role: Role;
  status: 'active' | 'suspended';
  suspendedReason: string | null;
  createdAt: number;
  publicKey: string;
  privacy: Privacy;
  settings: UserSettings;
}

export interface PublicUser {
  id: string;
  username: string;
  displayName: string;
  bio?: string;
  avatar: string | null;
  publicKey?: string;
  role?: Role;
  deleted?: boolean;
  online?: boolean;
  lastSeen?: number | null;
  blockedByMe?: boolean;
  blocksMe?: boolean;
  isContact?: boolean;
  memberRole?: 'admin' | 'member';
}

export interface AttachmentMeta {
  id: string;
  kind: 'image' | 'video' | 'audio' | 'file' | 'status';
  name: string;
  mime: string;
  size: number;
  encrypted: number;
  owner_id?: string;
}

export interface Reaction {
  userId: string;
  emoji: string;
}

export interface Message {
  id: string;
  seq: number;
  conversationId: string;
  senderId: string;
  kind: 'text' | 'media' | 'system';
  cipher: string | null;
  nonce: string | null;
  envelopes: { userId: string; key: string }[] | null;
  attachmentIds: string[];
  replyTo: string | null;
  forwardedFrom: string | null;
  createdAt: number;
  editedAt: number | null;
  deletedAt: number | null;
  reactions?: Reaction[];
  deliveredBy?: string[];
  readBy?: string[];
  attachments?: AttachmentMeta[];
  _local?: 'sending' | 'failed';
  _clientId?: string;
  _error?: string;
}

export interface Conversation {
  id: string;
  type: 'direct' | 'group';
  name: string;
  description: string;
  avatar: string | null;
  createdBy: string;
  createdAt: number;
  updatedAt: number;
  members: PublicUser[];
  memberCount: number;
  myRole: 'admin' | 'member';
  lastReadSeq: number;
  pinned: boolean;
  archived: boolean;
  mutedUntil: number;
  hiddenBeforeSeq: number;
  unread: number;
  lastMessage: Message | null;
  inviteToken?: string;
}

export interface MediaMeta {
  key: string;
  nonce: string;
  name: string;
  mime: string;
  size: number;
  kind: 'image' | 'video' | 'audio' | 'file';
  duration?: number;
  waveform?: number[];
}

export interface Payload {
  x?: string;
  a?: MediaMeta[];
}

export interface StatusItem {
  id: string;
  kind: 'text' | 'image' | 'video';
  text: string | null;
  caption: string | null;
  bg: string | null;
  createdAt: number;
  expiresAt: number;
  privacy: 'contacts' | 'everyone';
  attachmentUrl: string | null;
  viewed: boolean;
  viewersCount?: number;
}

export interface StatusGroup {
  user: PublicUser;
  statuses: StatusItem[];
  hasUnviewed: boolean;
  latestAt?: number;
}

export interface CallsResponse {
  calls: CallRecord[];
}

export interface CallRecord {
  id: string;
  conversationId: string;
  direction: 'incoming' | 'outgoing';
  other: PublicUser;
  kind: 'voice' | 'video';
  status: 'ringing' | 'accepted' | 'ended' | 'declined' | 'cancelled' | 'missed';
  createdAt: number;
  answeredAt: number | null;
  endedAt: number | null;
  duration: number;
}

export interface AppConfig {
  iceServers: { urls: string; username?: string; credential?: string }[];
  vapidPublicKey: string | null;
  maxUploadBytes: number;
  maxAvatarBytes: number;
  languages: Record<string, string>;
  version: string;
}

export interface Translation {
  text: string;
  detected: string | null;
  target: string;
  showOriginal: boolean;
  loading?: boolean;
  error?: string;
  same?: boolean;
}

export interface ActiveCall {
  callId: string;
  conversationId: string;
  peer: PublicUser;
  kind: 'voice' | 'video';
  direction: 'out' | 'in';
  status: 'ringing' | 'connecting' | 'active' | 'ended';
  localStream: MediaStream | null;
  remoteStream: MediaStream | null;
  muted: boolean;
  camOff: boolean;
  facing: 'user' | 'environment';
  connectedAt: number | null;
  error?: string;
  endReason?: string;
  duration?: number;
}
