# Deploying the Control Tower

Three free services, no servers to manage:

| Part | Service | What it runs |
|---|---|---|
| Database | **Aiven** (free MySQL 8) | The `control_tower` data |
| API | **Render** (free web service) | `api/` (NestJS). Runs migrations on every start |
| Web app | **Vercel** (free) | `web/` (React, static build) |
| AI (optional) | **Groq** (free tier) | `openai/gpt-oss-20b` for the two AI features |

```
Browser ──► Vercel (web) ──HTTPS──► Render (API) ──► Aiven (MySQL)
                                        └──────────► Groq (AI; on any error the built-in rules answer)
```

Never paste keys or database passwords into chat, issues or git. They go only into each service's settings page.

---

## 1. Database: Aiven

1. Sign up at aiven.io → **Create service** → **MySQL** → **Free plan** → pick a region close to Render's.
2. When it shows **Running**, open the service → **Overview** → copy the **Service URI**
   (`mysql://avnadmin:<password>@<host>:<port>/defaultdb?ssl-mode=REQUIRED`).
3. Turn it into a Prisma URL: replace `?ssl-mode=REQUIRED` with `?sslaccept=accept_invalid_certs`.
   This keeps the connection encrypted (Aiven requires TLS) without bundling Aiven's CA file.
   (Stricter option: download the CA from Aiven, add it on Render as a *Secret File*, and use
   `?sslcert=/etc/secrets/ca.pem` instead.)
4. Create the tables and the demo data **from your own computer**, once (PowerShell, in `api/`):

   ```powershell
   $env:DATABASE_URL = "<the Prisma URL from step 3>"
   npx prisma migrate deploy
   npm run seed
   Remove-Item Env:DATABASE_URL
   ```

   The seed's dates are relative to the day you run it. Run `npm run seed` again (same way) the day
   before reviewers look, so "late" and "overdue" still make sense. The seed writes around the API, so for up to
   a minute the API's read cache can still serve the old data: wait a minute and refresh (or restart the service on
   Render).

   You don't need to re-seed just because the date changed: the API replans every SKU when the date changes
   (DESIGN.md D15), so promises always start from today.

## 2. AI key: Groq (optional)

1. Sign up at console.groq.com → **API Keys** → **Create API key**. Copy it once.
2. Free-tier limits are per model and change over time; check **Settings → Limits** in the console.
   The app also limits AI calls to 20 per user per minute, and if Groq refuses (e.g. HTTP 429, limit
   reached), the built-in rules answer and the error is logged. Nothing breaks.

Skip this step to deploy with the rules only (leave `AI_PROVIDER` unset in step 3).

## 3. API: Render

1. Sign up at render.com with GitHub → **New** → **Web Service** → pick this repository.
2. Settings:

   | Field | Value |
   |---|---|
   | Root Directory | `api` |
   | Runtime | Node (version comes from `engines` in `api/package.json`: 22.x) |
   | Build Command | `npm ci && npm run build` |
   | Start Command | `npm run start:prod` (runs `prisma migrate deploy`, then the API) |
   | Instance type | Free |
   | Health Check Path | `/api/v1/health` |

3. **Environment** (Render → Environment → Add):

   | Key | Value |
   |---|---|
   | `DATABASE_URL` | the Prisma URL from step 1.3 |
   | `CORS_ORIGIN` | your Vercel URL from step 4, e.g. `https://control-tower.vercel.app` (add it after step 4) |
   | `AI_PROVIDER` | `hosted` (or leave unset for rules only) |
   | `LLM_API_KEY` | your Groq key |
   | `LLM_MODEL` | optional; default `openai/gpt-oss-20b` |

   Render provides `PORT` itself.
4. **Deploy.** When it's live, open `https://<your-service>.onrender.com/api/v1/health` → `{"status":"ok","db":"up"}`,
   and `/api/docs` for the API docs.
