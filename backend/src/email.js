import { config } from './config.js';

let transporter = null;

if (config.smtpEnabled) {
  const { default: nodemailer } = await import('nodemailer');
  transporter = nodemailer.createTransport({
    host: config.smtpHost,
    port: config.smtpPort,
    secure: config.smtpSecure,
    auth: { user: config.smtpUser, pass: config.smtpPassword }
  });
  console.log(`[email] SMTP configured for ${config.smtpUser} via ${config.smtpHost}:${config.smtpPort}`);
  void transporter.verify()
    .then(() => console.log('[email] SMTP connection verified'))
    .catch((error) => console.error('[email] SMTP connection failed:', error.code || error.message));
}

export const emailEnabled = Boolean(transporter);

export async function sendPasswordResetEmail({ recipient, token }) {
  if (!transporter) return false;
  const resetUrl = `${config.frontendUrl.replace(/\/$/, '')}/?resetToken=${encodeURIComponent(token)}`;
  try {
    const result = await transporter.sendMail({
      from: config.smtpFrom,
      to: recipient,
      subject: 'Reset your DevKripa password',
      text: `Use this link to reset your DevKripa password: ${resetUrl}\n\nThis link expires in ${config.resetMinutes} minutes.`,
      html: `<p>Use the link below to reset your DevKripa password:</p><p><a href="${resetUrl}">Reset password</a></p><p>This link expires in ${config.resetMinutes} minutes.</p>`
    });
    console.log(`[email] Password reset sent to ${recipient}; messageId=${result.messageId}`);
  } catch (error) {
    console.error(`[email] Password reset failed for ${recipient}:`, error.code || error.message);
    throw error;
  }
  return true;
}
