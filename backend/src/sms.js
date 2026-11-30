import { config } from './config.js';

export async function sendOtpSms({ phone, otp }) {
  if (config.smsProvider === 'twilio') {
    const body = new URLSearchParams({
      To: phone,
      From: config.twilioFrom,
      Body: `Your DevKripa verification code is ${otp}. It expires in 5 minutes.`
    });
    const auth = Buffer.from(`${config.twilioAccountSid}:${config.twilioAuthToken}`).toString('base64');
    const response = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${config.twilioAccountSid}/Messages.json`, {
      method: 'POST',
      headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/x-www-form-urlencoded' },
      body
    });
    if (!response.ok) throw new Error(`SMS provider returned HTTP ${response.status}`);
    return;
  }

  if (config.devOtpEnabled) {
    console.log(`[sms] Development OTP generated for ${phone}`);
    return;
  }

  throw new Error('No SMS provider is configured. Set SMS_PROVIDER=twilio or enable DEV_OTP_ENABLED for local development.');
}