5. Check the AI: `https://<your-service>.onrender.com/api/v1/ai/status` (send header `X-User-Id`, or open the AI assist page later).
   `"ready": true` means the key works. If not, `problem` says what to fix.

**Free-plan note:** the service sleeps after about 15 minutes without traffic. The first request after that takes
about a minute while it wakes up; after that it's fast.

**Keeping it awake during the review window:** a free scheduler (cron-job.org) calls the health check every
10 minutes, so the API never reaches the 15-minute sleep.

1. Sign up at cron-job.org → **Create cronjob**.
2. URL: `https://<your-service>.onrender.com/api/v1/health`. Schedule: **every 10 minutes**. Save.
3. Its history should show `200` every 10 minutes.

- The health check also queries the database, so the same ping keeps the Aiven connection warm.
- One always-on service uses about 744 of Render's 750 free hours a month, so keep only this one free service on the account.
- Render may still restart the service now and then (deploys, maintenance), and it discourages pinging free services
  to keep them awake. Use the ping only while reviewers are looking, then turn the job off. For a permanent always-on
  API, use a paid instance instead.

## 4. Web app: Vercel

1. Sign up at vercel.com with GitHub → **Add New → Project** → import this repository.
2. Settings:

   | Field | Value |
   |---|---|
   | Root Directory | `web` |
   | Framework Preset | Vite (detected) |
   | Environment variable | `VITE_API_URL` = `https://<your-service>.onrender.com/api/v1` |

   `VITE_API_URL` is baked in at build time: after changing it, **redeploy**.
   `web/vercel.json` already sends every path to `index.html`, so links like `/orders/25` work on refresh.
3. **Deploy**, copy the production URL, and put it in Render's `CORS_ORIGIN` (step 3.3). Render redeploys by itself.

## 5. Final check (5 minutes)

- [ ] Vercel URL opens; pick **Asha (Planner)** top right.
- [ ] Orders list loads; open **SO-2004**: allocations, exceptions, timeline.
- [ ] Supply → **Receive R-105**: stock goes up, exception count drops.
- [ ] AI assist: the chip says **Hosted model · openai/gpt-oss-20b (api.groq.com)**. Send
      `Corner Stores is urgent, make it high priority` → one action with a preview.
- [ ] Top bar shows **Plan in sync**.
- [ ] Put the Vercel URL in the README's first lines.

## Troubleshooting

| Symptom | Cause → fix |
|---|---|
| Web app says "Cannot reach the server" | Render is waking up (wait a minute), or `VITE_API_URL` is wrong → fix it in Vercel and redeploy |
| Browser console: CORS error | `CORS_ORIGIN` on Render doesn't exactly match the Vercel URL (no trailing slash) |
| Render log: `Can't reach database server` / TLS error | `DATABASE_URL` missing the `sslaccept` part, or Aiven service still starting |
| Render log: `P3009` / migration failed | Run `npx prisma migrate deploy` from your computer against the same URL and read the error |
| AI chip says "Rules engine" | `AI_PROVIDER` not `hosted` → set it and redeploy |
| AI notice "API key was rejected" | Wrong `LLM_API_KEY` → create a new key in Groq and update it on Render |
| AI log shows `api.groq.com 429` | Free-tier limit reached (usually tokens per minute: about 3 notes a minute). The API pauses Groq for as long as Groq asks and the rules answer meanwhile. Render's log shows the remaining quota after each call |
| Orders look "too late" days later | Expected: requested dates in the seed don't move, so as days pass more orders become late. Re-run the seed against Aiven (step 1.4) |
| Top bar shows "plan mismatches" right after a restart | The daily replan runs in the background for a few seconds after startup; refresh |

## Running it on your own machine instead

See the README: "Run locally" (Docker MySQL or your own) and "Use a local LLM" (Ollama). The same AI settings work
locally: `AI_PROVIDER=hosted` + `LLM_API_KEY` for Groq, or `AI_PROVIDER=local` + `OLLAMA_MODEL` for Ollama.
