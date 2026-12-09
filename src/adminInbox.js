// The admin inbox (ADMIN_CHANNEL_ID): every admin alert starts with one line saying what it is and
// whether it still needs someone, e.g. "🎫 **Ticket** · needs an admin" or
// "✅ **Schedule** · approved by @Crown", so admins can scan one busy channel. The line is edited as
// the card is handled (an edit never pings). Pure functions; index.js posts and edits the messages.

export const ADMIN_CARD_TYPES = {
  ticket: { emoji: '🎫', label: 'Ticket' },
  calladmin: { emoji: '🚨', label: 'Call admin' },
  roster: { emoji: '🔁', label: 'Roster change' },
  schedule: { emoji: '📅', label: 'Schedule' },
  check: { emoji: '📅', label: 'Schedule check' },
  veto: { emoji: '⏰', label: 'Veto' },
  stream: { emoji: '📺', label: 'Stream request' },
  application: { emoji: '🎙️', label: 'Streaming application' },
  form: { emoji: '📝', label: 'Post-cast form' }
};

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const TAG_LINE = new RegExp(`^\\S+ \\*\\*(?:${Object.values(ADMIN_CARD_TYPES).map((type) => escapeRegExp(type.label)).join('|')})\\*\\* · `, 'u');

// state: 'open' (needs an admin), 'claimed' (someone is on it), 'done' (handled; text says how,
// e.g. 'approved'), 'info' (nothing to do). by: the Discord user ID of whoever claimed or handled it.
export function adminCardTag(kind, { state = 'open', by = null, text = null } = {}) {
  const type = ADMIN_CARD_TYPES[kind];
  if (!type) throw new Error(`Unknown admin card type: ${kind}`);
  const byText = by ? ` by <@${by}>` : '';
  if (state === 'done') return `✅ **${type.label}** · ${text || 'handled'}${byText}`;
  if (state === 'claimed') return `${type.emoji} **${type.label}** · ${text || 'claimed'}${byText}`;
  if (state === 'info') return `${type.emoji} **${type.label}** · ${text || 'FYI'}`;
  return `${type.emoji} **${type.label}** · ${text || 'needs an admin'}`;
}

export function isAdminCardTag(line) {
  return TAG_LINE.test(String(line || ''));
}

// The message content with its tag line set: an existing tag line is replaced, otherwise the tag
// goes on top. Kept within Discord's 2000 characters.
export function withAdminCardTag(content, tag) {
  const lines = String(content || '').split('\n');
  if (isAdminCardTag(lines[0])) lines.shift();
  const rest = lines.join('\n').trim();
  return (rest ? `${tag}\n${rest}` : tag).slice(0, 2000);
}
