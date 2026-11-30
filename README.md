# Shiv Dhaam Foundation

Separate frontend/backend starter for a donation and seva platform inspired by the public Shiv Dhaam website.

## Structure

- `frontend/` — React + Vite client
- `backend/` — Node.js + Express API with PostgreSQL, JWT auth, password reset, roles, and Razorpay boundary

## Local setup

1. Create PostgreSQL database `shivdhaam`.
2. Copy `backend/.env.example` to `backend/.env` and set the database and JWT values. The older `application.properties.example` format is still supported for local compatibility.
3. Run the backend with `npm install && npm run dev` from `backend/`.
4. Run the frontend with `npm install && npm run dev` from `frontend/`.

The payment adapter is intentionally provider-backed but safe to run without credentials: set `PAYMENT_PROVIDER=mock` for local development, or configure Razorpay keys in the environment. Mock orders are explicitly demo payments and cannot be verified as real donations.

See [DEPLOYMENT.md](DEPLOYMENT.md) for the two-project Vercel setup, Neon initialization, domains, and production environment variables.

## Demo behavior

- Register/login with email and password.
- Use “Forgot password” to request a reset token. In local development without SMTP the token is returned by the API response; production never returns reset tokens and requires SMTP delivery.
- The seeded admin account is configured through `ADMIN_EMAIL` and `ADMIN_PASSWORD` on first startup.
- Admins can view all registered user profiles from the protected admin dashboard.
