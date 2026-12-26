// Ops console: live list, conversation view, human takeover, outcome actions, timeline, TMS record, metrics.
import { api, el, toast, REASONS, LANGS, renderTrack, timeAgo, clock, MEANING } from '/common.js';

const STATE_LABEL = {
  queued: 'Not contacted yet',
  awaiting_reply: 'Waiting for customer',
  awaiting_confirm: 'Waiting for confirmation',
  resolving: 'Updating TMS',
  resolved: 'Resolved',
  handed_off: 'With the desk',
  closed: 'Closed politely',
  opted_out: 'Opted out',
};
const OUTCOME_LABEL = {
  reattempt: 'Re-attempt booked',
  address_update: 'Address updated',
  prepaid: 'Switched to prepaid',
  rto: 'Return confirmed',
  opt_out: 'Opted out',
  close_politely: 'Closed politely',
  no_reply: 'No reply',
  handed_off: 'Handed to desk',
};
const OPS_REASON = {
  person_requested: 'The customer asked for a person.',
  identity_check: 'Confirm that this message reached the intended recipient before discussing any order details.',
  payment_review: 'The customer wants to pay cash. Check the current payment mode before collecting money.',
  pincode_unknown: 'Help the customer verify their pincode before changing the address.',
  courier_disputed: 'The customer disputes the delivery attempt. Check with the courier.',
  courier_lost: 'The courier needs directions. Check the customer’s landmark and contact the courier.',
  personal_upi: 'A personal UPI payment was requested. Verify the courier and payment channel.',
  door_word_mismatch: 'The courier could not give the correct door word. Verify the courier before collection.',
  delivery_disputed: 'The customer disputes a completed delivery. Request proof of handover.',
  brand_paused: 'The bot is paused for this brand, so a person needs to answer.',
  going_in_circles: 'Five messages without getting anywhere. The bot is still replying; take over if you can settle it faster.',
  low_confidence: 'The bot was unsure about three messages in a row. Check that it understood.',
  keeps_changing: 'The customer has changed the choice several times. Check what they really want.',
  not_ready_for_visit: 'The customer is not ready for the booked visit. Tell the hub before the courier leaves, then agree a new day.',
  away_too_long: 'The customer is away for every day the bot can book, and nobody else can receive it. Decide with the hub: hold it, or agree another plan.',
  no_reply: 'No reply after the reminder.',
  stalled: 'The customer stopped replying mid-conversation.',
  abusive: 'The customer was abusive; the bot closed politely. Review before any follow-up.',
  unclear_messages: "The bot couldn't understand the customer twice and asked for a person.",
  change_after_resolution: 'The customer wants to change an outcome that is already booked.',
  pincode_unresolved: 'Three pincodes were rejected. The address needs a human.',
  blocked_already_scheduled: 'A different re-attempt is already booked for this NDR.',
  blocked_rto_confirmed: 'The return was already confirmed.',
  keeps_postponing: 'The customer keeps postponing. Four slots were offered; a person may do better.',
  wrong_number: 'The person says this is a wrong number. Check the phone number with the brand.',
  callback_requested: 'The customer asked for a phone call.',
  customer_says_received: 'The customer says they already have the parcel, but the TMS shows it undelivered. Check with the hub before anything is booked.',
  customer_says_paid: 'The customer says they already paid. They were told not to pay again. Check the payment.',
  damaged_or_wrong_item: 'The customer reports a damaged, missing or wrong item.',
  legal_threat: 'The customer mentioned legal action. A person should reply.',
  bereavement: 'The customer mentioned a death. Please reply personally.',
  asks_about_another_order: 'Asking about a different parcel.',
  other_language: 'Writing in a language the bot cannot read.',
  price_dispute: 'The customer says the amount to collect is wrong. Check it with the seller.',
  change_number: 'The customer wants a different phone number on this delivery.',
  self_pickup: 'The customer wants to collect the parcel. Check if the hub allows it.',
};
const EVENT_LABEL = {
  OPENED_IN_ANOTHER_CHAT: 'Closed: this parcel was opened in another chat', TEST_CHAT_ENDED: 'Test chat left the queue after 12 quiet hours',
  NDR_RECEIVED: 'NDR received from TMS',
  CUSTOMER_CONTACTED: 'Customer contacted',
  DAY_CHECK_SENT: 'Asked before the visit: someone home, cash ready?', DAY_CHECK_READY: 'Ready for the visit', DAY_CHECK_NOT_READY: 'Not ready for the visit',
  CONTACT_SUPPRESSED_OPTED_OUT: 'Contact skipped: customer opted out',
  CUSTOMER_CONFIRMED: 'Customer confirmed',
  OUTCOME_RECORDED: 'Outcome recorded',
  TMS_WRITE_REQUESTED: 'TMS write sent',
  TMS_WRITE_OK: 'TMS write confirmed',
  TMS_WRITE_DEDUPED: 'Duplicate write skipped',
  TMS_WRITE_UNCONFIRMED: 'TMS response lost',
  TMS_WRITE_VERIFIED: 'Write verified by reading the shipment back',
  TMS_WRITE_REJECTED: 'TMS rejected the write',
  TMS_WRITE_BLOCKED: 'Write blocked by a safety rule',
  OPTED_OUT: 'Customer opted out (STOP)',
  CLOSED_POLITELY: 'Closed politely',
  SAFETY_NO_PROMISE: 'Declined a discount or refund request',
  SAFETY_BLOCKED_OPS_MESSAGE: 'Desk message blocked by policy',
  PINCODE_REJECTED: 'Pincode rejected',
  REMINDER_SENT: 'Reminder sent',
  HANDED_OFF: 'Handed to the desk',
  HUMAN_TAKEOVER: 'Desk took over',
  HUMAN_RELEASED: 'Handed back to the bot',
  OPS_MESSAGE: 'Desk sent a message',
  KB_ANSWERED: 'Answered from policy',
  LLM_CLASSIFIED: 'Language model consulted',
  AGENT_ABSTAINED: "Bot didn't understand",
  CUSTOMER_MESSAGE_DURING_TAKEOVER: 'Customer wrote during takeover',
  CHANGE_REQUESTED_AFTER_RESOLUTION: 'Customer asked to change a booked outcome',
  MODEL_CLASSIFIED: 'Intent model consulted',
  SLOT_PROPOSED: 'Slot proposed to the customer',
  WRONG_NUMBER_REPORTED: 'Customer says wrong number',
  CALLBACK_REQUESTED: 'Customer asked for a call',
  VOICE_CALL_PLACED: 'Voice call placed',
  VOICE_CALL_FAILED: 'Voice call failed',
  VOICE_CALL_ANSWERED: 'Voice call answered',
  VOICE_CALL_DECLINED: 'Customer declined the call',
  VOICE_CALL_ENDED: 'Call ended',
  DEMO_WAIT_SKIPPED: 'Demo: waiting time skipped',
  VOICE_INPUT: 'Customer answered on the call',
  READER_READ: 'Message understood',
  READER_CORRECTED: 'Desk corrected the reading',
  COURIER_DISPUTED: "Customer disputes the courier's reason",
  FLAGGED_FOR_DESK: 'Flagged for the desk',
  APPROVAL_ASKED: 'Waiting for a person to approve',
  APPROVAL_WITHDRAWN: 'Customer wrote again, approval request taken back',
  APPROVED: 'Desk approved',
  APPROVAL_DECLINED: 'Desk declined',
  READER_CHECKED: 'Desk checked the reading: right',
  PERSONAL_DETAILS_ERASED: 'Personal details erased',
};

