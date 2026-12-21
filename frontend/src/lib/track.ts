import { API_BASE_URL } from './config';
import { getAccessToken, getSession } from './session';

type EventType = 'impression'|'click'|'dwell'|'like'|'favorite'|'share'|'order';
type SafeExtra = {source?: string; dwellSeconds?: number; action?: 'create'|'paid'};
type Event = {
  userId: string; itemType: string; itemId: string; eventType: EventType;
  ts: string; sessionId: string; extra?: SafeExtra;
};

const storageKey = 'travel_track_session';
const sessionId = sessionStorage.getItem(storageKey) || (crypto.randomUUID?.() ?? `visit-${Date.now()}-${Math.random().toString(36).slice(2)}`);
sessionStorage.setItem(storageKey, sessionId);
let buffer: Event[] = [];
let timer: ReturnType<typeof setTimeout> | undefined;

async function postBatch(batch: Event[], userId: string, retriesLeft = 2) {
  const token = getAccessToken();
  if (!token || String(getSession().user?.user_id) !== userId) return;
  try {
    const response = await fetch(`${API_BASE_URL}/events`, {
      method: 'POST',
      keepalive: true,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(batch)
    });
    if (response.ok || (response.status < 500 && response.status !== 429)) return;
  } catch {
    // 网络临时失败时保留当前批次供重试。
  }
  if (retriesLeft > 0) {
    setTimeout(() => void postBatch(batch, userId, retriesLeft - 1), retriesLeft === 2 ? 1000 : 4000);
  }
}

function sendBatch() {
  clearTimeout(timer);
  timer = undefined;
  const userId = String(getSession().user?.user_id ?? '');
  const batch = buffer.splice(0,10).filter(event => event.userId === userId);
  if (buffer.length) timer = setTimeout(sendBatch, 0);
  if (batch.length) void postBatch(batch, userId);
}

export function track(eventType: EventType, itemType: string, itemId: string | number, extra?: SafeExtra) {
  const userId = String(getSession().user?.user_id ?? '');
  if (!/^[1-9]\d{0,19}$/.test(userId) || !getAccessToken()) return;
  if (!/^[A-Za-z0-9_-]{1,40}$/.test(itemType) || !/^[A-Za-z0-9_-]{1,64}$/.test(String(itemId))) return;
  const safeExtra = extra ? {
    source: extra.source && /^[a-z_-]{1,24}$/i.test(extra.source) ? extra.source : undefined,
    dwellSeconds: Number.isFinite(extra.dwellSeconds) ? extra.dwellSeconds : undefined,
    action: extra.action === 'create' || extra.action === 'paid' ? extra.action : undefined
  } : undefined;
  buffer.push({userId, itemType, itemId:String(itemId), eventType, ts:new Date().toISOString(), sessionId, extra:safeExtra});
  if (buffer.length>=10) sendBatch();
  else if (!timer) timer=setTimeout(sendBatch,5000);
}

window.addEventListener('pagehide', () => { while (buffer.length) sendBatch(); });
