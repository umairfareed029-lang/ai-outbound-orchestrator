# Reproducing one sandbox run without contacting real recipients

This guide repeats one complete campaign (website analysis, Claude lead research, free email checks,
copy, automatic start, sending, replies) on a fresh database. Every provider stays in sandbox mode,
so no email, LinkedIn request or alert leaves the computer.

## Why no real person can be contacted

- A campaign is sandbox or live as a whole. It is live only if Instantly is connected on the
  **Providers** page when **Launch Campaign** is pressed, and then Claude research must be live too
  (defect DEF-17). With no keys saved, every campaign is sandbox and stays sandbox.
- Sandbox lead research invents companies and people. Every address uses the reserved `.example`
  domain (RFC 2606), which cannot receive mail.
- The sandbox sender only records sends in the database. Owner alerts and password-reset emails are
  written as `.eml` files to `DATA_DIR/outbox`; Slack alerts go to the same folder.

## Steps (about 5 minutes)

1. Get release 1.1: download the source of tag `v1.1`, or `git clone` the repository and
   `git checkout v1.1`. Run `npm install`.
2. Run `npm run checksum`. It must print
   `bbe2c0d607331e064f29561c2fb7bf9fef1a58146d4092d955a55db55edb9246`.
3. Start on an empty database so no earlier keys are present:
   `DATA_DIR=./data-repro SEED_DEMO=0 npm start` (Windows PowerShell:
   `$env:DATA_DIR="./data-repro"; $env:SEED_DEMO="0"; npm start`).
4. Open http://localhost:4000 and create the first administrator on the setup page.
5. **Providers**: check that every provider shows **Sandbox**. The top bar shows **Sandbox mode**.
6. **Inboxes**: add three sending addresses ending in `.example` (for example
   `a1@sender.example`) with an inbox age of 30 days.
7. **New Campaign**: website `http://localhost:4000/demo-sites/cartpulse/`, region United Kingdom,
   25 leads, cadence `3, 4, 7`, leave **Start sending automatically when the emails are written** ticked. Press
   **Analyze Website**, check the ICP, press **Launch Campaign**.
8. Wait until the campaign shows **Sending** with the **Sandbox** chip (a few seconds).
9. Press **Simulate next day** about ten times; each press is one sending day.

## What to check

- **Leads** tab: every email address ends in `.example`; a lead's page shows where it was found.
- **Jobs** tab: research, email checks, copy and launch jobs all finished.
- **Sequences**: only grounded sequences were approved and sent.
- **Replies**: replies that need a person (unknown, interested, follow-up) wait for review; nothing
  is answered without **Approve & Send**.
- `data-repro/outbox`: only `.eml` files appear there, if any alert was due.

Delete the `data-repro` folder afterwards. The same flow runs headless in the automated test E01
(`node --test tests/e2e/pipeline.test.js`).
