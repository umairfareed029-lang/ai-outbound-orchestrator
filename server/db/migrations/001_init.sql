-- AI Outbound Orchestrator schema, version 1.
-- The eight entities of the SDD (users, campaigns, jobs, leads, email_sequences, inboxes, reply_events, audit_logs)
-- plus supporting tables for credentials, settings, notifications, compliance and the sandbox simulator.

CREATE TABLE users (
  user_id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name           varchar(100) NOT NULL,
  email          varchar(254) NOT NULL UNIQUE CHECK (email = lower(email)),
  password       varchar(100) NOT NULL,
  role           varchar(10)  NOT NULL CHECK (role IN ('owner', 'admin')),
  is_active      boolean      NOT NULL DEFAULT true,
  notify_email   boolean      NOT NULL DEFAULT true,
  timezone       varchar(64)  NOT NULL DEFAULT 'Asia/Karachi',
  last_login_at  timestamptz,
  password_changed_at timestamptz NOT NULL DEFAULT now(),
  created_at     timestamptz  NOT NULL DEFAULT now(),
  updated_at     timestamptz  NOT NULL DEFAULT now()
);

CREATE TABLE password_resets (
  token_hash   char(64) PRIMARY KEY,
  user_id      uuid NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
  expires_at   timestamptz NOT NULL,
  used_at      timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE campaigns (
  campaign_id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id             uuid NOT NULL REFERENCES users(user_id),
  name                 varchar(120) NOT NULL,
  website_input        varchar(2048) NOT NULL,
  region               varchar(64) NOT NULL,
  max_leads            integer NOT NULL CHECK (max_leads BETWEEN 1 AND 10000),
  lead_source          varchar(12) NOT NULL CHECK (lead_source IN ('apollo', 'ampleleads', 'both')),
  cadence_config       jsonb NOT NULL,
  days_to_send         integer NOT NULL DEFAULT 10 CHECK (days_to_send BETWEEN 1 AND 90),
  schedule             jsonb NOT NULL,
  icp_definition       jsonb,
  icp_confidence       numeric(4,3),
  icp_source           varchar(20),
  website_profile      jsonb,
  lead_count           integer NOT NULL DEFAULT 0,
  status               varchar(10) NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'running', 'paused', 'done')),
  stage                varchar(20) NOT NULL DEFAULT 'setup',
  paused_reason        text,
  search_link          text,
  external_campaign_id varchar(100),
  provider_mode        varchar(8) NOT NULL DEFAULT 'sandbox' CHECK (provider_mode IN ('sandbox', 'live')),
  include_risky        boolean NOT NULL DEFAULT false,
  launched_at          timestamptz,
  sending_started_at   timestamptz,
  completed_at         timestamptz,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX campaigns_owner_idx ON campaigns(owner_id);

CREATE TABLE jobs (
  job_id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_id      uuid NOT NULL REFERENCES campaigns(campaign_id) ON DELETE CASCADE,
  stage            varchar(20) NOT NULL CHECK (stage IN ('scrape', 'icp', 'fetch', 'verify', 'copy', 'launch')),
  status           varchar(10) NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'done', 'failed')),
  idempotency_key  varchar(200) NOT NULL UNIQUE,
  external_job_id  varchar(200),
  retry_count      integer NOT NULL DEFAULT 0,
  max_retries      integer NOT NULL DEFAULT 5,
  payload          jsonb NOT NULL DEFAULT '{}'::jsonb,
  result           jsonb,
  last_error       text,
  next_run_at      timestamptz NOT NULL DEFAULT now(),
  started_at       timestamptz,
  finished_at      timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX jobs_due_idx ON jobs(status, next_run_at);
CREATE INDEX jobs_campaign_idx ON jobs(campaign_id, created_at);

