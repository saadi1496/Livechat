// Grant or revoke a staff role:  node scripts/make-admin.js <username> [admin|moderator|user]
import { q } from '../server/db.js';

const [username, role = 'admin'] = process.argv.slice(2);
if (!username || !['admin', 'moderator', 'user'].includes(role)) {
  console.error('Usage: node scripts/make-admin.js <username> [admin|moderator|user]');
  process.exit(1);
}
const u = q.get('SELECT id, username FROM users WHERE username = ?', String(username).toLowerCase());
if (!u) {
  console.error(`No user with username "${username}". Register the account in the app first.`);
  process.exit(1);
}
q.run('UPDATE users SET role = ? WHERE id = ?', role, u.id);
console.log(`@${u.username} now has role: ${role}`);