// what our reader can decide a message means, in the desk's words

const S = {
  token: sessionStorage.getItem('ops_token'),
  me: null,
  selected: null,
  tab: 'chat',
  lastMsgId: 0,
  sig: {},
  timer: null,
};
const $ = (id) => document.getElementById(id);
const call = (path, opts = {}) => api(path, { ...opts, token: S.token });
const can = (role) => ({ viewer: 1, agent: 2, admin: 3 })[S.me?.role] >= ({ viewer: 1, agent: 2, admin: 3 })[role];

// ------------------------------------------------------------------ auth

async function start() {
  if (S.token) {
    try {
      S.me = await call('/api/ops/me');
      return boot();
    } catch {
      sessionStorage.removeItem('ops_token');
      S.token = null;
    }
  }
  $('login').hidden = false;
}

$('login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('login-error').textContent = '';
  try {
    const r = await api('/api/ops/login', { method: 'POST', body: { role: $('role').value, user: $('user').value.trim(), password: $('password').value } });
    S.token = r.token;
    sessionStorage.setItem('ops_token', r.token);
    S.me = { role: r.role, user: r.user };
    $('login').hidden = true;
    boot();
  } catch (err) {
    $('login-error').textContent = err.status === 401 ? 'That password does not match the selected role.' : `Sign-in failed: ${err.message}`;
  }
});

$('logout').addEventListener('click', () => {
  sessionStorage.removeItem('ops_token');
  location.reload();
});

// ------------------------------------------------------------------ shell

function boot() {
  $('app').hidden = false;
  $('me').textContent = `${S.me.user}, ${{ viewer: 'ops head (view only)', agent: 'desk agent', admin: 'admin' }[S.me.role]}`;
  $('new-ndr').hidden = !can('agent');
  $('corrections').hidden = !can('admin');
  $('review').hidden = !can('agent');
  loadModes().catch(() => {});
  setInterval(() => { if (!document.hidden) loadModes().catch(() => {}); }, 30_000);
  for (const [v, t] of Object.entries(REASONS)) {
    $('f-reason').append(el('option', { value: v, text: t }));
    $('n-reason').append(el('option', { value: v, text: t }));
  }
  for (const [v, t] of Object.entries(LANGS)) {
    $('f-lang').append(el('option', { value: v, text: t }));
    $('n-lang').append(el('option', { value: v, text: t }));
  }
  $('f-when').addEventListener('input', () => { S.pickedTime = true; refresh(); });
  for (const id of ['q', 'f-state', 'f-reason', 'f-lang', 'f-source', 'f-sort', 'f-needs']) $(id).addEventListener('input', () => refresh());
  const fromUrl = new URLSearchParams(location.search).get('c');
  if (fromUrl) select(fromUrl);
  refresh();
  S.timer = setInterval(() => {
    if (!document.hidden) refresh();
  }, 4000);
}

async function refresh() {
  try {
    await Promise.all([loadList(), loadMetrics(), S.selected ? loadDetail() : null]);
  } catch (err) {
    if (err.status === 401) {
      sessionStorage.removeItem('ops_token');
      location.reload();
    }
  }
}

function changed(key, value) {
  const sig = JSON.stringify(value);
  if (S.sig[key] === sig) return false;
  S.sig[key] = sig;
  return true;
}

// ------------------------------------------------------------------ metrics

const fmtMin = (m) => (m === null || m === undefined ? 'n/a' : m < 1 ? `${Math.max(1, Math.round(m * 60))} s` : m < 60 ? `${Math.round(m)} min` : `${(m / 60).toFixed(1)} h`);

/** the source and time filters, as the numbers and the list both use them */
const scope = () => ({ ...($('f-source').value ? { source: $('f-source').value } : {}), ...($('f-when').value ? { hours: $('f-when').value } : {}) });
const WIDER = { 24: '168', 168: '' };

async function loadMetrics() {
  const m = await call(`/api/ops/metrics?${new URLSearchParams(scope())}`);
  // a quiet day would show an empty console, so the first view widens until there is something to see
  if (!S.pickedTime && $('f-when').value && m.contacted < 5) {
    $('f-when').value = WIDER[$('f-when').value];
    return void loadList(), loadMetrics();
  }
  if (!changed('metrics', m)) return;
  const cells = [
    ['Contacted', m.contacted, m.queued ? `${m.queued} not contacted yet` : 'everyone in this view'],
    ['Replied', m.replied, `${m.replyRatePct}% of contacted`],
    ['Resolved', m.resolved, `${m.rto} returns confirmed`],
    ['Rescued', m.rescued, `${m.rescuedPct}% of contacted`],
    ['Median time to resolve', m.resolved ? fmtMin(m.medianTimeToResolveMin) : 'n/a', m.resolved ? `90th percentile ${fmtMin(m.p90TimeToResolveMin)}` : 'nothing resolved yet'],
    ['Cost per rescue', `₹${m.costPerRescuedInr.toFixed(2)}`, `${m.llmCalls} outside AI calls, ₹${m.llmCostInr.toFixed(2)} total`],
    ['Courier disputed', m.courierDisputed, m.disputesByCity.some((x) => x.unusual) ? `Look at ${m.disputesByCity.filter((x) => x.unusual).map((x) => x.city).join(', ')}` : m.courierDisputed ? 'no city stands out yet' : 'none so far'],
    ['Waiting for a person', m.needsOps, [m.needsOps && m.longestWaitMin ? `longest wait ${fmtMin(m.longestWaitMin)}` : '', m.wentQuiet ? `${m.wentQuiet} more went quiet` : ''].filter(Boolean).join(', ') || 'nobody waiting'],
  ];
  // yellow commercial number plates; the "need a human" plate turns rani pink when someone is waiting
  $('metrics').replaceChildren(
    ...cells.map(([k, v, s], i) => {
      const tone = i === cells.length - 1 ? (m.needsOps > 0 ? ' alert' : ' calm') : '';
      return el('div', { class: `plate${tone}` }, [el('div', { class: 'k', text: k }), el('div', { class: 'v', text: String(v) }), el('div', { class: 's', text: s, title: s })]);
    }),
  );
  const main = $('f-source').value === 'main', span = $('f-when').selectedOptions[0].text.toLowerCase();
  $('scope').hidden = !main;
  if (main) $('scope').replaceChildren(document.createTextNode(m.sampleFeed ? `Test chats we and visitors ran, ${span}. ${m.feedLeftOut ? `${m.feedLeftOut} sample parcels from the TMS feed are left out: no real person is behind them to answer. ` : ''}` : `Live chats, ${span}. `),
    ...(m.feedLeftOut ? [el('button', { type: 'button', text: 'Show everything', onclick: () => { S.pickedTime = true; $('f-source').value = ''; $('f-when').value = ''; refresh(); } })] : []));
  document.title = m.needsOps > 0 ? `(${m.needsOps}) NDR desk` : 'NDR desk';
}

