"""Anonymous, expiring edit participation for exact hosted Spec bindings."""

from __future__ import annotations

import hashlib
import time
import typing
from contextlib import contextmanager
from typing import Callable, Iterator
from uuid import uuid4

from .spec_service_store import _Database

DEFAULT_TTL_SECONDS = 300
MAX_PARTICIPANT_LABEL_LENGTH = 80
FENCE_PREFIX = "spec-edit-fence:"
FENCE_DIGEST_LENGTH = 24
DEFAULT_PARTICIPANT_KIND = "unknown"
DEFAULT_PARTICIPANT_LABEL = "Active editor"
ENDED_REASON_CLOSED = "closed"
ENDED_REASON_TAKEN_OVER = "taken_over"
VALID_PARTICIPANT_KINDS = frozenset({
    "spec_editor",
    "assistant",
    "circuit_designer",
    "activity",
    "unknown",
})


def _sanitize_kind(kind: str | None) -> str:
    """Normalize participant kind to a documented enum value."""
    if not kind:
        return DEFAULT_PARTICIPANT_KIND
    normalized = kind.strip().lower()
    return normalized if normalized in VALID_PARTICIPANT_KINDS else DEFAULT_PARTICIPANT_KIND


def _sanitize_label(label: str | None, fallback: str = DEFAULT_PARTICIPANT_LABEL) -> str:
    """Normalize human-readable participant labels for safe banner display."""
    if not label:
        return fallback
    compact = " ".join(label.replace("\r", " ").replace("\n", " ").split())
    if not compact:
        return fallback
    return compact[:MAX_PARTICIPANT_LABEL_LENGTH]


def _context_fence(context_id: str) -> str:
    """Return a non-secret optimistic-concurrency fingerprint for an edit context."""
    digest = hashlib.sha256(f"{FENCE_PREFIX}{context_id}".encode("utf-8")).hexdigest()
    return digest[:FENCE_DIGEST_LENGTH]


class EditAccessError(RuntimeError):
    """The requesting application cannot write this Spec."""

    def __init__(self, message: str, *, conflict: bool = False, holder: dict[str, typing.Any] | None = None):
        super().__init__(message)
        self.conflict = conflict
        self.holder = holder


