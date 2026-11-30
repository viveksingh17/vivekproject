# Vercel deployment

This repository deploys as two Vercel projects. No secret values belong in GitHub.

## 1. Backend project

Create a Vercel project linked to `master` with **Root Directory** set to `backend`.
Use the default **Other** framework. The native Express function entry point is `backend/api/index.js`; Vercel will expose the API under `/api/*`.

Set these production environment variables in Vercel:

```text
NODE_ENV=production
DATABASE_URL=<Neon pooled connection string>
PG_POOL_MAX=5
JWT_SECRET=<long random secret>
JWT_EXPIRES_IN=7d
PASSWORD_RESET_MINUTES=30
FRONTEND_URL=https://shivdhaam-frontend.vercel.app
CORS_ORIGINS=https://shivdhaam-frontend.vercel.app
SMTP_ENABLED=true
SMTP_HOST=<SMTP host>
SMTP_PORT=587
SMTP_SECURE=false
SMTP_USER=<SMTP username>
SMTP_PASSWORD=<SMTP password or app password>
SMTP_FROM=<verified sender address>
SMS_PROVIDER=twilio
TWILIO_ACCOUNT_SID=<Twilio account SID>
TWILIO_AUTH_TOKEN=<Twilio auth token>
TWILIO_FROM=<Twilio sender number>
PAYMENT_PROVIDER=razorpay
RAZORPAY_KEY_ID=<Razorpay key ID>
RAZORPAY_KEY_SECRET=<Razorpay key secret>
ADMIN_EMAIL=<admin email>
ADMIN_PASSWORD=<strong one-time admin password>
```

`DEV_OTP_ENABLED` is intentionally ignored in production. Do not set it for the production project. `PAYMENT_PROVIDER=mock` is for local/demo use only; mock orders are labeled as demo payments and are never accepted by the real payment-verification endpoints.

The health endpoint is:

```text
https://vivekproject-kohl.vercel.app/api/health
```

## 2. Database initialization and migrations

Neon should use its pooled `DATABASE_URL` (the connection string generally includes `sslmode=require`). From the repository:

```bash
cd backend
cp .env.example .env
# Set DATABASE_URL and the other local values in backend/.env
npm ci
npm run db:init
```

Database initialization is idempotent. It uses `CREATE TABLE IF NOT EXISTS`, additive `ALTER TABLE` statements, and a PostgreSQL advisory lock so concurrent Vercel cold starts do not run the schema setup simultaneously. Vercel also lazily initializes the schema on the first API request and caches the initialization promise within a warm function instance.

For future schema changes, add an explicit versioned migration before deploying. Run it once against Neon using the same `DATABASE_URL`; do not rely on a long-running migration process inside a request.

## 3. Frontend project

Create a second Vercel project linked to `master` with **Root Directory** set to `frontend`.

Use:

```text
Framework preset: Vite
Build command: npm run build
Output directory: dist
Install command: npm ci
VITE_API_URL=https://vivekproject-kohl.vercel.app/api
```

`frontend/vercel.json` provides the SPA fallback so direct navigation and browser refreshes resolve to `index.html`.

## 4. Domains and deployment order

1. Deploy the backend project and attach `shivdhaam-api.stackdecoded.in`.
2. Verify `/api/health` returns HTTP 200 and `database: "ok"`.
3. Deploy the frontend project with `VITE_API_URL` set to the backend URL.
4. Attach `shivdhaam.stackdecoded.in`.
5. Verify registration, login, password reset email delivery, OTP delivery, Razorpay test/live mode as appropriate, CORS, and a browser refresh on a deep URL.

The backend's local development path remains `npm run dev` from `backend/`, and the frontend remains `npm run dev` from `frontend/`. Use the `.env.example` files as templates and keep the actual `.env` files untracked.