// ------------------------------------------------------------------ list

async function loadList() {
  const p = new URLSearchParams();
  if ($('q').value.trim()) p.set('q', $('q').value.trim());
  if ($('f-state').value) p.set('state', $('f-state').value);
  if ($('f-reason').value) p.set('reason', $('f-reason').value);
  if ($('f-lang').value) p.set('language', $('f-lang').value);
  for (const [k, v] of Object.entries(scope())) p.set(k, v);
  if ($('f-needs').checked) p.set('needsOps', '1');
  p.set('sort', $('f-sort').value);
  const { conversations } = await call(`/api/ops/conversations?${p}`);
  if (!changed('list', [conversations, S.selected])) return;
  const list = $('list');
  if (!conversations.length) {
    list.replaceChildren(el('div', { class: 'empty', text: 'No conversations match these filters. New NDRs from the TMS feed appear here automatically, or create a test NDR.' }));
    return;
  }
  list.replaceChildren(
    ...conversations.map((c) =>
      el(
        'button',
        { class: `row${c.needs_ops ? ' needs' : ''}`, role: 'listitem', type: 'button', 'aria-current': String(c.id === S.selected), onclick: () => select(c.id) },
        [
          el('div', { class: 'row-top' }, [el('span', { class: 'row-name', text: `${c.customer_name}, ${c.brand}` }), el('span', { class: 'small muted', text: timeAgo(c.updated_at) })]),
          el('div', { class: 'row-meta' }, [
            el('span', { class: 'awb', text: c.awb }),
            el('span', { text: REASONS[c.reason_code] ?? c.reason_code }),
            el('span', { class: 'tag', text: LANGS[c.language] ?? c.language }),
            c.needs_ops ? el('span', { class: `tag${['no_reply', 'stalled'].includes(c.ops_reason) ? '' : ' tag-tape'}`, text: { no_reply: 'Never answered', stalled: 'Stopped replying', going_in_circles: 'Worth a look', low_confidence: 'Worth a look', keeps_changing: 'Worth a look' }[c.ops_reason] ?? 'Needs a human' }) : null,
            c.mode === 'human' ? el('span', { class: 'tag tag-ink', text: `With ${c.assigned_to ?? 'desk'}` }) : null,
          ]),
          renderTrack(c, { mini: true }),
        ],
      ),
    ),
  );
}

// ------------------------------------------------------------------ detail

// on a phone the case replaces the list, and the phone's own back button returns to it
const phone = matchMedia('(max-width: 800px)');
function closeCase() {
  S.selected = null;
  S.sig.list = null;
  $('app').classList.remove('open');
  $('detail').replaceChildren(el('div', { class: 'empty', text: 'Pick a conversation to see the chat, its timeline and the TMS record.' }));
  scrollTo({ top: S.listY ?? 0, behavior: 'instant' });
  refresh();
}
function goBack() {
  if (history.state?.fromList) return history.back();
  history.replaceState(null, '', location.pathname);
  closeCase();
}
addEventListener('popstate', () => {
  if (!S.me) return;
  const id = new URLSearchParams(location.search).get('c');
  if (!id) closeCase();
  else if (id !== S.selected) select(id, { keepUrl: true });
});

function select(id, { keepUrl = false } = {}) {
  const fresh = !$('app').classList.contains('open');
  if (fresh) S.listY = scrollY;
  S.selected = id;
  S.lastMsgId = 0;
  S.sig.detail = null;
  S.sig.list = null;
  const url = `?c=${encodeURIComponent(id)}`;
  if (keepUrl || new URLSearchParams(location.search).get('c') === id) { /* the address already says so */ }
  else if (phone.matches && fresh) history.pushState({ fromList: true }, '', url);
  else history.replaceState(history.state, '', url);
  buildDetailShell();
  $('app').classList.add('open');
  if (phone.matches && fresh) scrollTo({ top: 0, behavior: 'instant' });
  refresh();
}

function buildDetailShell() {
  const pane = $('detail');
  pane.replaceChildren(
    el('div', { class: 'detail-inner' }, [
      el('button', { class: 'back', type: 'button', text: '‹ All cases', onclick: goBack }),
      el('div', { id: 'd-head' }),
      el('div', { id: 'd-track' }),
      el('div', { id: 'd-why' }),
      el('div', { class: 'controls', id: 'd-controls' }),
      el('div', { class: 'tabs', role: 'tablist' }, [
        tabButton('chat', 'Conversation'),
        tabButton('story', 'What happened'),
        tabButton('timeline', 'Timeline'),
        tabButton('tms', 'TMS record'),
      ]),
      el('section', { id: 'p-chat', role: 'tabpanel' }, [el('div', { class: 'convo', id: 'd-convo' }), el('div', { id: 'd-composer' }), el('div', { id: 'd-outcome' })]),
      el('section', { id: 'p-story', role: 'tabpanel', hidden: true }),
      el('section', { id: 'p-timeline', role: 'tabpanel', hidden: true }),
      el('section', { id: 'p-tms', role: 'tabpanel', hidden: true }),
    ]),
  );
  showTab(S.tab);
}

function tabButton(key, label) {
  return el('button', { class: 'tab', role: 'tab', type: 'button', id: `t-${key}`, 'aria-selected': String(S.tab === key), onclick: () => showTab(key), text: label });
}

function showTab(key) {
  S.tab = key;
  for (const k of ['chat', 'story', 'timeline', 'tms']) {
    const t = $(`t-${k}`);
    const p = $(`p-${k}`);
    if (t) t.setAttribute('aria-selected', String(k === key));
    if (p) p.hidden = k !== key;
  }
  if (key === 'tms') loadTms();
  if (key === 'story') loadStory();
}

