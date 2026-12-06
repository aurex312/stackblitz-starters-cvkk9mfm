const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const app = express();
const PORT = process.env.PORT || 3000;
const STORE_PATH = path.join(__dirname, 'aurex_store.json');

app.use(express.json({ limit: '25mb' }));
app.use(express.static(__dirname));

const DEFAULT_WALLETS = {
  NAYAPAY: process.env.WALLET_NAYAPAY || '03256098796 • SOOBA KHAN',
  TRC20: process.env.WALLET_TRC20 || 'TER4vxuCgwKT4cymyC2NRZgVYnvWn6dFC9',
  BEP20: process.env.WALLET_BEP20 || '0xe37ab67b88eadcb56c05fe80ebde4ea5786962aa'
};

const VIP_PLANS = [
  { level: 1, name: 'VIP 1 • Micro Scalper', price: 5, days: 20, daily: 0.42, requiresInvites: 0 },
  { level: 2, name: 'VIP 2 • Bronze Node', price: 25, days: 20, daily: 2.25, requiresInvites: 0 },
  { level: 3, name: 'VIP 3 • Silver Pulse', price: 50, days: 20, daily: 4.75, requiresInvites: 0 },
  { level: 4, name: 'VIP 4 • Gold Matrix', price: 100, days: 20, daily: 10.00, requiresInvites: 0 },
  { level: 5, name: 'VIP 5 • Platinum Pro', price: 250, days: 25, daily: 26.50, requiresInvites: 0 },
  { level: 6, name: 'VIP 6 • Diamond Syndicate', price: 500, days: 30, daily: 58.00, requiresInvites: 3 },
  { level: 7, name: 'VIP 7 • Emerald Whale', price: 1000, days: 30, daily: 122.00, requiresInvites: 3 },
  { level: 8, name: 'VIP 8 • Sovereign Vault', price: 2500, days: 30, daily: 320.00, requiresInvites: 3 },
  { level: 9, name: 'VIP 9 • Imperial Apex', price: 5000, days: 30, daily: 680.00, requiresInvites: 3 }
];

const SPIN_REWARD_POOL = [0.20, 0.30, 0.50, 0.70];
const SESSIONS = new Map();

function loadStore() {
  try {
    if (fs.existsSync(STORE_PATH)) {
      const raw = JSON.parse(fs.readFileSync(STORE_PATH, 'utf8'));
      return {
        users: Array.isArray(raw.users) ? raw.users : [],
        orders: Array.isArray(raw.orders) ? raw.orders : [],
        subscriptions: Array.isArray(raw.subscriptions) ? raw.subscriptions : [],
        supportMessages: Array.isArray(raw.supportMessages) ? raw.supportMessages : [],
        wallets: {
          NAYAPAY: (raw.wallets && raw.wallets.NAYAPAY) || DEFAULT_WALLETS.NAYAPAY,
          TRC20: (raw.wallets && raw.wallets.TRC20) || DEFAULT_WALLETS.TRC20,
          BEP20: (raw.wallets && raw.wallets.BEP20) || DEFAULT_WALLETS.BEP20
        }
      };
    }
  } catch (err) {
    console.error('Failed to load store:', err);
  }
  return {
    users: [],
    orders: [],
    subscriptions: [],
    supportMessages: [],
    wallets: { ...DEFAULT_WALLETS }
  };
}

let store = loadStore();

function saveStore() {
  try {
    fs.writeFileSync(STORE_PATH, JSON.stringify(store, null, 2), 'utf8');
  } catch (err) {
    console.error('Failed to save store:', err);
  }
}

function hashPassword(pw) {
  return crypto.createHash('sha256').update(String(pw)).digest('hex');
}

function generateUid(users) {
  const existing = new Set(users.map(u => String(u.user_uid)));
  let uid = '';
  for (let i = 0; i < 50; i++) {
    uid = String(Math.floor(1000000 + Math.random() * 9000000));
    if (!existing.has(uid)) return uid;
  }
  return String(Date.now()).slice(-7);
}

function normalizePhone(dialCode, phone) {
  const dc = String(dialCode || '+92').replace(/[^\d+]/g, '');
  const ph = String(phone || '').replace(/[^\d]/g, '');
  return `${dc}${ph}`;
}

