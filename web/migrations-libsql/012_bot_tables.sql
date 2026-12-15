-- NR: five tables moved off Notion for the bots to read and write (role "records"). 001 through 011 are unchanged.
-- Every row has a text id, created_at and updated_at in epoch ms, and updated_by (the token's display name, or Joe).
-- Money is integer cents. Dates are YYYY-MM-DD text. Notion select fields stay free text. web/lib/records.mjs checks
-- each field before it gets here; the CHECKs below are the backstop.

CREATE TABLE open_loops (
    id TEXT PRIMARY KEY CHECK (length(id) > 0),
    item TEXT NOT NULL CHECK (length(item) > 0),
    status TEXT,
    type TEXT,
    bot TEXT,
    priority TEXT,
    due TEXT CHECK (due IS NULL OR length(due) = 10),
    notes TEXT,
    created_at INTEGER NOT NULL CHECK (typeof(created_at) = 'integer'),
    updated_at INTEGER NOT NULL CHECK (typeof(updated_at) = 'integer'),
    updated_by TEXT NOT NULL
);

CREATE TABLE sell_items (
    id TEXT PRIMARY KEY CHECK (length(id) > 0),
    item TEXT NOT NULL CHECK (length(item) > 0),
    category TEXT,
    status TEXT,
    platform TEXT,
    asking_cents INTEGER CHECK (asking_cents IS NULL OR (typeof(asking_cents) = 'integer' AND asking_cents >= 0)),
    floor_cents INTEGER CHECK (floor_cents IS NULL OR (typeof(floor_cents) = 'integer' AND floor_cents >= 0)),
    listing_link TEXT,
    sold_date TEXT CHECK (sold_date IS NULL OR length(sold_date) = 10),
    sold_cents INTEGER CHECK (sold_cents IS NULL OR (typeof(sold_cents) = 'integer' AND sold_cents >= 0)),
    notes TEXT,
    created_at INTEGER NOT NULL CHECK (typeof(created_at) = 'integer'),
    updated_at INTEGER NOT NULL CHECK (typeof(updated_at) = 'integer'),
    updated_by TEXT NOT NULL
);

CREATE TABLE dream_items (
    id TEXT PRIMARY KEY CHECK (length(id) > 0),
    item TEXT NOT NULL CHECK (length(item) > 0),
    group_name TEXT,
    status TEXT,
    est_cost_cents INTEGER CHECK (est_cost_cents IS NULL OR (typeof(est_cost_cents) = 'integer' AND est_cost_cents >= 0)),
    est_range TEXT,
    notes TEXT,
    created_at INTEGER NOT NULL CHECK (typeof(created_at) = 'integer'),
    updated_at INTEGER NOT NULL CHECK (typeof(updated_at) = 'integer'),
    updated_by TEXT NOT NULL
);

CREATE TABLE ideas (
    id TEXT PRIMARY KEY CHECK (length(id) > 0),
    idea TEXT NOT NULL CHECK (length(idea) > 0),
    category TEXT,
    status TEXT,
    summary TEXT,
    open_questions TEXT,
    verdict TEXT,
    added TEXT CHECK (added IS NULL OR length(added) = 10),
    created_at INTEGER NOT NULL CHECK (typeof(created_at) = 'integer'),
    updated_at INTEGER NOT NULL CHECK (typeof(updated_at) = 'integer'),
    updated_by TEXT NOT NULL
);

-- Ledger's monthly and yearly limits. parent names another row's category (Notion has a two-level tree).
-- Not wired into Spending, which keeps its own weekly caps.
CREATE TABLE budget_limits (
    id TEXT PRIMARY KEY CHECK (length(id) > 0),
    category TEXT NOT NULL UNIQUE CHECK (length(category) > 0),
    group_name TEXT,
    parent TEXT,
    monthly_limit_cents INTEGER CHECK (monthly_limit_cents IS NULL OR (typeof(monthly_limit_cents) = 'integer' AND monthly_limit_cents >= 0)),
    yearly_limit_cents INTEGER CHECK (yearly_limit_cents IS NULL OR (typeof(yearly_limit_cents) = 'integer' AND yearly_limit_cents >= 0)),
    weekly_cap_cents INTEGER CHECK (weekly_cap_cents IS NULL OR (typeof(weekly_cap_cents) = 'integer' AND weekly_cap_cents >= 0)),
    notes TEXT,
    created_at INTEGER NOT NULL CHECK (typeof(created_at) = 'integer'),
    updated_at INTEGER NOT NULL CHECK (typeof(updated_at) = 'integer'),
    updated_by TEXT NOT NULL
);