async function loadDetail() {
  const id = S.selected;
  const d = await call(`/api/ops/conversations/${encodeURIComponent(id)}`);
  if (id !== S.selected) return;
  const c = d.conversation;

  if (changed('detail', [c, d.events.length, d.writes])) {
    $('d-head').replaceChildren(
      el('div', { class: 'd-head' }, [
        el('div', {}, [
          el('h2', { text: `${c.customer_name}, ${c.brand}` }),
          el('div', { class: 'd-facts' }, [
            el('span', { class: 'awb', text: c.awb }),
            el('span', { text: REASONS[c.reason_code] ?? c.reason_code }),
            el('span', { text: c.city }),
            el('span', { text: LANGS[c.language] ?? c.language }),
            el('span', { text: `₹${c.ndr?.cod_amount ?? ''} COD` }),
            el('span', { text: c.phone_masked }),
          ]),
        ]),
        el('div', { class: 'd-facts' }, [
          el('span', { class: `tag ${c.state === 'resolved' ? 'tag-ok' : c.needs_ops ? 'tag-tape' : c.state === 'opted_out' || c.state === 'closed' ? 'tag-stop' : ''}`, text: STATE_LABEL[c.state] ?? c.state }),
          c.outcome ? el('span', { class: 'tag', text: OUTCOME_LABEL[c.outcome] ?? c.outcome }) : null,
          el('span', { class: 'tag', text: c.source === 'simulation' ? 'Simulated TMS · No real booking' : `Source: ${c.source}` }),
        ]),
      ]),
    );
    $('d-track').replaceChildren(renderTrack(c));
    $('d-why').replaceChildren(c.ops_reason === 'needs_approval' && c.pending ? approvalBox(c) : c.needs_ops ? el('div', { class: 'why', text: OPS_REASON[c.ops_reason] ?? 'This conversation needs a person.' }) : '');
    const dispute = d.events.findLast(e => e.type === 'COURIER_DISPUTED' && e.conversation_id === c.id);
    const request = dispute?.detail?.proof_request;
    if (request) {
      const draft = el('p', { text: request });
      const copy = el('button', { type: 'button', class: 'btn', text: 'Copy proof request', onclick: async () => {
        try {
          await navigator.clipboard.writeText(request);
          toast('Copied. Send it through the courier channel.');
        } catch {
          const range = document.createRange();
          range.selectNodeContents(draft);
          window.getSelection().removeAllRanges();
          window.getSelection().addRange(range);
          toast('Request selected. Use Copy to copy the text.');
        }
      } });
      $('d-why').append(el('section', { class: 'proof-request' }, [
        el('strong', { text: 'Draft for the courier' }), draft, copy,
      ]));
    }
    renderControls(c);
    renderOutcome(c);
    renderTimeline(d.events, d.writes);
    if (S.tab === 'story') loadStory();
  }

  // chat: append only the new messages, so nothing jumps while the desk is reading
  const convo = $('d-convo');
  const fresh = d.messages.filter((m) => m.id > S.lastMsgId);
  for (const m of fresh) {
    convo.append(
      el('div', { class: `msg ${m.sender}${S.lastMsgId ? ' enter' : ''}` }, [
        m.text,
        el('span', { class: 'meta', text: `${{ customer: 'Customer', agent: 'Bot', ops: 'Desk', system: 'System' }[m.sender]} at ${clock(m.created_at)}` }),
      ]),
    );
    convo.lastChild.dataset.at = m.created_at;
    S.lastMsgId = m.id;
  }
  attachReadings(d);
  renderComposer(c);
}

/** Under each customer message: what the reader made of it, and one tap to correct it. Corrections become training data. */
function attachReadings(d) {
  const readings = d.events.filter((e) => e.type === 'READER_READ');
  const fixed = new Map(d.events.filter((e) => e.type === 'READER_CORRECTED').map((e) => [e.detail.reading, e.detail.intent]));
  const bubbles = [...$('d-convo').querySelectorAll('.msg.customer')];
  bubbles.forEach((b, i) => {
    const next = bubbles[i + 1]?.dataset.at ?? '9';
    const r = readings.find((e) => e.created_at >= b.dataset.at && e.created_at < next);
    if (!r) return;
    const state = fixed.get(r.id) ?? '';
    if (b.dataset.reading === `${r.id}${state}`) return;
    b.dataset.reading = `${r.id}${state}`;
    b.querySelector('.reading')?.remove();
    const name = (k) => MEANING[k] ?? k;
    const line = el('div', { class: 'reading' }, [
      el('span', { text: state ? `Corrected to: ${name(state)}` : `Read as: ${name(r.detail.intent)}, ${Math.round(r.detail.confidence * 100)}% sure${r.detail.used ? '' : ' (rules decided)'}` }),
    ]);
    if (can('agent') && !state) {
      const pick = el('select', { class: 'fix', 'aria-label': 'Correct this reading' }, [
        el('option', { value: '', text: 'Wrong?' }),
        ...Object.entries(MEANING).filter(([k]) => k !== r.detail.intent).sort((x, y) => x[1].localeCompare(y[1])).map(([value, text]) => el('option', { value, text })),
      ]);
      pick.addEventListener('change', async () => {
        if (!pick.value) return;
        try {
          await call(`/api/ops/conversations/${encodeURIComponent(S.selected)}/corrections`, { method: 'POST', body: { event_id: r.id, intent: pick.value } });
          toast('Saved. The next training run will learn from this message.');
          refresh();
        } catch (err) {
          pick.value = '';
          toast(err.message, 'error');
        }
      });
      line.append(pick);
    }
    b.append(line);
  });
}

function renderControls(c) {
  const box = $('d-controls');
  box.replaceChildren();
  if (!can('agent')) {
    box.append(el('span', { class: 'small muted', text: 'View-only access. Sign in as a desk agent to take over this chat.' }));
  } else if (c.mode === 'human') {
    box.append(el('button', { class: 'btn', type: 'button', text: 'Hand back to the bot', onclick: () => act(`/release`, {}, 'Handed back to the bot') }));
  } else if (c.state !== 'opted_out') {
    box.append(el('button', { class: 'btn btn-ink', type: 'button', text: 'Take over this chat', onclick: () => act(`/takeover`, {}, 'You have taken over this chat') }));
  }
  if (can('agent') && c.state !== 'opted_out') {
    box.append(
      el('button', {
        class: 'btn',
        type: 'button',
        text: 'Call the customer',
        onclick: async () => {
          try {
            await call(`/api/ops/conversations/${encodeURIComponent(S.selected)}/call`, { method: 'POST', body: {} });
            toast('Calling the customer now. Their keypad or spoken answers will show up in this chat.');
          } catch (err) {
            toast(err.message, 'error');
          }
          S.sig.detail = null;
          refresh();
        },
      }),
    );
  }
  if (can('admin') && ['resolved', 'closed', 'opted_out', 'handed_off'].includes(c.state) && !c.pending?.approval && c.customer_name !== 'Erased') {
    // two presses, because nothing can bring the details back
    const b = el('button', { class: 'btn btn-quiet', type: 'button', text: 'Erase personal details', onclick: () => {
      if (b.dataset.sure) return act('/erase', {}, 'Personal details erased').then(() => S.selected === c.id && select(c.id, { keepUrl: true })); // redraw: the chat view only adds new messages
      b.dataset.sure = '1';
      b.className = 'btn btn-danger';
      b.textContent = 'Erase name, address and chat for good?';
      setTimeout(() => { delete b.dataset.sure; b.className = 'btn btn-quiet'; b.textContent = 'Erase personal details'; }, 6000);
    } });
    box.append(b);
  }
  box.append(el('a', { class: 'btn btn-quiet', href: `/chat?c=${encodeURIComponent(c.id)}`, target: '_blank', rel: 'noopener', text: "Open the customer's view" }));
}

