# AI Outbound Orchestrator (AI-OBO) 1.1

Final Year Project, BS Information Technology, The Islamia University of Bahawalpur.
Developer: Muhammad Umair Fareed (S23BINFT1M01025). Supervisor: Dr. Omer Riaz.

A web application that takes a company website and runs B2B cold outreach end to end:
website analysis and ideal customer profile (ICP) → lead research by Claude (web search and free
public sources) → free email checks (format and mail server) → personalised email sequences with a
hallucination guardrail → automatic start (or human approval) → inbox allocation and warmup →
sending (Instantly) → LinkedIn touches → reply classification, human review and owner alerts.

When you launch a campaign, Claude finds the number of leads you asked for and, once the emails are
written, the campaign starts sending on its own. Only emails that pass the grounding check are sent.
Untick **Start sending automatically** on the campaign form to review every email first.

Every external provider runs in **sandbox mode** (fictional data, nothing is sent) until an
administrator saves a real API key on the Providers page.

## Start it on a Mac

1. Install **Node.js LTS** from https://nodejs.org (one-time, a normal installer).
2. Unzip the project folder.
3. Double-click **`Start AI-OBO.command`**.
   If macOS says it cannot open the file because it is from an unidentified developer:
   right-click the file, choose **Open**, then **Open** again.
4. The browser opens at http://localhost:4000 (the first start loads demo data, about 10 seconds).
5. Sign in with a demo account:
   - Administrator: `admin@aiobo.test` / `Admin@2026`
   - Owner: `owner@aiobo.test` / `Owner@2026`

Keep the Terminal window open while you use the app; close it to stop the app.

From a terminal the same is: `cd` into the folder, then `SEED_DEMO=1 npm start`.

## Installing from the GitHub repository

The repository does not contain `node_modules`, so after cloning run one extra command (needs internet once):

```bash
git clone <repository address>
cd ai-outbound-orchestrator
npm install
chmod +x "Start AI-OBO.command"
```

(GitHub's web upload does not keep the file's run permission, so the `chmod` line restores it.) Then double-click `Start AI-OBO.command` (or run `npm start`). The console is already built in `client/dist`.
`npm run checksum` must print the release checksum given in the report (Appendix B).

## Reproducing one sandbox run

[docs/REPRODUCE.md](docs/REPRODUCE.md) repeats one full campaign on an empty database with every provider in
sandbox mode, so no real person is contacted. The evaluation data behind the report's model results is
`tests/eval/` (frozen splits, hashes in `evidence/dataset-freeze.txt`) and the results are in
`evidence/evaluation.json` (`npm run evaluate` repeats them).

## Demo walkthrough

1. **Campaigns** → "BrightDesk - UK support leaders" is already sending. Press **Simulate next day**
   to move the sandbox clock forward and watch emails, replies and LinkedIn touches.
2. **Replies** → open a reply that needs review, check the AI label, edit the suggested answer and
   press **Approve & Send**.
3. "RouteWise - US fleet managers" has automatic start switched off and is waiting for approval:
   open **Sequences**, review the copy (the highlighted words come from a real source fact),
   **Approve all grounded**, then **Start sending**.
4. **New Campaign** → enter `http://localhost:4000/demo-sites/cartpulse/` (or any real website),
   press **Analyze Website**, check the ICP, press **Launch Campaign**. Leads are found, emails are
   checked and written, and sending starts by itself.
5. **Settings → Sandbox → Failure injection** turns on the error cases from the design document
   (research rate limit or outage, research running dry, risky list, bounce spike, LinkedIn throttling...).

Fictional demo websites: brightdesk, routewise, pipelineforge, hireloop, ledgerleaf, shieldpoint,
cartpulse, brightside, classwise, buildtrack, nimbus-app (all under `/demo-sites/<name>/`).

## Going live

On **Providers** (administrator) connect each service with its API key:
Claude research (an Anthropic API key; web search costs USD 10 per 1,000 searches plus model tokens),
Instantly (API v2 key), a LinkedIn automation webhook (for
example HeyReach, Make or n8n), a language model (OpenAI, Anthropic, or a local OpenAI-compatible
server such as Ollama), SMTP for email alerts and a Slack incoming webhook. Keys are stored
encrypted (AES-256-GCM). Instantly webhooks need a public HTTPS address: expose the app with a
tunnel (for example Cloudflare Tunnel) and enter that address under **Settings → Public URL**.
Live sending inboxes must exist as accounts in your Instantly workspace.

Email addresses are checked for free: format, role and free-mail addresses, disposable domains and
the domain's mail server (DNS MX records). No paid verifier is used, so an address built from a
guessed pattern is marked risky and is not sent to (more than 30% risky pauses the campaign).

A campaign is either fully simulated or fully live. It is live when Instantly is connected at the
moment you press Launch Campaign; it then also needs Claude research connected, otherwise the launch
is refused. A campaign launched in sandbox mode stays
simulated even after you add keys, so fictional leads never reach a real account.

## Commands

| Command | What it does |
|---|---|
| `npm start` | Start the app (http://localhost:4000) |
| `npm run reset-demo` | Wipe the local database and load the demo data again (app stopped) |
| `npm test` | Run the automated tests (92 tests) |
| `npm run test-evidence` | Run the tests five times and save the results in `evidence/` |
| `npm run evaluate` | Evaluate the AI components on the frozen datasets |
| `npm run measure` | Performance measurements |
| `npm run backup-drill` | Backup and restore drill on a scratch database |
| `npm run checksum` | Print the release checksum to compare with the report |
| `npm run backup` / `node scripts/restore.js <folder>` | Back up / restore (app stopped) |
| `npm run build` | Rebuild the React console (needs internet for `npm install`) |

## Project structure

```
server/            Express REST API (/api/v1) and pipeline
  routes/ controllers/ middleware/   HTTP layer, JWT authentication, validation
  services/        pipeline, job queue, allocation, deliverability, replies, compliance, metrics
  agents/          ICP, copywriting and reply agents, guardrail, LLM client, prompts/, builtin/ rules
  connectors/      Claude research, free email checks, Instantly, LinkedIn webhook, website scraper
  sandbox/         fictional data, sandbox providers, sandbox sending engine
  db/              database layer (embedded PGlite or PostgreSQL) and SQL migrations
client/            React + Vite operator console (client/dist is the built version)
public/demo-sites/ fictional company websites for demos and ICP tests
tests/             unit, API and end-to-end tests; tests/eval holds the frozen evaluation data
scripts/           demo seeding, evaluation, measurement, backup/restore
evidence/          test, evaluation, performance and backup results used in the report
docs/              API reference and the FYP-1 n8n prototype
```

## Requirements

Node.js 20 or newer. No database server is needed: an embedded PostgreSQL (PGlite) stores data in
`data/pgdata`. To use a PostgreSQL server instead set `DATABASE_URL` (tested with PostgreSQL 16).