class SpecEditAccess(_Database):
    ttl = DEFAULT_TTL_SECONDS

    def __init__(self, path, *, now: Callable[[], float] = time.time):
        super().__init__(path)
        self.now = now
        with self.connection() as db:
            db.execute(
                "CREATE TABLE IF NOT EXISTS edit_contexts "
                "(document_key TEXT PRIMARY KEY, context_id TEXT UNIQUE NOT NULL)"
            )
            db.execute(
                "CREATE TABLE IF NOT EXISTS edit_participants ("
                "context_id TEXT NOT NULL, participant_id TEXT NOT NULL, expires REAL NOT NULL, "
                "participant_kind TEXT NOT NULL DEFAULT 'unknown', "
                "participant_label TEXT NOT NULL DEFAULT 'Active editor', "
                "acquired_at REAL NOT NULL DEFAULT 0, "
                "last_seen_at REAL NOT NULL DEFAULT 0, "
                "PRIMARY KEY(context_id,participant_id))"
            )
            db.execute(
                "CREATE TABLE IF NOT EXISTS ended_edit_contexts ("
                "context_id TEXT PRIMARY KEY, document_key TEXT NOT NULL, "
                "reason TEXT NOT NULL DEFAULT 'ended', "
                "ended_by_label TEXT)"
            )
            # Upgrade legacy edit-access SQLite files additively so existing deployments keep state.
            self._ensure_columns(db, "edit_participants", {
                "participant_kind": "TEXT NOT NULL DEFAULT 'unknown'",
                "participant_label": "TEXT NOT NULL DEFAULT 'Active editor'",
                "acquired_at": "REAL NOT NULL DEFAULT 0",
                "last_seen_at": "REAL NOT NULL DEFAULT 0",
            })
            self._ensure_columns(db, "ended_edit_contexts", {
                "reason": "TEXT NOT NULL DEFAULT 'ended'",
                "ended_by_label": "TEXT",
            })

    @staticmethod
    def _ensure_columns(db, table: str, definitions: dict[str, str]) -> None:
        existing = {row[1] for row in db.execute(f"PRAGMA table_info({table})").fetchall()}
        for name, ddl in definitions.items():
            if name not in existing:
                db.execute(f"ALTER TABLE {table} ADD COLUMN {name} {ddl}")

    def _current(self, db, key: str):
        db.execute("DELETE FROM edit_participants WHERE expires<=?", (self.now(),))
        db.execute("DELETE FROM edit_contexts WHERE context_id NOT IN (SELECT context_id FROM edit_participants)")
        return db.execute("SELECT context_id FROM edit_contexts WHERE document_key=?", (key,)).fetchone()

    def _holder_for_context(self, db, context_id: str | None) -> dict[str, typing.Any] | None:
        if not context_id:
            return None
        rows = db.execute(
            "SELECT participant_kind, participant_label, acquired_at, last_seen_at, expires "
            "FROM edit_participants WHERE context_id=? ORDER BY acquired_at ASC, participant_label ASC",
            (context_id,),
        ).fetchall()
        if not rows:
            return None
        now = self.now()
        max_expires = max(float(row[4]) for row in rows)
        participants = [
            {
                "kind": str(row[0] or DEFAULT_PARTICIPANT_KIND),
                "label": str(row[1] or DEFAULT_PARTICIPANT_LABEL),
                "acquired_at": float(row[2] or 0.0),
                "last_seen_at": float(row[3] or 0.0),
                "expires_at": float(row[4]),
            }
            for row in rows
        ]
        # Never expose raw context_id or participant_id in public holder metadata.
        return {
            "context_fence": _context_fence(context_id),
            "expires_at": max_expires,
            "seconds_remaining": max(0, int(max_expires - now)),
            "participants": participants,
        }

    def _ended_info(self, db, key: str, context_id: str | None) -> dict[str, typing.Any]:
        if not context_id:
            return {}
        row = db.execute(
            "SELECT reason, ended_by_label FROM ended_edit_contexts WHERE context_id=? AND document_key=?",
            (context_id, key),
        ).fetchone()
        if not row:
            return {}
        info: dict[str, typing.Any] = {"ended_reason": str(row[0] or "ended")}
        if row[1]:
            info["ended_by_label"] = str(row[1])
        return info

    def _read_only_response(self, db, key: str, context_id: str | None, current_context_id: str | None) -> dict[str, typing.Any]:
        payload: dict[str, typing.Any] = {
            "mode": "read_only",
            "holder": self._holder_for_context(db, current_context_id),
        }
        payload.update(self._ended_info(db, key, context_id))
        return payload

    def holder(self, key: str) -> dict[str, typing.Any] | None:
        """Return the current non-secret holder summary without extending any lease."""
        with self.connection() as db:
            current = self._current(db, key)
            return self._holder_for_context(db, current[0] if current else None)

    def acquire(
        self,
        key: str,
        context_id: str | None = None,
        participant_id: str | None = None,
        *,
        participant_kind: str | None = None,
        participant_label: str | None = None,
    ) -> dict[str, typing.Any]:
        participant_id = participant_id or uuid4().hex
        kind = _sanitize_kind(participant_kind)
        label = _sanitize_label(participant_label)
        with self.connection() as db:
            db.execute("BEGIN IMMEDIATE")
            current = self._current(db, key)
            current_id = current[0] if current else None
            if context_id and db.execute("SELECT 1 FROM ended_edit_contexts WHERE context_id=?", (context_id,)).fetchone():
                return self._read_only_response(db, key, context_id, current_id)
            if current_id and current_id != context_id:
                return self._read_only_response(db, key, context_id, current_id)
            # An expired context cannot be revived. Explicit acquire creates a
            # fresh fencing identity, even when the old token was supplied.
            now = self.now()
            context_id = current_id if current_id else uuid4().hex
            expires = now + self.ttl
            db.execute("INSERT OR IGNORE INTO edit_contexts VALUES (?,?)", (key, context_id))
            db.execute(
                "INSERT INTO edit_participants("
                "context_id, participant_id, expires, participant_kind, participant_label, acquired_at, last_seen_at"
                ") VALUES (?,?,?,?,?,?,?) "
                "ON CONFLICT(context_id,participant_id) DO UPDATE SET "
                "expires=excluded.expires, "
                "last_seen_at=excluded.last_seen_at, "
                "participant_kind=CASE WHEN excluded.participant_kind!='unknown' THEN excluded.participant_kind ELSE edit_participants.participant_kind END, "
                "participant_label=CASE WHEN excluded.participant_label!=? THEN excluded.participant_label ELSE edit_participants.participant_label END",
                (context_id, participant_id, expires, kind, label, now, now, DEFAULT_PARTICIPANT_LABEL),
            )
            holder = self._holder_for_context(db, context_id)
            other_count = max(0, len(holder["participants"]) - 1) if holder else 0
            return {
                "mode": "edit",
                "context_id": context_id,
                "participant_id": participant_id,
                "expires_at": expires,
                "holder": holder,
                "other_participants": other_count,
            }

    def status(self, key: str, context_id: str | None, participant_id: str | None) -> dict[str, typing.Any]:
        """Inspect edit access without extending expiry or last-seen timestamps."""
        with self.connection() as db:
            current = self._current(db, key)
            current_id = current[0] if current else None
            row = db.execute(
                "SELECT expires FROM edit_participants WHERE context_id=? AND participant_id=?",
                (context_id, participant_id),
            ).fetchone()
            if not current_id or current_id != context_id or not row:
                return self._read_only_response(db, key, context_id, current_id)
            holder = self._holder_for_context(db, current_id)
            other_count = max(0, len(holder["participants"]) - 1) if holder else 0
            return {
                "mode": "edit",
                "context_id": context_id,
                "participant_id": participant_id,
                "expires_at": float(row[0]),
                "holder": holder,
                "other_participants": other_count,
            }

    def renew(
        self,
        key: str,
        context_id: str,
        participant_id: str,
        *,
        participant_kind: str | None = None,
        participant_label: str | None = None,
    ) -> dict[str, typing.Any]:
        with self.connection() as db:
            db.execute("BEGIN IMMEDIATE")
            current = self._current(db, key)
            row = db.execute(
                "SELECT expires FROM edit_participants WHERE context_id=? AND participant_id=?",
                (context_id, participant_id),
            ).fetchone()
            if not current or current[0] != context_id or not row:
                holder = self._holder_for_context(db, current[0] if current else None)
                raise EditAccessError(
                    "This Spec is read-only. Resume editing, take over editing, or create a copy.",
                    holder=holder,
                )
            now = self.now()
            expires = now + self.ttl
            kind = _sanitize_kind(participant_kind) if participant_kind else None
            label = _sanitize_label(participant_label) if participant_label else None
            db.execute(
                "UPDATE edit_participants SET expires=?, last_seen_at=?, "
                "participant_kind=CASE WHEN ? IS NOT NULL AND ?!='unknown' THEN ? ELSE participant_kind END, "
                "participant_label=CASE WHEN ? IS NOT NULL AND ?!=? THEN ? ELSE participant_label END "
                "WHERE context_id=? AND participant_id=?",
                (expires, now, kind, kind, kind, label, label, DEFAULT_PARTICIPANT_LABEL, label, context_id, participant_id),
            )
            holder = self._holder_for_context(db, context_id)
            other_count = max(0, len(holder["participants"]) - 1) if holder else 0
            return {
                "mode": "edit",
                "context_id": context_id,
                "participant_id": participant_id,
                "expires_at": expires,
                "holder": holder,
                "other_participants": other_count,
            }

    @contextmanager
    def guard(self, key: str, context_id: str | None, participant_id: str | None) -> Iterator[None]:
        # Keep admission and the entire mutation under the same SQLite writer
        # transaction. A successor cannot acquire access during an old save.
        with self.connection() as db:
            db.execute("BEGIN IMMEDIATE")
            current = self._current(db, key)
            row = db.execute(
                "SELECT expires FROM edit_participants WHERE context_id=? AND participant_id=?",
                (context_id, participant_id),
            ).fetchone()
            if not current or current[0] != context_id or not row:
                holder = self._holder_for_context(db, current[0] if current else None)
                raise EditAccessError(
                    "This Spec is read-only. Resume editing, take over editing, or create a copy.",
                    holder=holder,
                )
            now = self.now()
            db.execute(
                "UPDATE edit_participants SET expires=?, last_seen_at=? WHERE context_id=? AND participant_id=?",
                (now + self.ttl, now, context_id, participant_id),
            )
            yield

    def release(self, key: str, context_id: str, participant_id: str) -> dict[str, typing.Any]:
        with self.connection() as db:
            db.execute("BEGIN IMMEDIATE")
            current = self._current(db, key)
            if current and current[0] == context_id:
                db.execute(
                    "DELETE FROM edit_participants WHERE context_id=? AND participant_id=?",
                    (context_id, participant_id),
                )
                current = self._current(db, key)
            return self._read_only_response(db, key, None, current[0] if current else None)

    def end_session(
        self,
        key: str,
        context_id: str,
        participant_id: str,
        *,
        reason: str = ENDED_REASON_CLOSED,
        ended_by_label: str | None = None,
    ) -> dict[str, typing.Any]:
        """Fence every participant; retries cannot revoke a successor context."""
        with self.connection() as db:
            db.execute("BEGIN IMMEDIATE")
            current = self._current(db, key)
            if not current or current[0] != context_id:
                return self._read_only_response(db, key, context_id, current[0] if current else None)
            participant = db.execute(
                "SELECT 1 FROM edit_participants WHERE context_id=? AND participant_id=?",
                (context_id, participant_id),
            ).fetchone()
            if not participant:
                raise EditAccessError(
                    "Valid edit participation is required to close this editing session.",
                    holder=self._holder_for_context(db, current[0]),
                )
            label = _sanitize_label(ended_by_label) if ended_by_label else None
            db.execute(
                "INSERT OR IGNORE INTO ended_edit_contexts(context_id, document_key, reason, ended_by_label) "
                "VALUES (?,?,?,?)",
                (context_id, key, reason, label),
            )
            db.execute("DELETE FROM edit_participants WHERE context_id=?", (context_id,))
            db.execute("DELETE FROM edit_contexts WHERE context_id=?", (context_id,))
            return {"mode": "read_only", "holder": None, "ended_reason": reason, **({"ended_by_label": label} if label else {})}

    def takeover(
        self,
        key: str,
        expected_context_fence: str | None,
        *,
        participant_id: str | None = None,
        participant_kind: str | None = None,
        participant_label: str | None = None,
    ) -> dict[str, typing.Any]:
        """Atomically fence the expected context and start a fresh exclusive session."""
        participant_id = participant_id or uuid4().hex
        kind = _sanitize_kind(participant_kind)
        label = _sanitize_label(participant_label)
        with self.connection() as db:
            db.execute("BEGIN IMMEDIATE")
            current = self._current(db, key)
            current_id = current[0] if current else None
            if current_id is not None:
                actual_fence = _context_fence(current_id)
                if not expected_context_fence or actual_fence != expected_context_fence:
                    raise EditAccessError(
                        "Editing access changed while taking over. Review the current holder and retry.",
                        conflict=True,
                        holder=self._holder_for_context(db, current_id),
                    )
                db.execute(
                    "INSERT OR IGNORE INTO ended_edit_contexts(context_id, document_key, reason, ended_by_label) "
                    "VALUES (?,?,?,?)",
                    (current_id, key, ENDED_REASON_TAKEN_OVER, label),
                )
                db.execute("DELETE FROM edit_participants WHERE context_id=?", (current_id,))
                db.execute("DELETE FROM edit_contexts WHERE context_id=?", (current_id,))
            elif expected_context_fence:
                # Caller expected a specific active holder that already exited; let the UI confirm fresh acquisition.
                raise EditAccessError(
                    "Editing access changed while taking over. The Spec is now free — select Resume editing.",
                    conflict=True,
                    holder=None,
                )
            now = self.now()
            context_id = uuid4().hex
            expires = now + self.ttl
            db.execute("INSERT INTO edit_contexts VALUES (?,?)", (key, context_id))
            db.execute(
                "INSERT INTO edit_participants("
                "context_id, participant_id, expires, participant_kind, participant_label, acquired_at, last_seen_at"
                ") VALUES (?,?,?,?,?,?,?)",
                (context_id, participant_id, expires, kind, label, now, now),
            )
            holder = self._holder_for_context(db, context_id)
            return {
                "mode": "edit",
                "context_id": context_id,
                "participant_id": participant_id,
                "expires_at": expires,
                "holder": holder,
                "other_participants": 0,
            }

