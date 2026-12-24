# REST API reference (v1)

Base path `/api/v1`. JSON in and out. Protected endpoints need `Authorization: Bearer <JWT>`
(from `POST /auth/login`, valid 8 hours). Errors: `{ "error": { "code", "message", "details?" } }`.
Roles: **Owner** (own campaigns) and **Admin** (everything). The webhook uses the shared token.

| Method | Path | Access | Purpose |
|---|---|---|---|
| GET | /health | Public | Liveness (503 while demo data loads) |
| GET | /setup/status | Public | Whether the first administrator must be created |
| POST | /setup | Public, once | Create the first administrator |
| POST | /auth/login | Public | Sign in, returns a JWT |
| POST | /auth/forgot | Public | Email a password-reset link (30 minutes) |
| POST | /auth/reset | Public | Set a new password with the reset token |
| GET | /auth/me | User | Current user |
| POST | /auth/change-password | User | Change password (older tokens stop working) |
| PATCH | /profile | User | Name, time zone, email alerts |
| GET | /overview | User | Counts for the navigation badges |
| GET | /campaigns | User | Campaign list (owners see their own) |
| POST | /campaigns | User | Create a draft campaign from a website and parameters (`auto_start`, default true) |
| GET / PATCH / DELETE | /campaigns/:id | Owner of campaign / Admin | Read, edit (ICP and settings before launch; `auto_start` until the copy is written), delete |
| POST | /campaigns/:id/analyze | Owner / Admin | Scrape the website and infer the ICP |
| GET | /icp-templates | User | Ready-made ICPs (manual fallback) |
| POST | /campaigns/:id/launch | Owner / Admin | Start the pipeline: Claude research, free email checks, copy, then automatic start or review |
| GET | /campaigns/:id/sequences | Owner / Admin | Generated copy with grounding information |
| PATCH | /sequences/:seqId | Owner / Admin | Edit copy (guardrail re-runs, warnings returned) |
| POST | /campaigns/:id/sequences/approve | Owner / Admin | Approve / unapprove (ids, all grounded, all) |
| GET | /campaigns/:id/allocation | Owner / Admin | Inbox allocation plan |
| POST | /campaigns/:id/start-sending | Owner / Admin | Allocate inboxes, create the Instantly campaign, upload, activate |
| POST | /campaigns/:id/pause, /resume | Owner / Admin | Pause or resume |
| GET | /campaigns/:id/metrics, /dashboard | Owner / Admin | Deliverability and reply metrics |
| GET | /campaigns/:id/leads | Owner / Admin | Leads with filters and paging |
| GET | /campaigns/:id/leads/export.csv | Owner / Admin | Lead CSV (engine document columns) |
| POST | /campaigns/:id/leads/import | Owner / Admin | Import a lead CSV before launch (multipart `file`) |
| GET | /campaigns/:id/jobs | Owner / Admin | Pipeline jobs |
| POST | /jobs/:jobId/retry | Owner / Admin | Retry a failed job |
| GET | /campaigns/:id/audit | Owner / Admin | Audit trail (prompts, responses, decisions) |
| GET | /leads, /leads/:leadId | User | All leads; one lead with copy, sends, replies |
| GET | /replies, /replies/:id | User | Replies; one reply with audit trail |
| POST | /replies/:id/approve | Owner / Admin | Approve & Send the follow-up |
| POST | /replies/:id/not-interested | Owner / Admin | Close as not interested |
| POST | /replies/:id/label | Owner / Admin | Override the AI label |
| GET | /inboxes | User | Inbox pool with warmup state |
| POST / PATCH / DELETE | /inboxes, /inboxes/:id | Admin | Add, pause/resume, change limit, remove |
| GET | /notifications | User | In-app notifications |
| POST | /notifications/:id/read, /read-all | User | Mark as read |
| POST | /sandbox/advance-day | User | Move the sandbox clock forward (1-30 days) |
| GET | /providers/status | User | Provider modes without credentials |
| GET | /providers | Admin | Providers with masked credentials, webhook address |
| POST | /providers/connect | Admin | Save a credential / mode and test it |
| POST | /providers/:name/test | Admin | Test a provider |
| GET / PATCH | /settings | User / Admin | Read / change thresholds and sandbox switches |
| GET / POST | /compliance/suppression | Admin | Suppression list |
| POST | /compliance/erase | Admin | GDPR erasure by email |
| POST | /compliance/retention | Admin | Run the retention purge |
| GET / POST | /users, PATCH /users/:id | Admin | Manage users |
| POST | /webhooks/instantly (alias /webhooks/replies) | Shared token | Instantly events: email_sent, email_bounced, reply_received, lead_unsubscribed |