CREATE TABLE inboxes (
  inbox_id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_id          uuid REFERENCES campaigns(campaign_id) ON DELETE SET NULL,
  email_address        varchar(254) NOT NULL UNIQUE CHECK (email_address = lower(email_address)),
  provider             varchar(10) NOT NULL DEFAULT 'sandbox' CHECK (provider IN ('sandbox', 'instantly')),
  warmup_stage         varchar(10) NOT NULL DEFAULT 'warmup' CHECK (warmup_stage IN ('warmup', 'normal', 'throttled', 'paused')),
  daily_limit          integer NOT NULL CHECK (daily_limit BETWEEN 1 AND 200),
  sent_today           integer NOT NULL DEFAULT 0,
  sent_today_date      date,
  reputation           numeric(4,3) NOT NULL DEFAULT 1.0 CHECK (reputation BETWEEN 0 AND 1),
  state                varchar(8) NOT NULL DEFAULT 'active' CHECK (state IN ('active', 'paused')),
  warmup_started_at    timestamptz NOT NULL DEFAULT now(),
  quarantine_reason    text,
  last_state_change_at timestamptz NOT NULL DEFAULT now(),
  created_at           timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE leads (
  lead_id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_id          uuid NOT NULL REFERENCES campaigns(campaign_id) ON DELETE CASCADE,
  first_name           varchar(80) NOT NULL,
  last_name            varchar(80) NOT NULL,
  title                varchar(200),
  company_name         varchar(200),
  company_website      varchar(500),
  company_linkedin     varchar(500),
  person_linkedin      varchar(500),
  email                varchar(254),
  verification_status  varchar(8) CHECK (verification_status IN ('valid', 'risky', 'invalid')),
  verification_result  varchar(20),
  verified_at          timestamptz,
  city                 varchar(120),
  country              varchar(120),
  industry             varchar(200),
  company_size_bucket  varchar(10) CHECK (company_size_bucket IN ('1-10', '11-50', '51-200', '201-1000', '1000+')),
  source               varchar(12) NOT NULL CHECK (source IN ('apollo', 'ampleleads', 'csv')),
  external_id          varchar(120),
  search_link          text,
  added_at             timestamptz NOT NULL DEFAULT now(),
  notes                text,
  status               varchar(14) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'uploaded', 'sent', 'replied', 'bounced', 'unsubscribed')),
  reply_label          varchar(20) CHECK (reply_label IN ('interested', 'not_interested', 'ooo', 'spam', 'follow_up_required')),
  research             jsonb,
  inbox_id             uuid REFERENCES inboxes(inbox_id) ON DELETE SET NULL,
  current_step         integer NOT NULL DEFAULT 0,
  next_due_at          timestamptz,
  last_sent_at         timestamptz,
  external_lead_id     varchar(120),
  uploaded_at          timestamptz
);
CREATE UNIQUE INDEX leads_campaign_email_uq ON leads(campaign_id, lower(email));
CREATE INDEX leads_campaign_status_idx ON leads(campaign_id, status);
CREATE INDEX leads_email_idx ON leads(lower(email));

