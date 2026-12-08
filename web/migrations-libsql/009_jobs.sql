-- Jobs Joe tracks by hand (JC, JD). 001 through 008 are unchanged.
-- body is the web job document (see web/lib/jobs.mjs). It is not a box table:
-- the box applications table keeps its own columns and is not touched here.

CREATE TABLE jobs_docs (
    web_id TEXT PRIMARY KEY CHECK (length(web_id) > 0),
    body TEXT NOT NULL,
    created_at INTEGER NOT NULL CHECK (typeof(created_at) = 'integer')
);

CREATE INDEX jobs_docs_order ON jobs_docs (created_at, web_id);
