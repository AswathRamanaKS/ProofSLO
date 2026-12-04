"""SQLite storage. Plain SQL, one connection per call."""
import json
import sqlite3
from contextlib import contextmanager

from . import config

SCHEMA = """
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);

CREATE TABLE IF NOT EXISTS terms (
    id INTEGER PRIMARY KEY,
    contract_text TEXT,
    rules_json TEXT,
    baseline_json TEXT,
    terms_hash TEXT,
    locked_at TEXT
);

CREATE TABLE IF NOT EXISTS buyers (
    id INTEGER PRIMARY KEY,
    email TEXT,
    requested_lane TEXT,
    stripe_customer_id TEXT,
    stripe_subscription_id TEXT,
    status TEXT
);

CREATE TABLE IF NOT EXISTS provider_records (
    rowid INTEGER PRIMARY KEY,
    request_id TEXT, attempt INTEGER,
    received_ms INTEGER, first_token_ms INTEGER,
    model TEXT, prompt_tokens INTEGER, cached INTEGER, rate_limited INTEGER,
    batch_id TEXT, output_ok INTEGER DEFAULT 1
);

CREATE TABLE IF NOT EXISTS buyer_records (
    rowid INTEGER PRIMARY KEY,
    request_id TEXT, attempt INTEGER,
    sent_ms INTEGER, first_token_ms INTEGER,
    batch_id TEXT, output_ok INTEGER DEFAULT 1
);

CREATE TABLE IF NOT EXISTS probe_samples (
    rowid INTEGER PRIMARY KEY,
    ts_ms INTEGER, region TEXT, ttft_ms INTEGER, batch_id TEXT
);

CREATE TABLE IF NOT EXISTS decisions (
    request_id TEXT PRIMARY KEY,
    attempt INTEGER,
    batch_id TEXT,
    model TEXT, prompt_tokens INTEGER, cached INTEGER,
    expected_ms INTEGER,
    provider_ttft INTEGER, buyer_ttft INTEGER, probe_ttft INTEGER, network_ms INTEGER,
    requested_lane TEXT, delivered_lane TEXT, billed_lane TEXT,
    decision TEXT, reason TEXT,
    settlement_id TEXT,
    invoice_id TEXT
);

CREATE TABLE IF NOT EXISTS reconciliation (
    batch_id TEXT PRIMARY KEY,
    summary_json TEXT
);

CREATE TABLE IF NOT EXISTS settlements (
    id TEXT PRIMARY KEY,
    created_at TEXT,
    lane_counts_json TEXT
);

CREATE TABLE IF NOT EXISTS stripe_events (
    id TEXT PRIMARY KEY,
    type TEXT,
    received_at TEXT,
    summary TEXT
);

CREATE TABLE IF NOT EXISTS corrections (
    id INTEGER PRIMARY KEY,
    request_id TEXT,
    invoice_id TEXT,
    credit_note_id TEXT,
    amount_cents REAL,
    reason TEXT,
    created_at TEXT
);
"""


@contextmanager
def connect():
    conn = sqlite3.connect(config.DB_PATH)
    conn.row_factory = sqlite3.Row
    try:
        yield conn
        conn.commit()
    finally:
        conn.close()


def init():
    with connect() as conn:
        conn.executescript(SCHEMA)
        # databases created before the correctness check get the new column
        for table in ("provider_records", "buyer_records"):
            cols = [r[1] for r in conn.execute(f"PRAGMA table_info({table})")]
            if "output_ok" not in cols:
                conn.execute(f"ALTER TABLE {table} ADD COLUMN output_ok INTEGER DEFAULT 1")


def reset_demo_data():
    """Clear traffic, decisions and buyers. Keeps Stripe product/meter ids."""
    with connect() as conn:
        for table in (
            "terms", "buyers", "provider_records", "buyer_records", "probe_samples",
            "decisions", "reconciliation", "settlements", "stripe_events", "corrections",
        ):
            conn.execute(f"DELETE FROM {table}")
        conn.execute("DELETE FROM settings WHERE key NOT LIKE 'stripe_%'")


def get_setting(key, default=None):
    with connect() as conn:
        row = conn.execute("SELECT value FROM settings WHERE key = ?", (key,)).fetchone()
    return json.loads(row["value"]) if row else default


def set_setting(key, value):
    with connect() as conn:
        conn.execute(
            "INSERT INTO settings (key, value) VALUES (?, ?) "
            "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            (key, json.dumps(value)),
        )


def rows(sql, params=()):
    with connect() as conn:
        return [dict(r) for r in conn.execute(sql, params).fetchall()]


def one(sql, params=()):
    result = rows(sql, params)
    return result[0] if result else None


def execute(sql, params=()):
    with connect() as conn:
        cur = conn.execute(sql, params)
        return cur.lastrowid


def execute_many(sql, seq):
    with connect() as conn:
        conn.executemany(sql, seq)