CREATE TABLE email_sequences (
  sequence_id     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lead_id         uuid NOT NULL UNIQUE REFERENCES leads(lead_id) ON DELETE CASCADE,
  subject         varchar(150) NOT NULL,
  first_line      text NOT NULL,
  body            text NOT NULL,
  cta_text        varchar(300),
  followups       jsonb,
  source_snippet  text NOT NULL,
  source_url      varchar(500),
  grounded        boolean NOT NULL DEFAULT false,
  checks          jsonb,
  generator       varchar(10) NOT NULL DEFAULT 'builtin' CHECK (generator IN ('llm', 'builtin')),
  model           varchar(100),
  approved        boolean NOT NULL DEFAULT false,
  approved_by     uuid REFERENCES users(user_id) ON DELETE SET NULL,
  approved_at     timestamptz,
  edited          boolean NOT NULL DEFAULT false,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE sends (
  send_id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_id        uuid NOT NULL REFERENCES campaigns(campaign_id) ON DELETE CASCADE,
  lead_id            uuid NOT NULL REFERENCES leads(lead_id) ON DELETE CASCADE,
  inbox_id           uuid REFERENCES inboxes(inbox_id) ON DELETE SET NULL,
  step               integer NOT NULL,
  subject            varchar(200),
  external_email_id  varchar(120) UNIQUE,
  sent_at            timestamptz NOT NULL,
  bounced            boolean NOT NULL DEFAULT false,
  bounce_type        varchar(10),
  bounced_at         timestamptz,
  complaint          boolean NOT NULL DEFAULT false,
  UNIQUE (lead_id, step)
);
CREATE INDEX sends_campaign_idx ON sends(campaign_id, sent_at);
CREATE INDEX sends_inbox_idx ON sends(inbox_id, sent_at);

CREATE TABLE reply_events (
  reply_id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lead_id            uuid NOT NULL REFERENCES leads(lead_id) ON DELETE CASCADE,
  campaign_id        uuid NOT NULL REFERENCES campaigns(campaign_id) ON DELETE CASCADE,
  raw_text           text NOT NULL,
  subject            varchar(300),
  from_email         varchar(254),
  label              varchar(20) NOT NULL CHECK (label IN ('interested', 'not_interested', 'ooo', 'spam', 'follow_up_required', 'unknown')),
  confidence         numeric(4,3) NOT NULL CHECK (confidence BETWEEN 0 AND 1),
  reason             text,
  unsubscribe        boolean NOT NULL DEFAULT false,
  complaint          boolean NOT NULL DEFAULT false,
  classifier         varchar(10) NOT NULL DEFAULT 'builtin',
  review_status      varchar(10) NOT NULL DEFAULT 'pending' CHECK (review_status IN ('pending', 'approved', 'closed', 'auto')),
  final_label        varchar(20) CHECK (final_label IN ('interested', 'not_interested', 'ooo', 'spam', 'follow_up_required')),
  suggested_reply    text,
  sent_reply         text,
  reviewed_by        uuid REFERENCES users(user_id) ON DELETE SET NULL,
  reviewed_at        timestamptz,
  external_event_id  varchar(128) UNIQUE,
  external_email_id  varchar(120),
  email_account      varchar(254),
  alerted            boolean NOT NULL DEFAULT false,
  received_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX replies_campaign_idx ON reply_events(campaign_id, review_status);

CREATE TABLE audit_logs (
  log_id       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_id  uuid REFERENCES campaigns(campaign_id) ON DELETE CASCADE,
  entity_type  varchar(30) NOT NULL,
  entity_id    uuid,
  action       varchar(40) NOT NULL,
  prompt       text NOT NULL,
  response     text NOT NULL,
  source_url   varchar(2048),
  model        varchar(100),
  actor_id     uuid REFERENCES users(user_id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_campaign_idx ON audit_logs(campaign_id, created_at);
CREATE INDEX audit_entity_idx ON audit_logs(entity_id);

CREATE TABLE notifications (
  notification_id  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id          uuid REFERENCES users(user_id) ON DELETE CASCADE,
  campaign_id      uuid REFERENCES campaigns(campaign_id) ON DELETE CASCADE,
  level            varchar(10) NOT NULL CHECK (level IN ('info', 'warning', 'critical')),
  kind             varchar(40) NOT NULL,
  title            varchar(200) NOT NULL,
  body             text,
  link             varchar(300),
  dedupe_key       varchar(200) UNIQUE,
  delivered        jsonb,
  read_at          timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX notifications_user_idx ON notifications(user_id, read_at);

CREATE TABLE suppression_list (
  email_hash   char(64) PRIMARY KEY,
  email        varchar(254),
  reason       varchar(20) NOT NULL CHECK (reason IN ('unsubscribe', 'complaint', 'hard_bounce', 'gdpr_erasure', 'manual')),
  source       varchar(120),
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE providers (
  provider        varchar(20) PRIMARY KEY CHECK (provider IN ('apollo', 'ampleleads', 'millionverifier', 'instantly', 'linkedin', 'llm', 'smtp', 'slack')),
  mode            varchar(8) NOT NULL DEFAULT 'sandbox' CHECK (mode IN ('sandbox', 'live')),
  secret_enc      text,
  config          jsonb NOT NULL DEFAULT '{}'::jsonb,
  status          varchar(14) NOT NULL DEFAULT 'not_connected' CHECK (status IN ('not_connected', 'connected', 'error')),
  last_tested_at  timestamptz,
  last_error      text,
  updated_by      uuid REFERENCES users(user_id) ON DELETE SET NULL,
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE settings (
  key         varchar(64) PRIMARY KEY,
  value       jsonb NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE linkedin_touches (
  touch_id     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lead_id      uuid NOT NULL UNIQUE REFERENCES leads(lead_id) ON DELETE CASCADE,
  campaign_id  uuid NOT NULL REFERENCES campaigns(campaign_id) ON DELETE CASCADE,
  due_at       timestamptz NOT NULL,
  status       varchar(10) NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sent', 'failed', 'skipped')),
  attempts     integer NOT NULL DEFAULT 0,
  note         text,
  last_error   text,
  sent_at      timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX linkedin_due_idx ON linkedin_touches(status, due_at);

CREATE TABLE webhook_events (
  event_id     varchar(128) PRIMARY KEY,
  event_type   varchar(60) NOT NULL,
  campaign_id  uuid REFERENCES campaigns(campaign_id) ON DELETE SET NULL,
  payload      jsonb,
  outcome      varchar(200),
  received_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE stored_files (
  file_id      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_id  uuid REFERENCES campaigns(campaign_id) ON DELETE CASCADE,
  kind         varchar(30) NOT NULL,
  path         varchar(500) NOT NULL,
  rows         integer NOT NULL DEFAULT 0,
  sha256       char(64),
  created_at   timestamptz NOT NULL DEFAULT now(),
  purged_at    timestamptz
);

CREATE TABLE sandbox_events (
  event_id     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_id  uuid NOT NULL REFERENCES campaigns(campaign_id) ON DELETE CASCADE,
  deliver_at   timestamptz NOT NULL,
  payload      jsonb NOT NULL,
  delivered    boolean NOT NULL DEFAULT false
);
CREATE INDEX sandbox_events_due_idx ON sandbox_events(delivered, deliver_at);
