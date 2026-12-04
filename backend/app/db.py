"""Supabase (PostgREST) client: the system of record when it is reachable.

The platform never depends on it to answer a request: the API serves from memory and writes
through. `status` tells the UI which of these states it is in:
  connected       schema installed, reads and writes work
  schema_missing  project reachable, but supabase/schema.sql has not been run
  unreachable     network, credentials or Supabase itself failing
  disabled        no SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY configured
"""

from __future__ import annotations

import time
from datetime import datetime, timezone

import httpx

from .logs import log_event

PAGE = 1000  # Supabase caps a response at 1000 rows by default
CHUNK = 500
RETRIES = (0.3, 0.9)  # waits between the three attempts of one call


class DbError(Exception):
    pass


class Supabase:
    def __init__(self, url: str | None, service_key: str | None):
        self.enabled = bool(url and service_key)
        self.status = "disabled" if not self.enabled else "unknown"
        self.detail = "SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY is not set" if not self.enabled else ""
        self.checked_at: str | None = None
        self.last_error: str | None = None
        self.client = (
            httpx.Client(
                base_url=url.rstrip("/") + "/rest/v1",
                headers={"apikey": service_key, "Authorization": f"Bearer {service_key}", "Content-Type": "application/json"},
                timeout=httpx.Timeout(8.0, connect=3.0),
            )
            if self.enabled
            else None
        )

    @property
    def usable(self) -> bool:
        return self.status == "connected"

    def _request(self, method: str, path: str, **kw) -> httpx.Response:
        last: Exception | None = None
        for attempt, wait in enumerate((*RETRIES, None)):
            try:
                r = self.client.request(method, path, **kw)
                if r.status_code < 500:
                    return r
                last = DbError(f"HTTP {r.status_code}: {r.text[:200]}")
            except httpx.HTTPError as e:
                last = e
            if wait is not None:
                time.sleep(wait)
            log_event("db.retry", level="warning", method=method, path=path.split("?")[0], attempt=attempt + 1, error=str(last)[:200])
        raise DbError(str(last))

    def check(self) -> str:
        """Probe the project and update `status`. Never raises."""
        if not self.enabled:
            return self.status
        before = self.status
        try:
            r = self._request("GET", "/ingest_batches?select=batch_id&limit=1")
            if r.status_code == 200:
                self.status, self.detail = "connected", "schema installed; reads and writes work"
            elif r.status_code == 404 and "PGRST205" in r.text:
                self.status, self.detail = "schema_missing", "run supabase/schema.sql once in the Supabase SQL editor"
            elif r.status_code in (401, 403) and "42501" in r.text:
                self.status, self.detail = "schema_missing", "tables exist but the service role has no privileges: run the latest supabase/schema.sql again"
            elif r.status_code in (401, 403):
                self.status, self.detail = "unreachable", f"credentials rejected (HTTP {r.status_code})"
            else:
                self.status, self.detail = "unreachable", f"unexpected HTTP {r.status_code}"
        except DbError as e:
            self.status, self.detail = "unreachable", str(e)[:200]
        self.checked_at = datetime.now(timezone.utc).isoformat(timespec="seconds")
        if self.status != before:
            log_event("db.status", level="info" if self.usable else "warning", status=self.status, detail=self.detail)
        return self.status

    def _ok(self, r: httpx.Response, what: str) -> httpx.Response:
        if r.status_code >= 300:
            raise DbError(f"{what}: HTTP {r.status_code}: {r.text[:300]}")
        return r

    def select_all(self, table: str, order: str | None = None) -> list[dict]:
        rows: list[dict] = []
        while True:
            q = f"/{table}?select=*&limit={PAGE}&offset={len(rows)}" + (f"&order={order}" if order else "")
            page = self._ok(self._request("GET", q), f"select {table}").json()
            rows.extend(page)
            if len(page) < PAGE:
                return rows

    def count(self, table: str) -> int:
        r = self._ok(self._request("HEAD", f"/{table}?select=*", headers={"Prefer": "count=exact"}), f"count {table}")
        return int(r.headers.get("content-range", "*/0").split("/")[-1] or 0)

    def upsert(self, table: str, rows: list[dict], on_conflict: tuple[str, ...]) -> None:
        self._write(table, rows, f"?on_conflict={','.join(on_conflict)}", "resolution=merge-duplicates,return=minimal")

    def insert(self, table: str, rows: list[dict]) -> None:
        self._write(table, rows, "", "return=minimal")

    def insert_ignore(self, table: str, rows: list[dict], on_conflict: tuple[str, ...]) -> None:
        """Insert, skipping rows that already exist under this unique key (safe to retry)."""
        self._write(table, rows, f"?on_conflict={','.join(on_conflict)}", "resolution=ignore-duplicates,return=minimal")

    def _write(self, table: str, rows: list[dict], query: str, prefer: str) -> None:
        if not rows:
            return
        # PostgREST bulk writes need every object to carry the same keys
        keys = sorted({k for r in rows for k in r})
        for i in range(0, len(rows), CHUNK):
            body = [{k: r.get(k) for k in keys} for r in rows[i : i + CHUNK]]
            self._ok(self._request("POST", f"/{table}{query}", json=body, headers={"Prefer": prefer}), f"write {table}")

    def rpc(self, name: str) -> None:
        self._ok(self._request("POST", f"/rpc/{name}", json={}), f"rpc {name}")