function findUserByPhone(dialCode, phone) {
  const target = normalizePhone(dialCode, phone);
  return store.users.find(u => normalizePhone(u.dial_code, u.phone) === target) || null;
}

function findUserByUid(uid) {
  if (!uid) return null;
  return store.users.find(u => String(u.user_uid) === String(uid).trim() || String(u.ref_code) === String(uid).trim()) || null;
}

function getAuthedUser(req) {
  const auth = req.headers.authorization || '';
  if (auth.startsWith('Bearer ')) {
    const token = auth.slice(7).trim();
    const uid = SESSIONS.get(token);
    if (uid) return findUserByUid(uid);
  }
  const body = req.body || {};
  const q = req.query || {};
  if (body.userUid) {
    const byUid = findUserByUid(body.userUid);
    if (byUid) return byUid;
  }
  if (body.dialCode && body.phone) {
    const byPhone = findUserByPhone(body.dialCode, body.phone);
    if (byPhone) return byPhone;
  }
  if (q.dialCode && q.phone) {
    const byPhone = findUserByPhone(q.dialCode, q.phone);
    if (byPhone) return byPhone;
  }
  return null;
}

function issueToken(user) {
  const token = crypto.randomBytes(24).toString('hex');
  SESSIONS.set(token, user.user_uid);
  return token;
}

function sanitizeUser(u) {
  const { password_hash, ...safe } = u;
  return {
    ...safe,
    balance: Number((Number(u.balance) || 0).toFixed(2)),
    today_yield: Number((Number(u.today_yield) || 0).toFixed(2)),
    team_rebate: Number((Number(u.team_rebate) || 0).toFixed(2)),
    pending_spin_reward: Number((Number(u.pending_spin_reward) || 0).toFixed(2)),
    active_invites: Number(u.active_invites || 0),
    spins_left: Number(u.spins_left ?? 2),
    vip_level: Number(u.vip_level || 0),
    plan_days_left: Number(u.plan_days_left || 0),
    has_deposited: Boolean(u.has_deposited),
    channel_reward_claimed: Boolean(u.channel_reward_claimed)
  };
}

function buildUserPayload(user, token = null) {
  const userOrders = store.orders
    .filter(o => o.user_uid === user.user_uid)
    .sort((a, b) => (b.id || 0) - (a.id || 0));

  const userSubs = store.subscriptions
    .filter(s => s.user_uid === user.user_uid)
    .sort((a, b) => (b.id || 0) - (a.id || 0));

  const payload = {
    user: sanitizeUser(user),
    orders: userOrders,
    subscriptions: userSubs,
    wallets: { ...store.wallets }
  };
  if (token) payload.token = token;
  return payload;
}

// =========================================================
// AUTH ROUTES
// =========================================================
app.post('/api/auth/register', (req, res) => {
  const { fullName, countryCode, countryFlag, dialCode, phone, password, inviteCode } = req.body || {};
  if (!fullName || !phone || !password || String(password).length < 4) {
    return res.status(400).json({ error: 'Name, mobile number, and password (min 4 chars) are required.' });
  }

  const existing = findUserByPhone(dialCode || '+92', phone);
  if (existing) {
    return res.status(409).json({ error: 'This mobile number is already registered. Please Sign In.' });
  }

  const userUid = generateUid(store.users);
  const sponsor = inviteCode ? findUserByUid(inviteCode) : null;

  const newUser = {
    id: Date.now() + Math.floor(Math.random() * 1000),
    user_uid: userUid,
    ref_code: userUid,
    full_name: String(fullName).trim(),
    country_code: countryCode || 'PK',
    country_flag: countryFlag || '🇵🇰',
    dial_code: dialCode || '+92',
    phone: String(phone).trim(),
    password_hash: hashPassword(password),
    sponsor_uid: sponsor ? sponsor.user_uid : null,
    active_invites: 0,
    spins_left: 2,
    has_deposited: false,
    pending_spin_reward: 0,
    channel_reward_claimed: false,
    balance: 0,
    today_yield: 0,
    team_rebate: 0,
    vip_level: 0,
    plan_days_left: 0,
    last_claim_at: null,
    created_at: new Date().toISOString()
  };

  store.users.push(newUser);
  saveStore();

  const token = issueToken(newUser);
  return res.json(buildUserPayload(newUser, token));
});