function renderComposer(c) {
  const box = $('d-composer');
  const show = can('agent') && c.mode === 'human' && c.state !== 'opted_out';
  if (!show) {
    box.replaceChildren(c.state === 'opted_out' ? el('p', { class: 'small muted', text: 'The customer opted out. Messaging is blocked.' }) : '');
    return;
  }
  if (box.querySelector('form')) return; // keep whatever the agent is typing
  const ta = el('textarea', { class: 'textarea', maxlength: 2000, placeholder: 'Message the customer', 'aria-label': 'Message the customer' });
  const form = el('form', { class: 'composer' }, [
    el('div', { class: 'composer-row' }, [ta, el('button', { class: 'btn btn-primary', type: 'submit', text: 'Send' })]),
    el('p', { class: 'small muted', text: 'Messages that promise refunds, discounts or free delivery are blocked.' }),
  ]);
  const quick = el('div', { class: 'quick', 'aria-label': `Ready replies in ${LANGS[c.language] ?? c.language}` });
  form.prepend(quick);
  call(`/api/ops/conversations/${encodeURIComponent(c.id)}/suggestions`)
    .then(({ suggestions }) =>
      quick.append(...suggestions.map((s) => el('button', { type: 'button', class: 'quick-btn', title: s.english, text: s.label, onclick: () => { ta.value = s.text; ta.focus(); } }))),
    )
    .catch(() => quick.remove());
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = ta.value.trim();
    if (!text) return;
    try {
      await call(`/api/ops/conversations/${encodeURIComponent(S.selected)}/messages`, { method: 'POST', body: { text } });
      ta.value = '';
      refresh();
    } catch (err) {
      toast(err.message, 'error');
    }
  });
  box.replaceChildren(form);
}

function validDates() {
  // today to 3 days ahead in IST, never Sunday (the server and TMS validate again)
  const out = [];
  const ist = new Date(Date.now() + 330 * 60_000);
  for (let i = 0; i <= 3; i++) {
    const d = new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate() + i));
    if (d.getUTCDay() === 0) continue;
    out.push({ value: d.toISOString().slice(0, 10), label: d.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }) });
  }
  return out;
}

function renderOutcome(c) {
  const box = $('d-outcome');
  if (!can('agent') || c.state === 'opted_out') return box.replaceChildren();
  const date = el('select', { class: 'select', 'aria-label': 'Date' }, validDates().map((d) => el('option', { value: d.value, text: d.label })));
  const slot = el('select', { class: 'select', 'aria-label': 'Slot' }, ['morning', 'afternoon', 'evening'].map((s) => el('option', { value: s, text: s[0].toUpperCase() + s.slice(1) })));
  const line1 = el('input', { class: 'input', placeholder: 'House/flat, street', 'aria-label': 'Address line' });
  const landmark = el('input', { class: 'input', placeholder: 'Landmark', 'aria-label': 'Landmark' });
  const pincode = el('input', { class: 'input', placeholder: '6-digit pincode', inputmode: 'numeric', maxlength: 6, 'aria-label': 'Pincode' });
  const override = can('admin') ? el('label', { class: 'check small' }, [el('input', { type: 'checkbox', id: 'supersede' }), 'Override an existing booking (admin)']) : null;
  const body = () => ({ supersede: !!document.getElementById('supersede')?.checked });

  box.replaceChildren(
    el('details', { class: 'outcome' }, [
      el('summary', { text: 'Record an outcome for the customer' }),
      el('div', { class: 'outcome-body' }, [
        el('p', { class: 'small muted', text: 'Writes to the TMS through the same idempotent path as the bot, and confirms to the customer in their language. Repeating an action never books twice.' }),
        el('div', { class: 'outcome-grid' }, [
          el('fieldset', {}, [
            el('legend', { text: 'Book a re-attempt' }),
            date,
            slot,
            el('button', { class: 'btn btn-ink', type: 'button', text: 'Book re-attempt', onclick: () => act('/actions', { action: 'reattempt', payload: { date: date.value, slot: slot.value }, ...body() }, 'Re-attempt booked') }),
          ]),
          el('fieldset', {}, [
            el('legend', { text: 'Update the address' }),
            line1,
            landmark,
            pincode,
            el('button', {
              class: 'btn btn-ink',
              type: 'button',
              text: 'Update address',
              onclick: () => act('/actions', { action: 'address', payload: { line1: line1.value.trim(), pincode: pincode.value.trim(), ...(landmark.value.trim() ? { landmark: landmark.value.trim() } : {}) }, ...body() }, 'Address updated'),
            }),
          ]),
          el('fieldset', {}, [
            el('legend', { text: 'Payment or return' }),
            el('button', { class: 'btn', type: 'button', text: 'Switch to prepaid', onclick: () => act('/actions', { action: 'payment_mode', payload: { mode: 'prepaid' }, ...body() }, 'Switched to prepaid') }),
            el('button', { class: 'btn btn-danger', type: 'button', text: 'Confirm return (RTO)', onclick: () => act('/actions', { action: 'rto', payload: { reason: `Confirmed by desk (${S.me.user})` }, ...body() }, 'Return confirmed') }),
          ]),
        ]),
        override,
      ]),
    ]),
  );
}

async function act(suffix, body, okMessage) {
  try {
    const r = await call(`/api/ops/conversations/${encodeURIComponent(S.selected)}${suffix}`, { method: 'POST', body });
    toast(okMessage);
    if (r?.ok === false) toast(`Not written: ${r.message}`, 'error');
  } catch (err) {
    const code = err.data?.code;
    const friendly = {
      ALREADY_SCHEDULED: 'A different re-attempt is already booked. An admin can override it.',
      RTO_CONFIRMED: 'The return is already confirmed; nothing else can be booked.',
      SUNDAY: 'No deliveries on Sunday. Pick another day.',
      BAD_DATE: 'Re-attempts must be today to 3 days ahead.',
      NOT_SERVICEABLE: "We don't deliver to that pincode.",
      BAD_PINCODE: 'The pincode must have 6 digits.',
    }[code];
    toast(friendly ?? err.data?.issues?.[0]?.message ?? err.message, 'error');
  }
  S.sig.detail = null;
  refresh();
}

