import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import express from 'express';
import cors from 'cors';
import bcrypt from 'bcryptjs';
import Razorpay from 'razorpay';
import { config } from './config.js';
import { emailEnabled, sendPasswordResetEmail } from './email.js';
import { logAudit, pool, ensureDatabaseInitialized } from './db.js';
import { createToken, requireAuth, requireAdmin } from './auth.js';
import { normalizeIndianPhone, validateFullName } from './phone.js';
import { sendOtpSms } from './sms.js';

const app = express();
app.use(cors({
  origin(origin, callback) {
    if (!origin || config.corsOrigins.includes(origin)) return callback(null, true);
    return callback(new Error('Origin is not allowed by CORS.'));
  },
  methods: ['GET', 'POST', 'PATCH', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization'],
  optionsSuccessStatus: 204
}));
app.use(express.json());
app.use(async (_req, res, next) => {
  try {
    await ensureDatabaseInitialized();
    next();
  } catch (error) {
    console.error('[db] Initialization failed:', error.message);
    res.status(503).json({ message: 'Database is temporarily unavailable.' });
  }
});
app.use((req, res, next) => {
  const startedAt = Date.now();
  res.on('finish', () => console.log(`[http] ${req.method} ${req.originalUrl} ${res.statusCode} ${Date.now() - startedAt}ms`));
  next();
});

const publicUser = ({ id, email, full_name, phone, phone_verified, city, state, role, created_at }) => ({ id, email, fullName: full_name, phone, phoneVerified: phone_verified, city, state, role, createdAt: created_at });

const healthHandler = async (_req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({ status: 'ok', service: 'shivdhaam-api', database: 'ok' });
  } catch {
    res.status(503).json({ status: 'degraded', service: 'shivdhaam-api', database: 'unavailable' });
  }
};

app.get(['/api/health', '/health'], healthHandler);

function optionalAuth(req) {
  const token = req.headers.authorization?.replace(/^Bearer\s+/i, '');
  if (!token) return null;
  try {
    return jwt.verify(token, config.jwtSecret);
  } catch {
    return null;
  }
}

function createDonationVerificationToken({ phone, fullName }) {
  return jwt.sign({ phone, fullName, purpose: 'donation' }, config.jwtSecret, { expiresIn: '5m', jwtid: crypto.randomUUID() });
}

function verifyDonationVerificationToken(token) {
  const payload = jwt.verify(token, config.jwtSecret);
  if (payload.purpose !== 'donation' || !payload.phone || !payload.fullName) throw new Error('Invalid verification token.');
  return payload;
}

function hashOtp(phone, otp) {
  return crypto.createHmac('sha256', config.jwtSecret).update(`${phone}:${otp}`).digest('hex');
}

app.post('/api/guest-donations/send-otp', async (req, res) => {
  const fullName = validateFullName(req.body.fullName);
  const phone = normalizeIndianPhone(req.body.phone);
  if (!fullName) return res.status(400).json({ message: 'A valid full name is required.' });
  if (!phone) return res.status(400).json({ message: 'Enter a valid Indian phone number.' });

  try {
    const recent = await pool.query("SELECT COUNT(*)::int AS count FROM phone_otps WHERE phone = $1 AND created_at > NOW() - INTERVAL '10 minutes'", [phone]);
    if (recent.rows[0].count >= 3) return res.status(429).json({ message: 'Too many OTP requests. Try again later.' });

    const otp = String(crypto.randomInt(100000, 1000000));
    const auth = optionalAuth(req);
    const inserted = await pool.query(
      'INSERT INTO phone_otps (user_id, full_name, phone, otp_hash, expires_at, request_ip) VALUES ($1,$2,$3,$4,NOW() + INTERVAL \'5 minutes\',$5) RETURNING id',
      [auth?.sub || null, fullName, phone, hashOtp(phone, otp), req.ip || null]
    );
    try {
      await sendOtpSms({ phone, otp });
    } catch (error) {
      await pool.query('DELETE FROM phone_otps WHERE id = $1', [inserted.rows[0].id]);
      console.error('[sms] OTP delivery failed:', error.message);
      return res.status(503).json({ message: 'Unable to send OTP right now. Please try again later.' });
    }
    void logAudit({ req, userId: auth?.sub || null, event: 'phone_otp.requested', metadata: { phoneSuffix: phone.slice(-4) } });
    res.json({ message: 'OTP sent to your phone.', ...(config.devOtpEnabled ? { developmentOtp: otp } : {}) });
  } catch (error) {
    console.error('[sms] OTP request failed:', error.message);
    res.status(500).json({ message: 'Unable to request OTP.' });
  }
});