app.post('/api/auth/login', (req, res) => {
  const { dialCode, phone, password } = req.body || {};
  if (!phone || !password) {
    return res.status(400).json({ error: 'Mobile number and password are required.' });
  }

  const user = findUserByPhone(dialCode || '+92', phone);
  if (!user || user.password_hash !== hashPassword(password)) {
    return res.status(401).json({ error: 'Invalid mobile number or password.' });
  }

  const token = issueToken(user);
  return res.json(buildUserPayload(user, token));
});

app.post('/api/auth/session', (req, res) => {
  const { dialCode, phone } = req.body || {};
  const user = findUserByPhone(dialCode || '+92', phone);
  if (!user) {
    return res.status(404).json({ error: 'Session not found' });
  }
  return res.json(buildUserPayload(user));
});

app.get('/api/user/profile', (req, res) => {
  const user = getAuthedUser(req);
  if (!user) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  return res.json(buildUserPayload(user));
});

// =========================================================
// DEPOSITS & WITHDRAWALS (NAYAPAY #1 PRIORITY)
// =========================================================
app.post('/api/orders/deposit', (req, res) => {
  const user = getAuthedUser(req);
  if (!user) {
    return res.status(401).json({ error: 'Please sign in first.' });
  }

  const amount = Number(req.body.amount);
  const network = String(req.body.network || 'NAYAPAY').toUpperCase();
  const proofData = req.body.proofData || req.body.proof_data || '';

  if (!amount || amount < 5) {
    return res.status(400).json({ error: 'Minimum deposit is $5.00.' });
  }
  if (!proofData) {
    return res.status(400).json({ error: 'Payment screenshot is required.' });
  }

  const orderId = 'DEP-' + Math.floor(100000 + Math.random() * 900000);
  const createdAt = new Date().toLocaleString();

  const order = {
    id: Date.now() + Math.floor(Math.random() * 1000),
    order_id: orderId,
    order_code: orderId,
    user_uid: user.user_uid,
    order_type: 'Deposit',
    type: 'deposit',
    network: ['NAYAPAY', 'TRC20', 'BEP20'].includes(network) ? network : 'NAYAPAY',
    amount: Number(amount.toFixed(2)),
    status: 'Pending',
    proof_data: proofData,
    created_at: createdAt
  };

  store.orders.push(order);
  saveStore();

  return res.json({
    ...buildUserPayload(user),
    orderId,
    createdAt,
    order
  });
});

app.post('/api/orders/withdraw', (req, res) => {
  const user = getAuthedUser(req);
  if (!user) {
    return res.status(401).json({ error: 'Please sign in first.' });
  }

  const amount = Number(req.body.amount);
  const network = String(req.body.network || 'NAYAPAY').toUpperCase();
  const address = String(req.body.address || req.body.wallet_address || '').trim();

  if (!amount || amount < 10) {
    return res.status(400).json({ error: 'Minimum withdrawal is $10.00.' });
  }
  if (!address) {
    return res.status(400).json({ error: 'Destination account / wallet address is required.' });
  }
  if (Number(user.balance) < amount) {
    return res.status(400).json({ error: 'Insufficient available balance.' });
  }

  user.balance = Number((Number(user.balance) - amount).toFixed(2));
  const orderId = 'WDR-' + Math.floor(100000 + Math.random() * 900000);
  const createdAt = new Date().toLocaleString();

  const order = {
    id: Date.now() + Math.floor(Math.random() * 1000),
    order_id: orderId,
    order_code: orderId,
    user_uid: user.user_uid,
    order_type: 'Withdraw',
    type: 'withdraw',
    network: ['NAYAPAY', 'TRC20', 'BEP20'].includes(network) ? network : 'NAYAPAY',
    address,
    amount: Number(amount.toFixed(2)),
    status: 'Pending',
    created_at: createdAt
  };

  store.orders.push(order);
  saveStore();

  return res.json({
    ...buildUserPayload(user),
    orderId,
    createdAt,
    order
  });
});

