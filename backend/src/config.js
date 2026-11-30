import fs from 'node:fs';
import path from 'node:path';

function loadProperties(filePath) {
  const values = {};
  if (!fs.existsSync(filePath)) return values;
  for (const rawLine of fs.readFileSync(filePath, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const separator = line.indexOf('=');
    if (separator === -1) continue;
    values[line.slice(0, separator).trim()] = line.slice(separator + 1).trim();
  }
  return values;
}

const fileValues = loadProperties(path.join(process.cwd(), 'src/main/resources/application.properties'));
const localValues = loadProperties(path.join(process.cwd(), 'src/main/resources/application.properties.local'));
const value = (key, fallback = '') => process.env[key] ?? localValues[key] ?? fileValues[key] ?? fallback;

export const config = {
  port: Number(value('PORT', '4000')),
  databaseUrl: value('DATABASE_URL'),
  jwtSecret: value('JWT_SECRET', 'local-development-secret'),
  jwtExpiresIn: value('JWT_EXPIRES_IN', '7d'),
  resetMinutes: Number(value('PASSWORD_RESET_MINUTES', '30')),
  frontendUrl: value('FRONTEND_URL', 'http://localhost:5173'),
  smtpEnabled: value('SMTP_ENABLED', 'false').toLowerCase() === 'true',
  smtpHost: value('SMTP_HOST'),
  smtpPort: Number(value('SMTP_PORT', '587')),
  smtpSecure: value('SMTP_SECURE', 'false').toLowerCase() === 'true',
  smtpUser: value('SMTP_USER'),
  smtpPassword: value('SMTP_PASSWORD'),
  smtpFrom: value('SMTP_FROM', 'DevKripa <no-reply@devkripa.org>'),
  smsProvider: value('SMS_PROVIDER', 'none').toLowerCase(),
  devOtpEnabled: value('DEV_OTP_ENABLED', 'false').toLowerCase() === 'true',
  twilioAccountSid: value('TWILIO_ACCOUNT_SID'),
  twilioAuthToken: value('TWILIO_AUTH_TOKEN'),
  twilioFrom: value('TWILIO_FROM'),
  paymentProvider: value('PAYMENT_PROVIDER', 'mock'),
  razorpayKeyId: value('RAZORPAY_KEY_ID'),
  razorpayKeySecret: value('RAZORPAY_KEY_SECRET'),
  adminEmail: value('ADMIN_EMAIL', 'admin@devkripa.org'),
  adminPassword: value('ADMIN_PASSWORD', 'ChangeMe123!')
};
