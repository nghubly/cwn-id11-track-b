-- 001_init.sql · ShopSnap schema (DESIGN §2 ER · §6.2 · §6.3)
-- Safe to re-run: IF NOT EXISTS / CREATE OR REPLACE / ON CONFLICT DO NOTHING
-- gen_random_uuid() is built into PostgreSQL 13+ (no extension needed)

CREATE TABLE IF NOT EXISTS users (
    id             serial PRIMARY KEY,
    username       text NOT NULL UNIQUE,
    password_hash  text NOT NULL,                       -- scrypt$N$r$p$salt_b64$hash_b64 (node:crypto)
    role           text NOT NULL CHECK (role IN ('submitter','reviewer','admin')),
    unit           text CHECK (unit IN ('U1','U2')),    -- NULL = all units / none
    created_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS batches (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id     int NOT NULL REFERENCES users(id),
    urgent      boolean NOT NULL DEFAULT false,
    created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS items (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    recv_no          bigserial NOT NULL UNIQUE,          -- receive order (insert rows in file order)
    batch_id         uuid NOT NULL REFERENCES batches(id) ON DELETE CASCADE,
    unit             text NOT NULL,
    urgent           boolean NOT NULL DEFAULT false,
    item_name        text NOT NULL,                      -- original file name
    file_path        text NOT NULL,
    file_bytes       int  NOT NULL DEFAULT 0,
    width            int,                                -- from file header (FR-02)
    height           int,
    status           text NOT NULL DEFAULT 'QUEUED'
                     CHECK (status IN ('QUEUED','PROCESSING','OK','WARN','ALERT','INVALID','ERROR')),
    original_status  text
                     CHECK (original_status IN ('OK','WARN','ALERT','INVALID','ERROR')),
    seq              bigint,                             -- set on first pick only
    attempts         int NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 3),
    category         text,
    gender           text,
    colour           text,
    conf_pct         int CHECK (conf_pct BETWEEN 0 AND 100),
    desc_len         int,
    description      text,
    raw              jsonb,                              -- {text, logprobs, completion_tokens}
    upstream         text,                               -- last X-Upstream
    request_id       text,                               -- last X-Request-Id
    error            text,
    created_at       timestamptz NOT NULL DEFAULT now(),
    picked_at        timestamptz,
    finished_at      timestamptz
);

CREATE TABLE IF NOT EXISTS attempts (
    id           bigserial PRIMARY KEY,
    item_id      uuid NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    attempt_no   int  NOT NULL CHECK (attempt_no BETWEEN 1 AND 3),
    upstream     text,
    request_id   text,
    http_status  int,                                    -- NULL = no response from this upstream
    latency_ms   int,
    ok           boolean NOT NULL DEFAULT false,
    error        text,
    started_at   timestamptz NOT NULL DEFAULT now()
);

-- append-only history of reviewer corrections (G8 · NFR-06)
CREATE TABLE IF NOT EXISTS overrides (
    id           bigserial PRIMARY KEY,
    item_id      uuid NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    reviewer_id  int  NOT NULL REFERENCES users(id),
    old_status   text NOT NULL,
    new_status   text NOT NULL CHECK (new_status IN ('OK','WARN','ALERT','INVALID')),
    reason       text NOT NULL,
    created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS dispatch_state (
    id             int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    paused         boolean NOT NULL DEFAULT false,
    urgent_streak  int NOT NULL DEFAULT 0
);
INSERT INTO dispatch_state (id, paused, urgent_streak) VALUES (1, false, 0)
ON CONFLICT (id) DO NOTHING;

-- ---------- indexes (DESIGN §2) ----------
CREATE INDEX IF NOT EXISTS items_pending_idx      ON items (urgent, recv_no)
    WHERE status IN ('QUEUED','PROCESSING');          -- picking + G6 pending count
CREATE INDEX IF NOT EXISTS items_seq_idx          ON items (seq);          -- MAX(seq)
CREATE INDEX IF NOT EXISTS items_unit_created_idx ON items (unit, created_at); -- /results · report
CREATE INDEX IF NOT EXISTS items_batch_idx        ON items (batch_id);
CREATE INDEX IF NOT EXISTS attempts_upstream_idx  ON attempts (upstream, started_at); -- /telemetry
CREATE INDEX IF NOT EXISTS attempts_item_idx      ON attempts (item_id);
CREATE INDEX IF NOT EXISTS overrides_item_idx     ON overrides (item_id);

-- ---------- G4 · pick_next (DESIGN §6.3) ----------
-- SELECT * FROM pick_next(:max_streak)  → 0 rows (paused / nothing queued) or 1 items row
-- already updated to PROCESSING with picked_at and seq (seq kept if set before).
CREATE OR REPLACE FUNCTION pick_next(max_streak int)
RETURNS SETOF items
LANGUAGE plpgsql
AS $$
DECLARE
    st       record;
    pick_id  uuid;
    pick_urg boolean;
    r        items%ROWTYPE;
BEGIN
    -- 1) serialize all pickers (and G6 submitters) on the single dispatch_state row
    SELECT paused, urgent_streak INTO st FROM dispatch_state WHERE id = 1 FOR UPDATE;
    IF NOT FOUND OR st.paused THEN
        RETURN;                                        -- empty result → worker waits
    END IF;

    -- 2) urgent first while streak below the cap
    IF st.urgent_streak < max_streak THEN
        SELECT i.id, i.urgent INTO pick_id, pick_urg FROM items i
         WHERE i.urgent AND i.status = 'QUEUED'
         ORDER BY i.recv_no LIMIT 1 FOR UPDATE SKIP LOCKED;
    END IF;

    -- 3) streak full or no urgent → normal
    IF pick_id IS NULL THEN
        SELECT i.id, i.urgent INTO pick_id, pick_urg FROM items i
         WHERE NOT i.urgent AND i.status = 'QUEUED'
         ORDER BY i.recv_no LIMIT 1 FOR UPDATE SKIP LOCKED;
    END IF;

    -- 4) streak full but no normal waiting → urgent may continue
    IF pick_id IS NULL AND st.urgent_streak >= max_streak THEN
        SELECT i.id, i.urgent INTO pick_id, pick_urg FROM items i
         WHERE i.urgent AND i.status = 'QUEUED'
         ORDER BY i.recv_no LIMIT 1 FOR UPDATE SKIP LOCKED;
    END IF;

    IF pick_id IS NULL THEN
        RETURN;
    END IF;

    UPDATE items
       SET status    = 'PROCESSING',
           picked_at = now(),
           seq       = COALESCE(seq, (SELECT COALESCE(MAX(seq), 0) + 1 FROM items))
     WHERE id = pick_id
    RETURNING * INTO r;

    UPDATE dispatch_state
       SET urgent_streak = CASE WHEN pick_urg THEN urgent_streak + 1 ELSE 0 END
     WHERE id = 1;

    RETURN NEXT r;
END;
$$;