// =========================================================
// VIP PLAN ACTIVATION (1 ACTIVE PLAN AT A TIME)
// =========================================================
function handlePlanActivation(req, res) {
  const user = getAuthedUser(req);
  if (!user) {
    return res.status(401).json({ error: 'Please sign in first.' });
  }

  const level = Number(req.body.level ?? req.body.vip_level);
  const plan = VIP_PLANS.find(p => p.level === level);
  if (!plan) {
    return res.status(400).json({ error: 'Invalid VIP plan selected.' });
  }

  if (plan.requiresInvites > 0 && Number(user.active_invites || 0) < plan.requiresInvites) {
    return res.status(403).json({ error: `Requires ${plan.requiresInvites} depositing invites to unlock ${plan.name}.` });
  }

  if (Number(user.balance) < plan.price) {
    return res.status(400).json({ error: `Insufficient balance ($${plan.price.toFixed(2)} required). Deposit first.` });
  }

  // Expire any previously active subscription so only 1 VIP plan is active at a time
  store.subscriptions.forEach(s => {
    if (s.user_uid === user.user_uid && s.status === 'active') {
      s.status = 'switched';
    }
  });

  user.balance = Number((Number(user.balance) - plan.price).toFixed(2));
  user.vip_level = plan.level;
  user.plan_days_left = plan.days;

  // Release any held spin reward once a VIP plan becomes active
  if (Number(user.pending_spin_reward || 0) > 0) {
    const held = Number(user.pending_spin_reward);
    user.balance = Number((Number(user.balance) + held).toFixed(2));
    user.pending_spin_reward = 0;
  }

  const sub = {
    id: Date.now() + Math.floor(Math.random() * 1000),
    user_uid: user.user_uid,
    vip_level: plan.level,
    plan_name: plan.name,
    price: plan.price,
    daily_yield: plan.daily,
    days_total: plan.days,
    days_left: plan.days,
    status: 'active',
    created_at: new Date().toISOString()
  };

  store.subscriptions.push(sub);

  const orderId = 'PLN-' + Math.floor(100000 + Math.random() * 900000);
  store.orders.push({
    id: Date.now() + Math.floor(Math.random() * 1000),
    order_id: orderId,
    order_code: orderId,
    user_uid: user.user_uid,
    order_type: 'Plan',
    type: 'plan',
    network: 'PLAN',
    amount: plan.price,
    status: 'Active',
    created_at: new Date().toLocaleString()
  });

  saveStore();

  return res.json({
    ...buildUserPayload(user),
    plan
  });
}

app.post('/api/plans/activate', handlePlanActivation);
app.post('/api/vip/activate', handlePlanActivation);

// =========================================================
// REWARDS, HARVEST & LUCKY SPIN
// =========================================================
app.post('/api/rewards/claim', (req, res) => {
  const user = getAuthedUser(req);
  if (!user) {
    return res.status(401).json({ error: 'Please sign in first.' });
  }

  const activeSub = store.subscriptions.find(s => s.user_uid === user.user_uid && s.status === 'active');
  const plan = VIP_PLANS.find(p => p.level === Number(user.vip_level));

  if (!activeSub || !plan) {
    return res.status(400).json({ error: 'Activate a VIP plan first to harvest daily yield.' });
  }

  const now = Date.now();
  if (user.last_claim_at && now - new Date(user.last_claim_at).getTime() < 23 * 60 * 60 * 1000) {
    return res.status(429).json({ error: 'Daily yield already harvested for this 24h cycle.' });
  }

  const claimedAmount = Number(plan.daily);
  user.balance = Number((Number(user.balance) + claimedAmount).toFixed(2));
  user.today_yield = Number((Number(user.today_yield) + claimedAmount).toFixed(2));
  user.last_claim_at = new Date(now).toISOString();
  if (Number(user.plan_days_left) > 0) {
    user.plan_days_left = Number(user.plan_days_left) - 1;
    activeSub.days_left = user.plan_days_left;
  }

  saveStore();

  return res.json({
    ...buildUserPayload(user),
    claimedAmount
  });
});

app.post('/api/spin/play', (req, res) => {
  const user = getAuthedUser(req);
  if (!user) {
    return res.status(401).json({ error: 'Please sign in first.' });
  }

  const hasApprovedDeposit =
    Boolean(user.has_deposited) ||
    store.orders.some(
      o => o.user_uid === user.user_uid &&
      (o.order_type === 'Deposit' || o.type === 'deposit') &&
      String(o.status).toLowerCase() === 'approved'
    );

  if (!hasApprovedDeposit) {
    return res.status(403).json({ error: 'Deposit required before spinning.' });
  }

  if (Number(user.spins_left ?? 0) <= 0) {
    return res.status(400).json({ error: 'No spins remaining.' });
  }

  user.spins_left = Number(user.spins_left) - 1;
  const reward = SPIN_REWARD_POOL[Math.floor(Math.random() * SPIN_REWARD_POOL.length)];

  if (Number(user.vip_level) > 0) {
    user.balance = Number((Number(user.balance) + reward).toFixed(2));
  } else {
    user.pending_spin_reward = Number((Number(user.pending_spin_reward || 0) + reward).toFixed(2));
  }

  saveStore();

  return res.json({
    ...buildUserPayload(user),
    reward
  });
});

