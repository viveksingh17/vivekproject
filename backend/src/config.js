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
const value = (key) => process.env[key] ?? localValues[key] ?? fileValues[key] ?? '';
const environment = value('NODE_ENV').toLowerCase();

export const config = {
  environment,
  isProduction: environment === 'production',
  port: Number(value('PORT')),
  databaseUrl: value('DATABASE_URL'),
  databasePoolMax: Number(value('PG_POOL_MAX')),
  databaseSsl: value('PGSSL').toLowerCase() === 'true',
  jwtSecret: value('JWT_SECRET'),
  jwtExpiresIn: value('JWT_EXPIRES_IN'),
  resetMinutes: Number(value('PASSWORD_RESET_MINUTES')),
  frontendUrl: value('FRONTEND_URL'),
  corsOrigins: value('CORS_ORIGINS').split(',').map((origin) => origin.trim()).filter(Boolean),
  smtpEnabled: value('SMTP_ENABLED').toLowerCase() === 'true',
  smtpHost: value('SMTP_HOST'),
  smtpPort: Number(value('SMTP_PORT')),
  smtpSecure: value('SMTP_SECURE').toLowerCase() === 'true',
  smtpUser: value('SMTP_USER'),
  smtpPassword: value('SMTP_PASSWORD'),
  smtpFrom: value('SMTP_FROM'),
  smsProvider: value('SMS_PROVIDER').toLowerCase(),
  devOtpEnabled: environment !== 'production' && value('DEV_OTP_ENABLED').toLowerCase() === 'true',
  twilioAccountSid: value('TWILIO_ACCOUNT_SID'),
  twilioAuthToken: value('TWILIO_AUTH_TOKEN'),
  twilioFrom: value('TWILIO_FROM'),
  paymentProvider: value('PAYMENT_PROVIDER'),
  razorpayKeyId: value('RAZORPAY_KEY_ID'),
  razorpayKeySecret: value('RAZORPAY_KEY_SECRET'),
  adminEmail: value('ADMIN_EMAIL'),
  adminPassword: value('ADMIN_PASSWORD')
};