/** Approval mode: what the customer agreed to, and the two answers. */
function approvalBox(c) {
  const p = c.pending;
  const day = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
  const what = { reattempt: () => `Visit on ${day(p.date)}, ${p.slot}`, address: () => `New address: ${[p.line1, p.landmark, c.city, p.pincode].filter(Boolean).join(', ')}`, prepaid: () => 'Switch to paying online', rto: () => 'Return the parcel to the seller' }[p.kind]?.() ?? p.kind;
  return el('section', { class: 'approve' }, [
    el('div', {}, [el('strong', { text: what }), el('p', { text: p.approval?.stale ? 'The customer wrote again after saying yes. Read the chat, then decline this or record the outcome yourself.' : 'The customer said yes. Nothing is booked until you approve it.' })]),
    can('agent') ? el('div', { class: 'approve-actions' }, [
      p.approval?.stale ? null : el('button', { class: 'btn btn-ink', type: 'button', text: 'Approve and send', onclick: () => act('/decision', { approve: true }, 'Approved') }),
      el('button', { class: 'btn', type: 'button', text: 'Decline and ask again', onclick: () => act('/decision', { approve: false }, 'Declined. The customer was asked for another choice.') }),
    ]) : null,
  ]);
}

/** The case in order, in plain words, for someone who has to explain it. */
async function loadStory() {
  const box = $('p-story'), id = S.selected;
  if (!box || !id) return;
  if (!box.childElementCount) box.replaceChildren(el('p', { class: 'muted', text: 'Reading the case…' }));
  try {
    const s = await call(`/api/ops/conversations/${encodeURIComponent(id)}/story`);
    if (id !== S.selected) return;
    const state = (c) => (c.ok === true ? ['good', 'Yes'] : c.ok === false ? ['bad', 'Problem'] : ['open', 'Note']);
    const plain = [s.summary, '', ...s.checks.map((c) => `${state(c)[1]}: ${c.text}`), '', ...s.steps.map((x) => `${clock(x.at)}  ${x.title}${x.text ? `. ${x.text}` : ''}${x.quote ? `\n       "${x.quote}"` : ''}`)].join('\n');
    box.replaceChildren(el('div', { class: 'story' }, [
      el('p', { class: 'story-sum', text: s.summary }),
      el('ul', { class: 'checks' }, s.checks.map((c) => el('li', { class: state(c)[0] }, [el('b', { text: state(c)[1] }), el('span', { text: c.text })]))),
      el('div', {}, [el('button', { class: 'btn', type: 'button', text: 'Copy this account', onclick: () => navigator.clipboard.writeText(plain).then(() => toast('Copied. It contains the customer’s messages, so share it only inside the company.'), () => toast("Couldn't copy. Select the text instead.", 'error')) })]),
      el('ol', { class: 'steps' }, s.steps.map((x) => el('li', { class: x.tone ?? '' }, [el('time', { text: clock(x.at) }), el('div', {}, [el('strong', { text: x.title }), x.text ? el('p', { text: x.text }) : null, x.quote ? el('q', { text: x.quote }) : null])]))),
    ]));
  } catch (err) {
    box.replaceChildren(el('p', { class: 'muted', text: `Couldn't load the account: ${err.message}` }));
  }
}

function renderTimeline(events, writes) {
  const items = events.map((e) => {
    const d = e.detail ?? {};
    const bits = [];
    if (d.action) bits.push(`action ${d.action}`);
    if (d.code) bits.push(`code ${d.code}`);
    if (d.via) bits.push(`via ${d.via}`);
    if (d.outcome) bits.push(OUTCOME_LABEL[d.outcome] ?? d.outcome);
    if (d.reason && e.type !== 'NDR_RECEIVED') bits.push(String(d.reason));
    if (e.type === 'NDR_RECEIVED') bits.push(`${REASONS[d.reason] ?? d.reason}, attempt ${d.attempt_no}${d.remark ? `: "${d.remark}"` : ''}`);
    if (d.pincode) bits.push(`pincode ${d.pincode} (${d.verdict})`);
    if (d.provider !== undefined) bits.push(d.provider ? `${d.provider}: ${d.intent?.intent} (${Math.round((d.intent?.confidence ?? 0) * 100)}%), ${d.ms} ms` : 'no provider answered');
    if (e.type === 'READER_READ') bits.push(`${MEANING[d.intent] ?? d.intent} (${Math.round((d.confidence ?? 0) * 100)}%), ${d.ms} ms${d.used ? '' : ', rules decided'}`);
    if (e.type === 'READER_CORRECTED') bits.push(`from "${MEANING[d.was] ?? d.was}" to "${MEANING[d.intent] ?? d.intent}"`);
    if (e.type === 'MODEL_CLASSIFIED') bits.push(`${d.intent} (${Math.round((d.confidence ?? 0) * 100)}%)${d.used ? '' : ', below the gate, not used'}`);
    if (e.type === 'SLOT_PROPOSED') bits.push(`${d.date} ${d.slot}, because ${String(d.reason).replace('_', ' ')}`);
    if (d.trigger) bits.push(`trigger: ${String(d.trigger).replace('_', ' ')}`);
    if (d.digits) bits.push(`pressed ${d.digits}`);
    if (d.user) bits.push(`by ${d.user}`);
    if (d.id) bits.push(`entry "${d.id}"`);
    if (d.key) bits.push(`key ${String(d.key).slice(0, 14)}…`);
    return el('div', { class: 'ev' }, [
      el('time', { text: clock(e.created_at) }),
      el('div', {}, [el('div', { class: 'what', text: EVENT_LABEL[e.type] ?? e.type }), el('div', { class: 'detail-line', text: [e.actor, ...bits].join(', ') })]),
    ]);
  });
  const ledger = writes.length
    ? [
        el('h3', { class: 'section-title', text: 'TMS write ledger' }),
        ...writes.map((w) =>
          el('div', { class: 'ev' }, [
            el('time', { text: clock(w.created_at) }),
            el('div', {}, [
              el('div', { class: 'what', text: `${w.action}: ${w.status}` }),
              el('div', { class: 'detail-line', text: `attempts ${w.attempts}${w.verified_by ? `, confirmed by ${w.verified_by}` : ''}${w.error_code ? `, last error ${w.error_code}` : ''}, key ${w.key}` }),
            ]),
          ]),
        ),
      ]
    : [];
  $('p-timeline').replaceChildren(el('h3', { class: 'section-title', text: 'Every event for this shipment' }), el('div', { class: 'events' }, items), ...ledger);
}

async function loadTms() {
  const box = $('p-tms');
  if (!box || !S.selected) return;
  box.replaceChildren(el('p', { class: 'muted', text: 'Reading the shipment from the TMS…' }));
  try {
    const { shipment: s, simulated } = await call(`/api/ops/conversations/${encodeURIComponent(S.selected)}/tms`);
    box.replaceChildren(
      el('h3', { class: 'section-title', text: simulated ? 'Simulated TMS · No real booking' : 'Live from the TMS' }),
      el('dl', { class: 'kv' }, [
        el('dt', { text: 'Status' }), el('dd', { text: s.status }),
        el('dt', { text: 'Next attempt' }), el('dd', { text: s.next_attempt ? `${s.next_attempt.date}, ${s.next_attempt.slot}` : 'none' }),
        el('dt', { text: 'Address' }), el('dd', { text: [s.address.line1, s.address.landmark, s.address.city, s.address.pincode].filter(Boolean).join(', ') }),
        el('dt', { text: 'Payment' }), el('dd', { text: s.payment_mode }),
        el('dt', { text: 'Opted out' }), el('dd', { text: s.opted_out ? 'yes' : 'no' }),
      ]),
      el('h3', { class: 'section-title', text: 'TMS timeline' }),
      el('div', { class: 'events' }, (s.timeline ?? []).map((t) => el('div', { class: 'ev' }, [el('time', { text: clock(t.at) }), el('div', {}, [el('div', { class: 'what', text: t.event }), el('div', { class: 'detail-line', text: t.detail ?? '' })])]))),
    );
  } catch (err) {
    box.replaceChildren(el('p', { class: 'muted', text: `Couldn't read the TMS right now (${err.message}). It's often busy; try again in a minute.` }));
  }
}