app.post('/api/guest-donations/verify-otp', async (req, res) => {
  const fullName = validateFullName(req.body.fullName);
  const phone = normalizeIndianPhone(req.body.phone);
  const otp = typeof req.body.otp === 'string' ? req.body.otp.trim() : '';
  if (!fullName) return res.status(400).json({ message: 'A valid full name is required.' });
  if (!phone) return res.status(400).json({ message: 'Enter a valid Indian phone number.' });
  if (!/^\d{6}$/.test(otp)) return res.status(400).json({ message: 'OTP must be 6 digits.' });

  try {
    const otpResult = await pool.query(
      `UPDATE phone_otps SET attempts = attempts + 1
       WHERE id = (SELECT id FROM phone_otps WHERE phone = $1 AND verified_at IS NULL AND expires_at > NOW() AND attempts < 5 ORDER BY created_at DESC LIMIT 1)
       AND attempts < 5
       RETURNING *`,
      [phone]
    );
    if (!otpResult.rowCount) return res.status(400).json({ message: 'OTP is invalid, expired, or has too many attempts.' });
    const record = otpResult.rows[0];
    if (record.otp_hash !== hashOtp(phone, otp)) {
      void logAudit({ req, userId: record.user_id, event: 'phone_otp.verification_failed', status: 'failed', metadata: { phoneSuffix: phone.slice(-4) } });
      return res.status(400).json({ message: 'Invalid OTP.' });
    }
    await pool.query('UPDATE phone_otps SET verified_at = NOW() WHERE id = $1', [record.id]);
    const auth = optionalAuth(req);
    if (auth?.sub) await pool.query('UPDATE users SET phone = $1, phone_verified = TRUE, phone_verified_at = NOW() WHERE id = $2', [phone, auth.sub]);
    const verificationToken = createDonationVerificationToken({ phone, fullName });
    void logAudit({ req, userId: auth?.sub || record.user_id, event: 'phone_otp.verified', metadata: { phoneSuffix: phone.slice(-4) } });
    res.json({ verified: true, verificationToken, message: 'Phone verified successfully.' });
  } catch (error) {
    console.error('[sms] OTP verification failed:', error.message);
    res.status(500).json({ message: 'Unable to verify OTP.' });
  }
});

app.post('/api/auth/register', async (req, res) => {
  try {
    const { email, password, fullName, phone = '', city = '', state = '' } = req.body;
    if (!email || !password || !fullName) return res.status(400).json({ message: 'Name, email and password are required.' });
    if (password.length < 8) return res.status(400).json({ message: 'Password must be at least 8 characters.' });
    const normalizedFullName = validateFullName(fullName);
    const normalizedPhone = phone ? normalizeIndianPhone(phone) : '';
    if (!normalizedFullName) return res.status(400).json({ message: 'A valid full name is required.' });
    if (phone && !normalizedPhone) return res.status(400).json({ message: 'Enter a valid Indian phone number.' });
    const normalizedEmail = email.trim().toLowerCase();
    const hash = await bcrypt.hash(password, 12);
    const result = await pool.query(
      'INSERT INTO users (email, password_hash, full_name, phone, city, state) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *',
      [normalizedEmail, hash, normalizedFullName, normalizedPhone, city, state]
    );
    const user = publicUser(result.rows[0]);
    void logAudit({ req, userId: user.id, event: 'user.registered', metadata: { email: user.email } });
    res.status(201).json({ user, token: createToken(user) });
  } catch (error) {
    void logAudit({ req, event: 'user.registered', status: 'failed', metadata: { email: req.body.email?.trim().toLowerCase(), reason: error.code || 'unknown' } });
    if (error.code === '23505') return res.status(409).json({ message: 'An account with this email already exists.' });
    res.status(500).json({ message: 'Unable to create your account.' });
  }
});

