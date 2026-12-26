// Small shared helpers. All dynamic text goes through textContent; nothing user-supplied touches innerHTML.

export function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'dataset') Object.assign(node.dataset, v);
    else node.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of [].concat(children)) if (c !== null && c !== undefined && c !== false) node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return node;
}

export async function api(path, { method = 'GET', body, token } = {}) {
  const res = await fetch(path, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { error: text };
  }
  if (!res.ok) {
    const err = new Error(data?.error ?? `Request failed (${res.status})`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

let toastHost;
export function toast(message, kind = 'info') {
  toastHost ??= document.body.appendChild(el('div', { class: 'toast-host', role: 'status', 'aria-live': 'polite' }));
  const t = el('div', { class: `toast ${kind === 'error' ? 'error' : ''}`, text: message });
  toastHost.append(t);
  setTimeout(() => t.remove(), kind === 'error' ? 6000 : 3500);
}

// a page fade the browser decides to skip is not an error
addEventListener('pageswap', (e) => { e.viewTransition?.ready.catch(() => {}); e.viewTransition?.finished.catch(() => {}); });

export const REASONS = {
  CUSTOMER_NOT_REACHABLE: 'Customer not reachable',
  ADDRESS_ISSUE: 'Address problem',
  FUTURE_DELIVERY_REQUESTED: 'Asked to come later',
  CUSTOMER_REFUSED: 'Refused at the door',
  COD_NOT_READY: 'Cash not ready',
};
export const LANGS = { en: 'English', hinglish: 'Hinglish', hi: 'Hindi', ta: 'Tamil' };

export const STEPS = ['NDR raised', 'Contacted', 'Replied', 'Confirmed', 'Written to TMS'];

/** Which tracking steps a conversation has passed, plus a terminal marker for stopped flows. */
export function trackState(c) {
  const done = [true, !!c.contacted_at, !!c.first_reply_at, ['resolving', 'resolved'].includes(c.state), c.state === 'resolved'];
  let stop = null;
  if (c.state === 'opted_out') stop = 'Opted out';
  else if (c.state === 'closed') stop = 'Closed politely';
  else if (c.state === 'handed_off') stop = 'With the desk';
  const reached = done.lastIndexOf(true);
  return { done, reached, stop, rescued: c.state === 'resolved' && ['reattempt', 'address_update', 'prepaid'].includes(c.outcome) };
}

export function renderTrack(c, { mini = false } = {}) {
  const s = trackState(c);
  const wrap = el('div', { class: `track${mini ? ' mini' : ''}`, role: 'img', 'aria-label': `Progress: ${s.stop ?? STEPS[s.reached]}` });
  STEPS.forEach((label, i) => {
    const classes = ['track-step'];
    if (s.done[i]) classes.push('done');
    if (s.done[i] && i === 4 && s.rescued) classes.push('ok');
    if (s.stop && i === s.reached + 1) classes.push('stop');
    else if (!s.stop && i === s.reached + 1 && c.state !== 'queued') classes.push('current');
    const text = s.stop && i === s.reached + 1 ? s.stop : label;
    wrap.append(el('div', { class: classes.join(' ') }, [el('div', { class: 'track-bar' }), el('div', { class: 'track-label', text })]));
  });
  return wrap;
}

export function timeAgo(iso) {
  if (!iso) return '';
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
}

export function clock(iso) {
  return iso ? new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
}

// what our model can say about a message, in plain words
export const MEANING = {
  confirm_yes: 'Says yes', confirm_no: 'Says no', reschedule: 'Picks a day or time', day_later: 'Wants a day later', day_earlier: 'Wants a day earlier',
  time_earlier: 'Wants an earlier time', time_later: 'Wants a later time', not_that_day: 'That day does not suit', far_date: 'Wants a date too far ahead',
  postpone: 'Busy right now', unsure: 'Not sure when', conditional: 'Only if someone agrees', wait_short: 'Asks to wait a few minutes',
  refuse: 'Does not want the order', keep_order: 'Still wants the order', complaint: 'Complains about the courier', contact_trouble: "Couldn't reach the courier",
  discount: 'Asks for money off', price_dispute: 'Says the amount is wrong', prepaid: 'Wants to pay online', no_money: 'No cash right now', already_paid: 'Already paid',
  already_received: 'Already has the parcel', damaged: 'Item damaged or wrong', change_item: 'Wants a different item', address: 'Gives or changes the address',
  directions: 'Explains how to get there', instruction: 'Tells the courier what to do', change_number: 'Wants another phone number', self_pickup: 'Wants to collect it',
  status: 'Asks where it is', which_order: 'Asks which order', question: 'Asks a question', otp_issue: 'Asks about an OTP', callback: 'Wants a call or a person',
  change_language: 'Wants another language', repeat: 'Asks to repeat', greeting: 'Says hello', off_topic: 'Off topic', abuse: 'Abusive', legal_threat: 'Threatens legal action',
  opt_out: 'Wants messages to stop', wrong_number: 'Wrong person',
  cash_only: 'Will only pay cash', payment_trouble: 'Payment is not going through', personal_upi: 'Asked to pay a personal UPI', courier_lost: "Courier can't find the place",
  delivery_disputed: 'Says it was never delivered', door_word_mismatch: 'Courier gave the wrong door word',
};
