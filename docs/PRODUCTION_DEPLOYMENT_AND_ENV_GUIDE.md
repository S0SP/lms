# UnboundYou LMS — Production Tech Stack, Environment Setup & Deployment Guide

> **Last Updated:** November 2026  
> **Target Stack:** Next.js 15 (App Router) · PostgreSQL (Neon Direct Connection / Portable) · Drizzle ORM · Auth.js v5 · Google Cloud Vertex AI (`gemini-3.6-flash`) · Provider-Agnostic S3

---

## 1. Complete Technology Stack

| Layer | Technology | Package / Details |
|---|---|---|
| **Frontend & SSR** | Next.js 15 (App Router) + React 19 + TypeScript 5.7 | `next`, `react`, `react-dom`, `typescript` |
| **Styling & UI** | Tailwind CSS v4 + shadcn / Base UI + Lucide Icons + Chart.js | `@tailwindcss/postcss`, `@base-ui/react`, `lucide-react`, `chart.js` |
| **Database & ORM** | PostgreSQL (`postgres.js`) + Drizzle ORM | `drizzle-orm`, `postgres`, `drizzle-kit` |
| **Authentication** | Auth.js v5 (JWT Strategy) + Argon2id | `next-auth`, `@node-rs/argon2` |
| **Validation** | Zod + validator + libphonenumber-js | `zod`, `validator`, `libphonenumber-js` |
| **AI Engine** | Google Cloud Vertex AI / Gemini (`gemini-3.6-flash`) | `google-auth-library` (Vertex ADC) + Gemini REST API |
| **Object Storage** | Provider-Agnostic S3 (`@aws-sdk/client-s3`) | Compatible with AWS S3, Cloudflare R2, MinIO, GCS S3-interop |
| **Video & Calendar** | Zoom Server-to-Server OAuth + Google Calendar API | `googleapis`, Zoom REST v2 & HMAC webhooks |
| **Payments** | Razorpay (Checkout + Webhooks) + Manual Bank/UPI | `POST /api/v1/payments/manual` for direct Bank/UPI/Cash |
| **Rate Limiting & Jobs** | Upstash Redis + Upstash QStash | `@upstash/ratelimit`, `@upstash/redis`, `@upstash/qstash` |
| **Realtime & Email** | Ably (with polling fallback) + Nodemailer SMTP | `ably`, `nodemailer` |
| **Testing** | Playwright + tsx service/schema suites | `@playwright/test`, `tsx` |

---

## 2. Database Setup: Neon PostgreSQL (Direct Connection String)

The database client in `src/lib/drizzle.ts` uses standard `postgres` (`postgres.js`) with `prepare: false` and zero Neon-proprietary HTTP/WebSocket drivers. This means you can switch to **Supabase**, **AWS RDS**, **Railway**, or **self-hosted Postgres** at any time simply by changing `DATABASE_URL`.