app.post('/api/auth/login', async (req, res) => {
  try {
    const { email, password } = req.body;
    const normalizedEmail = email?.trim().toLowerCase();
    const result = await pool.query('SELECT * FROM users WHERE email = $1', [normalizedEmail]);
    const user = result.rows[0];
    if (!user || !(await bcrypt.compare(password || '', user.password_hash))) {
      void logAudit({ req, event: 'user.login', status: 'failed', metadata: { email: normalizedEmail, reason: 'invalid_credentials' } });
      return res.status(401).json({ message: 'Invalid email or password.' });
    }
    const safeUser = publicUser(user);
    void logAudit({ req, userId: user.id, event: 'user.login', metadata: { email: user.email } });
    res.json({ user: safeUser, token: createToken(safeUser) });
  } catch (error) {
    void logAudit({ req, event: 'user.login', status: 'failed', metadata: { reason: error.code || 'server_error' } });
    res.status(500).json({ message: 'Unable to sign in.' });
  }
});

app.post('/api/auth/forgot-password', async (req, res) => {
  try {
    const result = await pool.query('SELECT id, email FROM users WHERE email = $1', [req.body.email?.trim().toLowerCase()]);
    if (!result.rowCount) return res.json({ message: 'If the account exists, a reset link has been prepared.' });
    if (config.isProduction && !emailEnabled) return res.json({ message: 'If the account exists, a reset link has been prepared.' });
    const rawToken = crypto.randomBytes(32).toString('hex');
    const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
    await pool.query('INSERT INTO password_resets (user_id, token_hash, expires_at) VALUES ($1,$2,NOW() + ($3 || \' minutes\')::interval)', [result.rows[0].id, tokenHash, config.resetMinutes]);
    await sendPasswordResetEmail({ recipient: result.rows[0].email, token: rawToken });
    void logAudit({ req, userId: result.rows[0].id, event: 'password_reset.requested', metadata: { email: result.rows[0].email, emailSent: emailEnabled } });
    res.json({ message: 'If the account exists, a password reset link has been sent.', ...(!config.isProduction && !emailEnabled ? { resetToken: rawToken } : {}) });
  } catch (error) {
    void logAudit({ req, event: 'password_reset.requested', status: 'failed', metadata: { reason: error.code || 'email_failed' } });
    console.error('Password reset email failed:', error);
    res.status(500).json({ message: 'Unable to send the password reset email.' });
  }
});

app.post('/api/auth/reset-password', async (req, res) => {
  const { token, password } = req.body;
  if (!token || !password || password.length < 8) return res.status(400).json({ message: 'A valid token and 8-character password are required.' });
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  const reset = await pool.query('SELECT * FROM password_resets WHERE token_hash = $1 AND used_at IS NULL AND expires_at > NOW() ORDER BY id DESC LIMIT 1', [tokenHash]);
  if (!reset.rowCount) {
    void logAudit({ req, event: 'password_reset.completed', status: 'failed', metadata: { reason: 'invalid_or_expired_token' } });
    return res.status(400).json({ message: 'This reset link is invalid or expired.' });
  }
  await pool.query('UPDATE users SET password_hash = $1 WHERE id = $2', [await bcrypt.hash(password, 12), reset.rows[0].user_id]);
  await pool.query('UPDATE password_resets SET used_at = NOW() WHERE id = $1', [reset.rows[0].id]);
  void logAudit({ req, userId: reset.rows[0].user_id, event: 'password_reset.completed' });
  res.json({ message: 'Password updated. You can now sign in.' });
});

app.get('/api/auth/me', requireAuth, async (req, res) => {
  const result = await pool.query('SELECT * FROM users WHERE id = $1', [req.auth.sub]);
  if (!result.rowCount) return res.status(404).json({ message: 'User not found.' });
  res.json({ user: publicUser(result.rows[0]) });
});

