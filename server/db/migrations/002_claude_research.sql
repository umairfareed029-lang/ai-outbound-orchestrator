-- Release 1.1: leads come from Claude research (web search and free public sources) instead of Apollo and
-- AmpleLeads, addresses are checked for free (format and DNS) instead of by MillionVerifier, and a campaign can
-- start sending on its own once its emails are written.

ALTER TABLE campaigns DROP CONSTRAINT IF EXISTS campaigns_lead_source_check;
UPDATE campaigns SET lead_source = 'research';
ALTER TABLE campaigns ALTER COLUMN lead_source SET DEFAULT 'research';
ALTER TABLE campaigns ADD CONSTRAINT campaigns_lead_source_check CHECK (lead_source IN ('research'));
ALTER TABLE campaigns ADD COLUMN auto_start boolean NOT NULL DEFAULT true;

ALTER TABLE leads DROP CONSTRAINT IF EXISTS leads_source_check;
UPDATE leads SET source = 'research' WHERE source <> 'csv';
ALTER TABLE leads ADD CONSTRAINT leads_source_check CHECK (source IN ('research', 'csv'));
ALTER TABLE leads ADD COLUMN email_confidence varchar(10) CHECK (email_confidence IN ('published', 'pattern', 'guessed'));

DELETE FROM providers WHERE provider IN ('apollo', 'ampleleads', 'millionverifier');
ALTER TABLE providers DROP CONSTRAINT IF EXISTS providers_provider_check;
ALTER TABLE providers ADD CONSTRAINT providers_provider_check CHECK (provider IN ('research', 'instantly', 'linkedin', 'llm', 'smtp', 'slack'));

DELETE FROM settings WHERE key IN ('ampleleads_timeout_hours', 'ampleleads_poll_minutes', 'sandbox_failures');