### Step-by-Step Neon Setup
1. Log in to [Neon Console](https://console.neon.tech) and create a project (select the region closest to your app server, e.g., `aws-ap-south-1` or `aws-us-east-1`).
2. Open **Dashboard → Connection Details**.
3. Copy the **Direct connection** string (ensure `?sslmode=require` is included):
   ```env
   DATABASE_URL="postgresql://<user>:<password>@ep-<endpoint>.<region>.aws.neon.tech/<database>?sslmode=require"
   ```
4. *(Future Migration to Supabase)*: Swap `DATABASE_URL` to Supabase's connection string (`postgresql://postgres.<ref>:<password>@aws-0-<region>.pooler.supabase.com:5432/postgres?sslmode=require`) and run `npm run audit:schema`. No code changes are required.

---

## 3. Provider-by-Provider `.env` Configuration

### A. Core App, Auth.js v5 & Token Encryption
Generate two **separate** 32-byte random secrets (`openssl rand -base64 32`):
```env
NODE_ENV=production
APP_URL="https://lms.yourdomain.com"
NEXTAUTH_URL="https://lms.yourdomain.com"
AUTH_SECRET="<random-32-byte-base64-secret-1>"
AUTH_TRUST_HOST=true
TOKEN_ENCRYPTION_KEY="<random-32-byte-base64-secret-2>"
ENABLE_DEMO_ACCOUNTS=false
```
> **Important:** Production startup fails fast if `AUTH_SECRET` is missing or left as a placeholder. Never set `ENABLE_DEMO_ACCOUNTS=true` in production.

### B. Google SSO (Login)
1. Open [Google Cloud Console](https://console.cloud.google.com) → **APIs & Services → Credentials**.
2. Create an **OAuth 2.0 Client ID** (Application type: **Web application**).
3. Add **Authorized redirect URI**: `https://lms.yourdomain.com/api/auth/callback/google`.
4. Set:
   ```env
   GOOGLE_CLIENT_ID="<your-client-id>.apps.googleusercontent.com"
   GOOGLE_CLIENT_SECRET="<your-client-secret>"
   ```

### C. Google Cloud Vertex AI / Gemini (`gemini-3.6-flash`)
All AI features (session summaries, quiz generation, AI notes, and monthly student progress reports) use Gemini (`gemini-3.6-flash` by default).

- **Option 1: Google Cloud Vertex AI (Recommended for Production)**
  1. Enable the **Vertex AI API** in your Google Cloud project.
  2. Create a Service Account with the **Vertex AI User** (`roles/aiplatform.user`) role.
  3. Attach Workload Identity / ADC on your host or download the JSON key and set:
     ```env
     GOOGLE_CLOUD_PROJECT="your-gcp-project-id"
     GOOGLE_CLOUD_LOCATION="global"
     VERTEX_AI_ENABLED=true
     GOOGLE_APPLICATION_CREDENTIALS="/path/to/vertex-service-account.json"
     GEMINI_MODEL="gemini-3.6-flash"
     ```
- **Option 2: Gemini API Key (Google AI Studio)**
  ```env
  GEMINI_API_KEY="AIza..."
  GEMINI_MODEL="gemini-3.6-flash"
  ```

### D. Object Storage (Provider-Agnostic S3 Bucket)
`src/services/uploadService.ts` uses `@aws-sdk/client-s3` with presigned `PUT` uploads and authenticated signed `GET` downloads (`/api/v1/uploads/download`).

- **AWS S3 Setup:**
  1. Create a private S3 bucket (keep **Block all public access** enabled).
  2. Set bucket **CORS** to allow `PUT` and `GET` from `https://lms.yourdomain.com`.
  3. Create an IAM user/role with `s3:PutObject`, `s3:GetObject`, `s3:DeleteObject` on `arn:aws:s3:::your-lms-bucket/*`.
  ```env
  S3_BUCKET="your-lms-bucket"
  S3_REGION="ap-south-1"
  S3_ACCESS_KEY_ID="AKIA..."
  S3_SECRET_ACCESS_KEY="..."
  S3_FORCE_PATH_STYLE=false
  ```
- **Switching to Cloudflare R2 / MinIO / GCS later:** Set `S3_ENDPOINT` (e.g., `https://<account_id>.r2.cloudflarestorage.com`) and `S3_REGION=auto` without changing any code.

### E. Zoom (Server-to-Server OAuth + Attendance, Transcript & AI Webhooks)
1. Go to [Zoom App Marketplace](https://marketplace.zoom.us) → **Develop → Build App → Server-to-Server OAuth**.
2. Add **Scopes** (exact REST endpoints used by `src/lib/integrations/zoom.ts`):
   - **Meetings** (create, read, update, delete):
     - `meeting:write:meeting:admin` *(or classic `meeting:write:admin`)*
     - `meeting:update:meeting:admin` *(included in `meeting:write:admin`)*
     - `meeting:delete:meeting:admin` *(included in `meeting:write:admin`)*
     - `meeting:read:meeting:admin` *(or classic `meeting:read:admin`)*
   - **Users** (resolve educator Zoom host ID by email):
     - `user:read:user:admin` *(or classic `user:read:admin`)*
   - **Cloud Recordings** (fetch MP4/recording files via `GET /meetings/{id}/recordings`):
     - `cloud_recording:read:list_recording_files:admin` and `cloud_recording:read:recording:admin` *(or classic `recording:read:admin`)*
3. Under **Feature → Event Subscriptions**, set Endpoint URL to `https://lms.yourdomain.com/api/webhooks/zoom` and subscribe to **all 6 events** handled by `src/app/api/webhooks/zoom/route.ts`:
   - `meeting.participant_joined` — logs learner/educator join events
   - `meeting.participant_left` — accumulates attendance duration & deducts course credits when threshold is met
   - `meeting.ended` — marks session `completed` & runs final attendance/credit pass
   - `recording.completed` — saves cloud recording `play_url` & `recordingFiles`
   - `recording.transcript.completed` — downloads the VTT transcript (`download_token`) & stores `transcriptText` for Gemini `3.6-flash` AI quiz/notes generation
   - `meeting.summary_completed` — stores Zoom AI Companion meeting summary (`aiSummary`)
4. Copy the **Secret Token** and click **Validate** in Zoom Marketplace.
5. In **Zoom Web Portal → Settings → Recording & AI Companion**, enable **Cloud Recording**, **Create audio transcript** (for `recording.transcript.completed`), and **Meeting Summary with AI Companion** (if using `meeting.summary_completed`).
6. Set:
   ```env
   ZOOM_ACCOUNT_ID="..."
   ZOOM_CLIENT_ID="..."
   ZOOM_CLIENT_SECRET="..."
   ZOOM_WEBHOOK_SECRET="..."
   ```

### F. Google Calendar (Two-Way Sync & Push Notifications)
1. Enable **Google Calendar API** in Google Cloud Console.
2. Add redirect URI `https://lms.yourdomain.com/api/v1/calendar/callback` to your OAuth 2.0 Web Client.
3. Generate a random webhook verification token (`openssl rand -hex 24`):
   ```env
   GOOGLE_CALENDAR_CLIENT_ID="..."
   GOOGLE_CALENDAR_CLIENT_SECRET="..."
   GOOGLE_CALENDAR_REDIRECT_URI="https://lms.yourdomain.com/api/v1/calendar/callback"
   GOOGLE_CALENDAR_WEBHOOK_TOKEN="<random-hex-token>"
   ```

### G. Payments — Razorpay + Direct Bank/UPI Manual Credits
- **Razorpay (Online Checkout):**
  1. From Razorpay Dashboard → **Settings → API Keys**, copy Key ID & Key Secret.
  2. Under **Settings → Webhooks**, create a webhook pointing to `https://lms.yourdomain.com/api/v1/webhooks/razorpay` subscribed to `payment.captured`.
  ```env
  RAZORPAY_KEY_ID="rzp_live_..."
  RAZORPAY_KEY_SECRET="..."
  RAZORPAY_WEBHOOK_SECRET="..."
  ```
- **Manual Bank / UPI / Cash Payments:**
  - Supported natively with no external keys required. Admins can open `/admin/users/learners/[id]` and click **Record Manual Payment / Add Credits** (`POST /api/v1/payments/manual`) to log the UPI/Bank reference, enroll the student if needed, and top up credits atomically.

### H. Upstash Redis, Upstash QStash, Ably & SMTP Email
```env
# Rate Limiting (Upstash Redis)
UPSTASH_REDIS_REST_URL="https://...upstash.io"
UPSTASH_REDIS_REST_TOKEN="..."

# Scheduled Jobs (Upstash QStash)
QSTASH_URL="https://qstash.upstash.io"
QSTASH_TOKEN="..."
QSTASH_CURRENT_SIGNING_KEY="..."
QSTASH_NEXT_SIGNING_KEY="..."
 
# Realtime Chat (Ably — optional; falls back to polling if omitted)
ABLY_API_KEY="..."
CHAT_POLL_INTERVAL_MS=5000
```

### I. Transactional Email — Nodemailer over Generic SMTP
The app uses **Nodemailer** (`src/lib/email.ts`) over standard SMTP — there is no vendor-locked email SDK, so you can use **any** SMTP provider (note: `SMTP_PORT=465` automatically enables TLS `secure: true`; `587` uses STARTTLS):

- **Option 1: Gmail / Google Workspace (App Password)**
  ```env
  SMTP_HOST="smtp.gmail.com"
  SMTP_PORT=587
  SMTP_USER="team@yourdomain.com"
  SMTP_PASS="<16-char-google-app-password>"
  EMAIL_FROM="UnboundYou <team@yourdomain.com>"
  ```
- **Option 2: AWS SES (Recommended for High Volume)**
  ```env
  SMTP_HOST="email-smtp.ap-south-1.amazonaws.com"
  SMTP_PORT=587
  SMTP_USER="<ses-smtp-username>"
  SMTP_PASS="<ses-smtp-password>"
  EMAIL_FROM="UnboundYou <noreply@yourdomain.com>"
  ```
- **Option 3: Zoho Mail / Postmark / Resend SMTP**
  ```env
  SMTP_HOST="smtp.zoho.in"   # or smtp.postmarkapp.com / smtp.resend.com
  SMTP_PORT=465             # 465 for SSL, 587 for STARTTLS
  SMTP_USER="<smtp-user>"
  SMTP_PASS="<smtp-password-or-api-key>"
  EMAIL_FROM="UnboundYou <noreply@yourdomain.com>"
  ```
- **Local Dev Testing (Mailpit):**
  ```env
  SMTP_HOST="localhost"
  SMTP_PORT=1025
  SMTP_USER="dev"
  SMTP_PASS="dev"
  EMAIL_FROM="UnboundYou <dev@localhost>"
  ```

---

## 4. Production Deployment Checklist

1. **Sync & Verify Schema against Neon:**
   ```bash
   npx drizzle-kit push
   npm run audit:schema
   ```
   Confirm `audit:schema` reports `0 discrepancies`.
2. **Build & Verify Application:**
   ```bash
   npx tsc --noEmit
   npm run build
   npm run start
   ```
3. **Configure Hosting (Vercel / Railway / Docker Node 22+):**
   - Add all environment variables from Section 3 (`NODE_ENV=production`).
   - If using `GOOGLE_APPLICATION_CREDENTIALS` on serverless (Vercel), mount or parse credentials via your platform's secret manager / workload identity.
4. **Register & Validate Webhooks:**
   - **Zoom:** Validate `https://lms.yourdomain.com/api/webhooks/zoom` in Zoom Marketplace.
   - **Razorpay:** Enable `https://lms.yourdomain.com/api/v1/webhooks/razorpay` for `payment.captured`.
   - **QStash Cron:** Create a daily QStash schedule calling `POST https://lms.yourdomain.com/api/cron/renew-calendar-channels` (e.g., `0 2 * * *`).
5. **Post-Deploy Smoke Test:**
   - Sign in as Admin via Google SSO.
   - Upload a test file and verify signed download via `/api/v1/uploads/download`.
   - Record a manual UPI/Bank credit on a test learner in `/admin/users/learners/[id]`.
   - Trigger an AI session summary or monthly report to verify `gemini-3.6-flash`.

---

## 5. Testing & Troubleshooting Upstash QStash Cron Jobs & Redis

### Why QStash Cron / Job Creation Sometimes Fails
1. **Regional `QSTASH_URL` mismatch:** If your Upstash QStash instance is in Europe (`eu-central-1`), `QSTASH_URL` **must** be `https://qstash-eu-central-1.upstash.io` (not the default `https://qstash.upstash.io`).
2. **`APP_URL` still set to `localhost`:** `src/lib/integrations/qstash.ts` derives callback URLs from `APP_URL`. QStash cannot deliver to `http://localhost:3000`.
3. **Missing signing keys:** Both `QSTASH_CURRENT_SIGNING_KEY` and `QSTASH_NEXT_SIGNING_KEY` must be set; otherwise `isQstashEnabled()` returns `false` and cron routes return `503`.
4. **Redis REST vs TCP URL:** `@upstash/ratelimit` uses the **REST** tab values (`UPSTASH_REDIS_REST_URL` starting with `https://` and `UPSTASH_REDIS_REST_TOKEN`), **not** the `rediss://` TCP connection string.

### Step-by-Step Verification After Deployment
1. **Verify Unauthenticated Cron Routes Are Locked (`401`):**
   ```bash
   curl -i -X POST https://lms.yourdomain.com/api/cron/renew-calendar-channels
   # Expected: HTTP 401 ("Invalid QStash signature")
   ```
2. **Test Upstash Redis REST Connectivity:**
   ```bash
   curl -s https://<your-redis-endpoint>.upstash.io/ping \
     -H "Authorization: Bearer <UPSTASH_REDIS_REST_TOKEN>"
   # Expected: {"result":"PONG"}
   ```
3. **Create / Test the Daily Calendar Renewal Cron via QStash REST API:**
   ```bash
   curl -X POST "https://qstash-eu-central-1.upstash.io/v2/schedules/https://lms.yourdomain.com/api/cron/renew-calendar-channels" \
     -H "Authorization: Bearer <QSTASH_TOKEN>" \
     -H "Upstash-Cron: 0 2 * * *"
   ```
   - Confirm you receive `{"scheduleId":"scd_..."}`.
4. **Trigger a One-Off Signed Test Delivery to Your Cron Endpoint:**
   ```bash
   curl -X POST "https://qstash-eu-central-1.upstash.io/v2/publish/https://lms.yourdomain.com/api/cron/renew-calendar-channels" \
     -H "Authorization: Bearer <QSTASH_TOKEN>" \
     -H "Content-Type: application/json" \
     -d '{}'
   ```
   - Open **Upstash Console → QStash → Logs / Events** and verify the delivery status is `200 OK` (and check **Dead Letter Queue** if any delivery failed).
5. **Verify Session Reminder Cron Endpoint:**
   - Schedule a test session > 15 minutes in the future in the LMS UI and check `session_reminder_jobs` in Neon DB + **Upstash Console → QStash → Messages** to confirm the `t-1h` / `t-10m` jobs were queued.
