-- Free-form journal entries Joe writes by hand (LB). 001 through 010 are unchanged.
-- body is the web journal entry document (see web/lib/journal.mjs).

CREATE TABLE journal_docs (
    web_id TEXT PRIMARY KEY CHECK (length(web_id) > 0),
    body TEXT NOT NULL,
    created_at INTEGER NOT NULL CHECK (typeof(created_at) = 'integer')
);

CREATE INDEX journal_docs_order ON journal_docs (created_at, web_id);