// ------------------------------------------------------------------ dialogs

$('new-ndr').addEventListener('click', () => $('dlg-ndr').showModal());
$('ndr-form').addEventListener('submit', async (e) => {
  if (e.submitter?.value !== 'create') return;
  e.preventDefault();
  const btn = $('n-create');
  btn.disabled = true;
  btn.textContent = 'Creating…';
  try {
    const r = await call('/api/ops/sandbox-ndr', { method: 'POST', body: { reason_code: $('n-reason').value, language: $('n-lang').value, customer_name: $('n-name').value.trim() || 'Asha Verma' } });
    $('dlg-ndr').close();
    toast(`Created ${r.awb}. The customer chat opened in a new tab.`);
    window.open(`/chat?c=${encodeURIComponent(r.conversation_id)}`, '_blank', 'noopener');
    select(r.conversation_id);
  } catch (err) {
    toast(`Couldn't create the NDR: ${err.message}`, 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Create and open chat';
  }
});

async function download(path, name) {
  try {
    const r = await fetch(path, { headers: { authorization: `Bearer ${S.token}` } });
    if (!r.ok) throw new Error(`the server answered ${r.status}`);
    const a = el('a', { href: URL.createObjectURL(await r.blob()), download: name });
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  } catch (err) {
    toast(`Couldn't download: ${err.message}`, 'error');
  }
}
$('export').addEventListener('click', () => download('/api/ops/export.csv', 'ndr-cases.csv'));
$('corrections').addEventListener('click', () => download('/api/ops/corrections.jsonl', 'corrections.jsonl'));

$('health').addEventListener('click', async () => {
  $('dlg-health').showModal();
  const body = $('health-body');
  try {
    const h = await call('/api/ops/health');
    body.replaceChildren(
      el('dl', { class: 'kv' }, [
        el('dt', { text: 'TMS calls (recent)' }), el('dd', { text: `${h.tms.calls}, of which ${h.tms.retries} retries and ${h.tms.throttled} rate-limited` }),
        el('dt', { text: 'TMS latency' }), el('dd', { text: `p50 ${h.tms.p50Ms ?? 'n/a'} ms, p95 ${h.tms.p95Ms ?? 'n/a'} ms` }),
        el('dt', { text: 'TMS responses' }), el('dd', { text: Object.entries(h.tms.byStatus).map(([k, v]) => `${k === '0' ? 'network error' : k}: ${v}`).join(', ') || 'none yet' }),
        el('dt', { text: 'Writes' }), el('dd', { text: `${Object.entries(h.writes).map(([k, v]) => `${k} ${v}`).join(', ') || 'none yet'}; ${h.unconfirmedWrites} waiting for confirmation` }),
        el('dt', { text: 'Language model' }), el('dd', { text: h.config.llmProviders.length ? h.config.llmProviders.join(', then ') : 'off (rules only)' }),
        el('dt', { text: 'Message reader' }), el('dd', { text: h.config.reader ? `our own model, ${h.config.reader.labels} meanings, running on this server (${h.config.memoryMb} MB in use)` : 'off: rules and the small model only' }),
        el('dt', { text: 'Intent model' }), el('dd', { text: h.config.intentModel ? `loaded, ${Math.round((h.config.intentModel.goldTestAccuracy ?? 0) * 100)}% on held-out sample conversations` : 'not loaded' }),
        el('dt', { text: 'Voice calls' }), el('dd', { text: { phone: 'by phone (Twilio)', web: "inside the customer's open chat page; real phone calls need a Twilio account" }[h.config.voiceCalls] ?? 'off' }),
        el('dt', { text: 'Reminder' }), el('dd', { text: `after ${h.config.reminderAfterMin} min, hand-off ${h.config.handoffAfterMin} min later` }),
        el('dt', { text: 'Opt-out scope' }), el('dd', { text: h.config.optOutScope }),
        el('dt', { text: 'Server up since' }), el('dd', { text: new Date(h.startedAt).toLocaleString() }),
      ]),
      ...(h.tms.recentErrors.length
        ? [el('h3', { class: 'section-title', text: 'Recent TMS errors (retried automatically)' }), ...h.tms.recentErrors.map((r) => el('p', { class: 'small', text: `${clock(r.at)} ${r.method} ${r.path}: ${r.error} (attempt ${r.attempt})` }))]
        : []),
    );
  } catch (err) {
    body.textContent = `Couldn't load health: ${err.message}`;
  }
});
// Results against the targets in docs/discovery.md. Too few chats means no verdict.
$('report').addEventListener('click', async () => {
  $('dlg-report').showModal();
  const body = $('report-body'), select = $('f-source');
  try {
    const m = await call(`/api/ops/metrics?${new URLSearchParams(scope())}`);
    const table = (heads, rows) => el('table', { class: 'rep' }, [
      el('thead', {}, [el('tr', {}, heads.map((h) => el('th', { scope: 'col', text: h })))]),
      el('tbody', {}, rows.map((r) => el('tr', {}, r.map((x) => (x instanceof Node ? x : el('td', { text: String(x) })))))),
    ]);
    // chats we opened ourselves say nothing about how real customers behave
    const people = (n, ok) => (m.sampleFeed ? el('td', { text: 'Needs a real pilot' }) : judge(n, ok));
    const judge = (n, ok) => (n < 30 ? el('td', { text: 'Too early to say' }) : el('td', { class: ok ? 'ok' : 'off', text: ok ? 'On target' : 'Off target' }));
    body.replaceChildren(
      el('p', { class: 'small', text: `${select.value === 'main' ? 'Test chats in the console and through the graders\' hooks' : select.value ? select.selectedOptions[0].text : 'All sources except the simulated TMS, including demo and test chats'}, ${$('f-when').selectedOptions[0].text.toLowerCase()}: ${m.contacted} customers contacted. Verdicts need at least 30.` }),
      table(['Measure', 'Now', '4-week target', 'Verdict'], [
        ['Customers who reply', `${m.replyRatePct}%`, 'Over 60%', people(m.contacted, m.replyRatePct > 60)],
        ['Median time to resolve', m.resolved ? fmtMin(m.medianTimeToResolveMin) : 'n/a', 'Under 2 hours', people(m.resolved, m.medianTimeToResolveMin < 120)],
        ['AI cost per rescue', m.rescued ? `₹${m.costPerRescuedInr.toFixed(2)}` : 'n/a', 'Under ₹10', judge(m.rescued, m.costPerRescuedInr < 10)],
        ['Shipments with more than one visit booked', m.doubleBookings, 'Zero', el('td', { class: m.doubleBookings ? 'off' : 'ok', text: m.doubleBookings ? 'Check these' : 'On target' })],
        ['Rescued', `${m.rescuedPct}%`, 'Set in week 1', 'Early sign for the return rate'],
        ['Visits the customer disputes', `${m.courierDisputedPct}%`, 'Set in week 1', 'Baseline first'],
      ]),
      el('h3', { class: 'section-title', text: 'Rescued, by what went wrong' }),
      table(['Reason', 'Contacted', 'Rescued', 'Share'], m.rescueByReason.map((r) => [REASONS[r.reason] ?? r.reason, r.contacted, r.rescued, `${r.rescuedPct}%`])),
      el('h3', { class: 'section-title', text: 'Disputed visits, by city' }),
      m.disputesByCity.length ? table(['City', 'Replied', 'Disputed', 'Rate', 'Verdict'], m.disputesByCity.map((r) => [r.city, r.replied, r.disputed, r.enough ? `${r.pct}%` : 'Not shown yet', el('td', { class: r.unusual ? 'off' : '', text: r.unusual ? 'Unusually high: ask for visit proof' : r.enough ? 'In line with the rest' : 'Not enough replies' })])) : el('p', { class: 'small', text: 'None so far.' }),
      el('p', { class: 'small', text: 'A rate needs at least 100 replies from a city. A dispute is a reason to ask for proof, not proof that a courier lied.' }),
      el('p', { class: 'small', text: 'The return rate itself (31% today, target under 24%) needs delivery results from the TMS, so it is not shown here.' }),
    );
  } catch (err) {
    body.textContent = `Couldn't load the report: ${err.message}`;
  }
});
$('report-close').addEventListener('click', () => $('dlg-report').close());

// ------------------------------------------------------------------ bot controls and the weekly check

const MODE = { live: 'Bot works by itself', visits: 'Bot books visits, a person approves the rest', approve: 'A person approves everything', paused: 'Paused: people answer' };
async function loadModes() {
  const m = await call('/api/ops/brand-modes');
  const held = m.brands.filter((b) => b.mode !== 'live');
  $('held').hidden = !held.length;
  $('held').textContent = held.map((b) => `${b.brand}: ${{ paused: 'bot paused', approve: 'every update needs approval', visits: 'address, payment and returns need approval' }[b.mode]}`).join('. ');
  return m;
}
async function renderModes() {
  const body = $('controls-body');
  try {
    const m = await loadModes();
    body.replaceChildren(
      ...m.brands.map((b) => {
        const pick = el('select', { class: 'select', 'aria-label': `Who decides for ${b.brand}`, disabled: !can('agent') }, Object.entries(MODE).map(([value, text]) => el('option', { value, text, selected: value === b.mode })));
        pick.addEventListener('change', async () => {
          try {
            await call('/api/ops/brand-modes', { method: 'POST', body: { brand: b.brand, mode: pick.value } });
            toast(`${b.brand}: ${MODE[pick.value]}`);
          } catch (err) { toast(err.message, 'error'); }
          renderModes();
        });
        return el('div', { class: 'brand-row' }, [el('strong', { text: b.brand }), pick, el('span', { class: 'small muted', text: b.mode === 'live' ? `${b.open} open of ${b.cases} cases` : `Set by ${b.by} at ${clock(b.at)}${b.until ? `, back to normal at ${clock(b.until)}` : ''}` })]);
      }),
      el('p', { class: 'small', text: `Updates the customer already confirmed still go through. STOP always works. Automated tests are not affected.${m.resetMin ? ` This is a shared demo, so a setting ends by itself after ${m.resetMin} minutes.` : ''}` }),
    );
  } catch (err) { body.textContent = `Couldn't load the controls: ${err.message}`; }
}
$('controls').addEventListener('click', () => { $('dlg-controls').showModal(); renderModes(); });
$('held').addEventListener('click', () => $('controls').click());

async function renderReview() {
  const body = $('review-body');
  try {
    const r = await call('/api/ops/review');
    if (!r.items.length) return body.replaceChildren(el('p', { text: 'No messages to check from the last 7 days. Start a test chat and they will appear here.' }));
    const judge = async (i, intent) => {
      try {
        await call(`/api/ops/conversations/${encodeURIComponent(i.conversation_id)}/corrections`, { method: 'POST', body: { event_id: i.id, intent } });
        await renderReview();
      } catch (err) { toast(err.message, 'error'); }
    };
    body.replaceChildren(
      el('p', { style: 'margin:0;color:var(--ink);font-weight:600', role: 'status', text: r.checked ? `${r.right} of ${r.checked} checked were right. ${r.items.length - r.checked} left.` : `${r.items.length} to check.` }),
      ...r.items.map((i) => {
        const wrong = el('select', { class: 'select', 'aria-label': 'What it really means' }, [el('option', { value: '', text: 'Wrong, it means…' }), ...Object.entries(MEANING).filter(([k]) => k !== i.intent).sort((x, y) => x[1].localeCompare(y[1])).map(([value, text]) => el('option', { value, text }))]);
        wrong.addEventListener('change', () => wrong.value && judge(i, wrong.value));
        return el('div', { class: 'rv' }, [
          el('p', { text: i.text }),
          el('p', { class: 'small muted', text: `${LANGS[i.language] ?? i.language}. Read as: ${MEANING[i.intent] ?? i.intent.replaceAll('_', ' ')}, ${Math.round(i.confidence * 100)}% sure` }),
          i.verdict ? el('p', { class: 'small', style: `color:var(--${i.verdict === 'right' ? 'green' : 'vermilion'});font-weight:600`, text: i.verdict === 'right' ? 'Right' : `Wrong: ${MEANING[i.correct] ?? i.correct}` })
            : el('div', { class: 'rv-act' }, [el('button', { class: 'btn', type: 'button', text: 'Right', onclick: () => judge(i, i.intent) }), wrong]),
        ]);
      }),
      el('p', { class: 'small', text: 'Names and numbers are masked, but a street name can remain, so treat this list as private. One message in five is kept aside for testing and never used for training. Messages read by fixed rules alone, such as STOP, are not in this list.' }),
    );
  } catch (err) { body.textContent = `Couldn't load the check: ${err.message}`; }
}
$('review').addEventListener('click', () => { $('dlg-review').showModal(); renderReview(); });
for (const b of document.querySelectorAll('[data-close]')) b.addEventListener('click', () => b.closest('dialog').close());

$('health-close').addEventListener('click', () => $('dlg-health').close());

start();
