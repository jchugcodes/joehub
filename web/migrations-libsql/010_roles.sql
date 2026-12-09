-- BR: ingest access by role. A token is made for a role and carries a display name. 001 through 009 are unchanged.
-- principals is a box table and keeps its columns, so the role lives beside it. A principal made before this has no
-- row here, and the app maps Cato and Archer to their roles. A role of '' means the token was revoked.

CREATE TABLE principal_roles (
    principal_id TEXT PRIMARY KEY CHECK (length(principal_id) = 36) REFERENCES principals(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
    role TEXT NOT NULL,
    display_name TEXT NOT NULL CHECK (length(display_name) > 0)
);