app.patch('/api/auth/me', requireAuth, async (req, res) => {
  const fields = [
    ['fullName', 'full_name', 255],
    ['phone', 'phone', 40],
    ['city', 'city', 120],
    ['state', 'state', 120]
  ];
  const updates = [];
  const values = [];
  let phoneChanged = false;
  const currentUser = await pool.query('SELECT phone FROM users WHERE id = $1', [req.auth.sub]);
  if (!currentUser.rowCount) return res.status(404).json({ message: 'User not found.' });

  for (const [input, column, maxLength] of fields) {
    if (!Object.hasOwn(req.body, input)) continue;
    if (typeof req.body[input] !== 'string') return res.status(400).json({ message: `${input} must be a string.` });
    const value = req.body[input].trim();
    if (input === 'fullName' && !validateFullName(value)) return res.status(400).json({ message: 'A valid full name is required.' });
    if (input === 'phone') {
      const normalizedPhone = normalizeIndianPhone(value);
      if (!normalizedPhone) return res.status(400).json({ message: 'Enter a valid Indian phone number.' });
      phoneChanged = currentUser.rows[0].phone !== normalizedPhone;
      updates.push(`phone = $${values.length + 1}`);
      values.push(normalizedPhone);
      continue;
    }
    if (value.length > maxLength) return res.status(400).json({ message: `${input} is too long.` });
    updates.push(`${column} = $${values.length + 1}`);
    values.push(value);
  }

  if (!updates.length) return res.status(400).json({ message: 'Provide at least one profile field to update.' });
  if (phoneChanged) {
    updates.push('phone_verified = FALSE');
    updates.push('phone_verified_at = NULL');
  }
  values.push(req.auth.sub);
  const result = await pool.query(
    `UPDATE users SET ${updates.join(', ')} WHERE id = $${values.length} RETURNING *`,
    values
  );
  if (!result.rowCount) return res.status(404).json({ message: 'User not found.' });

  const user = publicUser(result.rows[0]);
  void logAudit({ req, userId: user.id, event: 'user.profile_updated', metadata: { fields: updates.map((field) => field.split(' ')[0]) } });
  res.json({ user });
});

app.get('/api/admin/users', requireAuth, requireAdmin, async (req, res) => {
  const result = await pool.query('SELECT * FROM users ORDER BY created_at DESC');
  void logAudit({ req, userId: req.auth.sub, event: 'admin.users_viewed', metadata: { count: result.rowCount } });
  res.json({ users: result.rows.map(publicUser) });
});

app.post('/api/payments/order', requireAuth, async (req, res) => {
  const amount = Number(req.body.amount);
  if (!Number.isInteger(amount) || amount < 500) return res.status(400).json({ message: 'Minimum donation is ₹500.' });
  const donor = await pool.query('SELECT phone_verified FROM users WHERE id = $1', [req.auth.sub]);
  if (!donor.rowCount) return res.status(404).json({ message: 'User not found.' });
  if (!donor.rows[0].phone_verified) return res.status(403).json({ message: 'Phone verification is required before donating.' });
  if (config.paymentProvider === 'razorpay' && config.razorpayKeyId && config.razorpayKeySecret) {
    const razorpay = new Razorpay({ key_id: config.razorpayKeyId, key_secret: config.razorpayKeySecret });
    const order = await razorpay.orders.create({ amount: amount * 100, currency: 'INR', receipt: `seva_${Date.now()}` });
    const payment = await pool.query(
      'INSERT INTO payments (user_id, amount_paise, currency, provider, provider_order_id) VALUES ($1,$2,$3,$4,$5) RETURNING *',
      [req.auth.sub, order.amount, order.currency, 'razorpay', order.id]
    );
    void logAudit({ req, userId: req.auth.sub, event: 'payment.order_created', metadata: { paymentId: payment.rows[0].id, provider: 'razorpay', amountPaise: order.amount } });
    return res.json({ provider: 'razorpay', keyId: config.razorpayKeyId, order, payment: payment.rows[0] });
  }
  const order = { id: `demo_mock_${Date.now()}`, amount: amount * 100, currency: 'INR' };
  const payment = await pool.query(
    'INSERT INTO payments (user_id, amount_paise, currency, provider, provider_order_id) VALUES ($1,$2,$3,$4,$5) RETURNING *',
    [req.auth.sub, order.amount, order.currency, 'mock', order.id]
  );
  void logAudit({ req, userId: req.auth.sub, event: 'payment.order_created', metadata: { paymentId: payment.rows[0].id, provider: 'mock', amountPaise: order.amount } });
  res.json({ provider: 'mock', demo: true, order, payment: payment.rows[0], message: 'Demo payment only. No real donation was collected.' });
});

