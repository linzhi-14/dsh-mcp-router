const GREETING_RE = /^(你好|您好|嗨|哈喽|哈喽呀|在吗|在不在|嗯+|哦+|好的|好|谢谢|多谢|ok|okay|thanks|thank you|hi|hello|hey|早|早上好|晚上好|晚安)[啊呀呢吧哦喔~～!！。.,，?？\s]*$/i;

export function isGreeting(text) {
  const t = String(text || '').trim();
  if (!t) return true;
  if (t.length > 24) return false;
  return GREETING_RE.test(t);
}

export function isRealUserMessage(m) {
  return Boolean(m && m.role === 'user' && m.source && m.source.kind === 'user');
}

export function extractTextFromUserMessages(messages) {
  const userMsgs = (messages || []).filter(isRealUserMessage);
  return userMsgs.map(m => (m.content || []).map(b => (b && b.type === 'text' && typeof b.text === 'string') ? b.text : '').join('')).join('\n').trim();
}

export function lastUserMessageId(messages) {
  const userMsgs = (messages || []).filter(isRealUserMessage);
  const last = userMsgs[userMsgs.length - 1];
  return last ? (last.id || null) : null;
}
