# Shiv Dhaam Foundation

Separate frontend/backend starter for a donation and seva platform inspired by the public Shiv Dhaam website.

## Structure

- `frontend/` — React + Vite client
- `backend/` — Node.js + Express API with PostgreSQL, JWT auth, password reset, roles, and Razorpay boundary

## Local setup

1. Create PostgreSQL database `shivdhaam`.
2. Copy `backend/src/main/resources/application.properties.example` to `backend/src/main/resources/application.properties` and set the database and JWT values.
3. Run the backend with `npm install && npm run dev` from `backend/`.
4. Run the frontend with `npm install && npm run dev` from `frontend/`.

The payment adapter is intentionally provider-backed but safe to run without credentials: set `PAYMENT_PROVIDER=mock` for local development, or configure Razorpay keys in the properties file.

## Demo behavior

- Register/login with email and password.
- Use “Forgot password” to request a reset token. In local development the token is returned by the API response instead of being emailed.
- The seeded admin account is configured through `ADMIN_EMAIL` and `ADMIN_PASSWORD` on first startup.
- Admins can view all registered user profiles from the protected admin dashboard.