app.post('/api/payments/guest-order', async (req, res) => {
  const fullName = validateFullName(req.body.fullName);
  const phone = normalizeIndianPhone(req.body.phone);
  const amount = Number(req.body.amount);
  if (!fullName) return res.status(400).json({ message: 'A valid full name is required.' });
  if (!phone) return res.status(400).json({ message: 'Enter a valid Indian phone number.' });
  if (!Number.isInteger(amount) || amount < 500) return res.status(400).json({ message: 'Minimum donation is ₹500.' });

  let verification;
  try {
    verification = verifyDonationVerificationToken(req.body.verificationToken);
  } catch {
    return res.status(401).json({ message: 'Invalid or expired phone verification token.' });
  }
  if (verification.phone !== phone || verification.fullName !== fullName) return res.status(401).json({ message: 'Verification details do not match.' });
  if (config.paymentProvider !== 'razorpay' || !config.razorpayKeyId || !config.razorpayKeySecret) {
    return res.status(503).json({ message: 'Razorpay is not configured.' });
  }

  try {
    const razorpay = new Razorpay({ key_id: config.razorpayKeyId, key_secret: config.razorpayKeySecret });
    const order = await razorpay.orders.create({ amount: amount * 100, currency: 'INR', receipt: `guest_${Date.now()}` });
    const payment = await pool.query(
      `INSERT INTO payments (user_id, amount_paise, currency, provider, provider_order_id, guest_full_name, guest_phone, verification_id)
       VALUES (NULL,$1,$2,$3,$4,$5,$6,$7) RETURNING id, status`,
      [order.amount, order.currency, 'razorpay', order.id, fullName, phone, verification.jti || null]
    );
    void logAudit({ req, event: 'guest_payment.order_created', metadata: { paymentId: payment.rows[0].id, amountPaise: order.amount, phoneSuffix: phone.slice(-4) } });
    res.json({ provider: 'razorpay', keyId: config.razorpayKeyId, order, payment: payment.rows[0] });
  } catch (error) {
    console.error('[payment] Guest Razorpay order failed:', error.code || error.message);
    void logAudit({ req, event: 'guest_payment.order_failed', status: 'failed', metadata: { reason: error.code || 'provider_error', phoneSuffix: phone.slice(-4) } });
    res.status(502).json({ message: 'Unable to create payment order.' });
  }
});

app.get('/api/payments', requireAuth, async (req, res) => {
  const result = await pool.query(
    'SELECT id, amount_paise, currency, provider, provider_order_id, provider_payment_id, status, created_at, updated_at FROM payments WHERE user_id = $1 ORDER BY created_at DESC',
    [req.auth.sub]
  );
  void logAudit({ req, userId: req.auth.sub, event: 'payment.history_viewed', metadata: { count: result.rowCount } });
  res.json({ payments: result.rows });
});

app.post('/api/payments/guest-verify', async (req, res) => {
  const { orderId, paymentId, signature } = req.body;
  const fullName = validateFullName(req.body.fullName);
  const phone = normalizeIndianPhone(req.body.phone);
  if (!orderId || !paymentId || !signature || !fullName || !phone) return res.status(400).json({ message: 'Payment and verification details are required.' });

  let verification;
  try {
    verification = verifyDonationVerificationToken(req.body.verificationToken);
  } catch {
    return res.status(401).json({ message: 'Invalid or expired phone verification token.' });
  }
  if (verification.phone !== phone || verification.fullName !== fullName) return res.status(401).json({ message: 'Verification details do not match.' });

  const payment = await pool.query(
    'SELECT id, status, guest_phone, guest_full_name, verification_id FROM payments WHERE provider_order_id = $1 AND provider = $2 LIMIT 1',
    [orderId, 'razorpay']
  );
  if (!payment.rowCount) return res.status(404).json({ message: 'Payment order not found.' });
  if (payment.rows[0].status === 'paid') return res.status(409).json({ message: 'Payment has already been verified.' });
  if (payment.rows[0].status !== 'created') return res.status(400).json({ message: 'Payment cannot be verified.' });
  if (payment.rows[0].guest_phone !== phone || payment.rows[0].guest_full_name !== fullName) return res.status(401).json({ message: 'Payment details do not match.' });

  const expectedSignature = crypto.createHmac('sha256', config.razorpayKeySecret).update(`${orderId}|${paymentId}`).digest('hex');
  const receivedSignature = Buffer.from(signature);
  const validSignature = receivedSignature.length === expectedSignature.length && crypto.timingSafeEqual(Buffer.from(expectedSignature), receivedSignature);
  if (config.paymentProvider !== 'razorpay' || !validSignature) {
    void logAudit({ req, event: 'guest_payment.verification_failed', status: 'failed', metadata: { paymentId: payment.rows[0].id, reason: 'invalid_signature', phoneSuffix: phone.slice(-4) } });
    return res.status(400).json({ message: 'Invalid Razorpay signature.' });
  }

  const updated = await pool.query(
    `UPDATE payments SET provider_payment_id = $1, status = 'paid', updated_at = NOW()
     WHERE id = $2 AND status = 'created' RETURNING id, status`,
    [paymentId, payment.rows[0].id]
  );
  if (!updated.rowCount) return res.status(409).json({ message: 'Payment has already been verified.' });
  void logAudit({ req, event: 'guest_payment.completed', metadata: { paymentId: updated.rows[0].id, phoneSuffix: phone.slice(-4) } });
  res.json({ payment: updated.rows[0], message: 'Payment verified successfully.' });
});