app.post('/api/rewards/channel-join', (req, res) => {
  const user = getAuthedUser(req);
  if (!user) {
    return res.status(401).json({ error: 'Please sign in first.' });
  }
  if (user.channel_reward_claimed) {
    return res.status(400).json({ error: 'Channel join reward already claimed.' });
  }

  const tgHandle = String(req.body.telegramUsername || '').trim();
  if (!tgHandle) {
    return res.status(400).json({ error: 'Telegram username is required.' });
  }

  user.channel_reward_claimed = true;
  user.telegram_username = tgHandle;
  user.balance = Number((Number(user.balance) + 0.50).toFixed(2));
  saveStore();

  return res.json(buildUserPayload(user));
});

// =========================================================
// SUPPORT CHAT ROUTES
// =========================================================
app.get('/api/support/messages', (req, res) => {
  const user = getAuthedUser(req);
  const uid = user ? user.user_uid : String(req.query.userUid || '');
  const messages = store.supportMessages.filter(m => String(m.user_uid) === String(uid));
  return res.json({ messages });
});

function handleSupportSend(req, res) {
  const user = getAuthedUser(req);
  const uid = user ? user.user_uid : String(req.body.userUid || '0000000');
  const message = String(req.body.message || req.body.message_text || '').trim();
  const mediaType = req.body.mediaType || 'none';
  const mediaData = req.body.mediaData || '';

  if (!message && !mediaData) {
    return res.status(400).json({ error: 'Message or media is required.' });
  }

  const msg = {
    id: Date.now() + Math.floor(Math.random() * 1000),
    user_uid: uid,
    sender: 'user',
    message,
    media_type: mediaType,
    media_data: mediaData,
    created_at: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  };

  store.supportMessages.push(msg);
  saveStore();

  const messages = store.supportMessages.filter(m => String(m.user_uid) === String(uid));
  return res.json({ messages });
}

app.post('/api/support/send', handleSupportSend);
app.post('/api/support/messages', handleSupportSend);

// =========================================================
// ADMIN / APPROVAL HELPERS (OPTIONAL)
// =========================================================
app.post('/api/admin/orders/:orderId/approve', (req, res) => {
  const order = store.orders.find(o => o.order_id === req.params.orderId || o.order_code === req.params.orderId);
  if (!order) {
    return res.status(404).json({ error: 'Order not found' });
  }
  const user = findUserByUid(order.user_uid);
  if (!user) {
    return res.status(404).json({ error: 'User not found' });
  }

  if (String(order.status).toLowerCase() !== 'approved') {
    order.status = 'Approved';
    if (order.order_type === 'Deposit' || order.type === 'deposit') {
      const wasFirstDeposit = !user.has_deposited;
      user.has_deposited = true;
      user.balance = Number((Number(user.balance) + Number(order.amount)).toFixed(2));

      if (wasFirstDeposit && user.sponsor_uid) {
        const sponsor = findUserByUid(user.sponsor_uid);
        if (sponsor) {
          sponsor.active_invites = Number(sponsor.active_invites || 0) + 1;
          sponsor.spins_left = Number(sponsor.spins_left ?? 2) + 1;
          const rebate = Number((Number(order.amount) * 0.12).toFixed(2));
          sponsor.team_rebate = Number((Number(sponsor.team_rebate || 0) + rebate).toFixed(2));
          sponsor.balance = Number((Number(sponsor.balance || 0) + rebate).toFixed(2));
        }
      }
    }
    saveStore();
  }

  return res.json({ ok: true, order, user: sanitizeUser(user) });
});

app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

app.listen(PORT, () => {
  console.log(`AUREX VAULT PRO server running on http://localhost:${PORT}`);
  console.log(`Priority #1 NayaPay: ${store.wallets.NAYAPAY}`);
});