app.get('/api/admin/payments', requireAuth, requireAdmin, async (_req, res) => {
  const result = await pool.query(
    `SELECT payments.id, payments.amount_paise, payments.currency, payments.provider,
            payments.provider_order_id, payments.provider_payment_id, payments.status,
            payments.created_at, payments.updated_at, users.id AS user_id,
            users.email, users.full_name
     FROM payments
     JOIN users ON users.id = payments.user_id
     ORDER BY payments.created_at DESC`
  );
  void logAudit({ req: _req, userId: _req.auth.sub, event: 'admin.payments_viewed', metadata: { count: result.rowCount } });
  res.json({ payments: result.rows });
});

app.get('/api/admin/audit-logs', requireAuth, requireAdmin, async (req, res) => {
  const limit = Math.min(Math.max(Number(req.query.limit) || 100, 1), 500);
  const result = await pool.query(
    `SELECT audit_logs.id, audit_logs.user_id, audit_logs.event, audit_logs.status,
            audit_logs.ip_address, audit_logs.user_agent, audit_logs.metadata,
            audit_logs.created_at, users.email, users.full_name
     FROM audit_logs
     LEFT JOIN users ON users.id = audit_logs.user_id
     ORDER BY audit_logs.created_at DESC
     LIMIT $1`,
    [limit]
  );
  void logAudit({ req, userId: req.auth.sub, event: 'admin.audit_logs_viewed', metadata: { count: result.rowCount } });
  res.json({ logs: result.rows });
});

app.post('/api/payments/verify', requireAuth, async (req, res) => {
  const { orderId, paymentId, signature } = req.body;
  if (!orderId || !paymentId || !signature) return res.status(400).json({ message: 'Payment verification details are required.' });

  const payment = await pool.query(
    'SELECT id FROM payments WHERE user_id = $1 AND provider_order_id = $2 AND status = $3 LIMIT 1',
    [req.auth.sub, orderId, 'created']
  );
  if (!payment.rowCount) return res.status(404).json({ message: 'Payment order not found.' });

  const expectedSignature = crypto.createHmac('sha256', config.razorpayKeySecret).update(`${orderId}|${paymentId}`).digest('hex');
  const receivedSignature = Buffer.from(signature);
  const validSignature = receivedSignature.length === expectedSignature.length &&
    crypto.timingSafeEqual(Buffer.from(expectedSignature), receivedSignature);
  if (config.paymentProvider !== 'razorpay' || !validSignature) {
    return res.status(400).json({ message: 'Payment verification failed.' });
  }

  const updated = await pool.query(
    'UPDATE payments SET provider_payment_id = $1, status = $2, updated_at = NOW() WHERE id = $3 RETURNING *',
    [paymentId, 'paid', payment.rows[0].id]
  );
  void logAudit({ req, userId: req.auth.sub, event: 'payment.completed', metadata: { paymentId: updated.rows[0].id, providerPaymentId: paymentId } });
  res.json({ payment: updated.rows[0] });
});

export default app;

if (process.argv[1] && new URL(import.meta.url).pathname === process.argv[1]) {
  ensureDatabaseInitialized().then(() => app.listen(config.port, () => console.log(`Shiv Dhaam API listening on ${config.port}`))).catch((error) => {
    console.error('Database initialization failed. Check that PostgreSQL is running and DATABASE_URL points to an existing database.');
    console.error(error);
    process.exit(1);
  });
}

process.on('unhandledRejection', (error) => console.error('[process] Unhandled promise rejection:', error));
process.on('uncaughtException', (error) => console.error('[process] Uncaught exception:', error));
