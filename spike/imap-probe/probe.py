#!/usr/bin/env python3
"""Read-only IMAP probe for the InboxRove provider spike.

The probe answers three questions for one account:

1. Does the provider accept TLS and an app password?
2. How long does one bounded metadata pass take?
3. How long does a flag-only reconciliation pass take?

Safety rules for this file:

* It selects INBOX with EXAMINE. EXAMINE is a read-only select.
* It fetches headers with BODY.PEEK. PEEK does not set the \\Seen flag.
* It never sends STORE, COPY, MOVE, APPEND, EXPUNGE or DELETE.
* It never prints the password. It scrubs the password from all output.
* It masks the mailbox address in the report.

Standard library only. Python 3.9 or newer.
"""

from __future__ import annotations

import argparse
import imaplib
import json
import os
import re
import socket
import ssl
import sys
import time
from datetime import datetime, timedelta, timezone

PROVIDERS = {
    "gmail": ("imap.gmail.com", 993),
    "aol": ("imap.aol.com", 993),
    "mailcom": ("imap.mail.com", 993),
}

HEADER_FIELDS = "DATE FROM TO CC SUBJECT MESSAGE-ID"
DEFAULT_CAP = 1000
DEFAULT_BATCH = 100
DEFAULT_TIMEOUT = 30
WINDOW_DAYS = 30

INTERESTING_CAPS = (
    "CONDSTORE",
    "QRESYNC",
    "UIDPLUS",
    "MOVE",
    "IDLE",
    "NAMESPACE",
    "LITERAL+",
    "ENABLE",
    "X-GM-EXT-1",
    "COMPRESS=DEFLATE",
)


class ProbeError(Exception):
    """A handled probe failure."""


def mask_user(user: str) -> str:
    if "@" not in user:
        return user[:1] + "***"
    local, domain = user.split("@", 1)
    return (local[:1] or "*") + "***@" + domain


def load_env_file(path: str) -> dict[str, str]:
    values: dict[str, str] = {}
    if not os.path.isfile(path):
        return values
    with open(path, "r", encoding="utf-8") as handle:
        for raw in handle:
            line = raw.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, _, val = line.partition("=")
            values[key.strip()] = val.strip().strip('"').strip("'")
    return values


def parse_internaldate(value: str) -> datetime | None:
    try:
        return datetime.strptime(value, "%d-%b-%Y %H:%M:%S %z")
    except ValueError:
        return None


def count_fetch_results(data: list) -> tuple[int, int]:
    """Return (message_count, total_size_bytes) from an imaplib FETCH result."""
    count = 0
    size = 0
    for item in data:
        if isinstance(item, tuple) and len(item) == 2:
            count += 1
            head = item[0]
            if isinstance(head, bytes):
                match = re.search(rb"RFC822\.SIZE (\d+)", head)
                if match:
                    size += int(match.group(1))
    return count, size


def collect_meta(data: list) -> dict[str, int]:
    """Count seen/unread flags and gate the received dates to the 30-day window."""
    seen = 0
    unseen = 0
    in_window = 0
    unknown_date = 0
    cutoff = datetime.now(timezone.utc) - timedelta(days=WINDOW_DAYS)

    for item in data:
        if not (isinstance(item, tuple) and len(item) == 2):
            continue
        head = item[0] if isinstance(item[0], bytes) else b""
        flags = re.search(rb"FLAGS \(([^)]*)\)", head)
        if flags:
            if b"\\Seen" in flags.group(1):
                seen += 1
            else:
                unseen += 1
        stamp = re.search(rb'INTERNALDATE "([^"]+)"', head)
        if not stamp:
            unknown_date += 1
            continue
        parsed = parse_internaldate(stamp.group(1).decode("ascii", "replace"))
        if parsed is None:
            unknown_date += 1
        elif parsed >= cutoff:
            in_window += 1

    return {
        "seen": seen,
        "unseen": unseen,
        "in_30_day_window": in_window,
        "unknown_date": unknown_date,
    }


def split_batches(uids: list[bytes], size: int) -> list[str]:
    batches: list[str] = []
    for start in range(0, len(uids), size):
        chunk = uids[start:start + size]
        batches.append(",".join(uid.decode("ascii") for uid in chunk))
    return batches


def probe(provider: str, user: str, password: str, cap: int, batch: int,
          timeout: int) -> dict:
    host, port = PROVIDERS[provider]
    commands: list[str] = []
    report: dict = {
        "provider": provider,
        "host": f"{host}:{port}",
        "user": mask_user(user),
        "started_utc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "cap_requested": cap,
        "batch_size": batch,
        "commands_sent": commands,
        "errors": [],
    }

    context = ssl.create_default_context()
    context.check_hostname = True
    context.verify_mode = ssl.CERT_REQUIRED

    imap = None
    try:
        imap = imaplib.IMAP4_SSL(host, port, ssl_context=context, timeout=timeout)
        report["tls_verified"] = True
        report["greeting"] = getattr(imap, "welcome", b"").decode("utf-8", "replace")

        capabilities = set(imap.capabilities or [])
        commands.append("CAPABILITY")
        report["capabilities_before_login"] = sorted(capabilities)

        try:
            commands.append("LOGIN <redacted>")
            imap.login(user, password)
            report["login"] = "accepted"
        except imaplib.IMAP4.error as exc:
            report["login"] = "refused"
            report["errors"].append(scrub(str(exc), password))
            raise ProbeError("login refused")

        # Many servers advertise more capabilities only after authentication.
        commands.append("CAPABILITY  # after login")
        after = set()
        try:
            status, data = imap.capability()
            for item in data or []:
                if isinstance(item, bytes):
                    after.update(item.decode("ascii", "replace").upper().split())
        except imaplib.IMAP4.error as exc:
            report["errors"].append("post-login CAPABILITY failed: "
                                    + scrub(str(exc), password))
        report["capabilities"] = sorted(after or capabilities)
        effective = after or capabilities
        for name in INTERESTING_CAPS:
            key = name.lower().replace("=", "_").replace("+", "_")
            report[f"cap_{key}"] = name in effective

        commands.append('EXAMINE "INBOX"  # read-only')
        started = time.perf_counter()
        status, data = imap.select("INBOX", readonly=True)
        select_ms = int((time.perf_counter() - started) * 1000)
        if status != "OK":
            raise ProbeError(f"EXAMINE failed: {status}")
        report["select_mode"] = "EXAMINE (read-only)"
        report["select_ms"] = select_ms
        report["inbox_message_count"] = int(data[0]) if data and data[0] else 0
        report["uidvalidity"] = first_response(imap, "UIDVALIDITY")
        report["uidnext"] = first_response(imap, "UIDNEXT")
        report["namespace"] = summarize_namespace(imap)

        commands.append("UID SEARCH ALL")
        started = time.perf_counter()
        status, data = imap.uid("SEARCH", None, "ALL")
        report["search_ms"] = int((time.perf_counter() - started) * 1000)
        if status != "OK":
            raise ProbeError(f"UID SEARCH failed: {status}")
        all_uids = (data[0] or b"").split() if data and data[0] else []
        report["total_uids"] = len(all_uids)

        window_uids = all_uids[-cap:] if cap > 0 else all_uids
        report["window_uids"] = len(window_uids)
        report["window_truncated"] = len(window_uids) < len(all_uids)

        fetch_item = (
            f"(UID FLAGS INTERNALDATE RFC822.SIZE "
            f"BODY.PEEK[HEADER.FIELDS ({HEADER_FIELDS})])"
        )
        commands.append(f"UID FETCH <{len(window_uids)} uids> {fetch_item}")

        started = time.perf_counter()
        fetched = 0
        total_bytes = 0
        meta = {"seen": 0, "unseen": 0, "in_30_day_window": 0, "unknown_date": 0}
        for group in split_batches(window_uids, batch):
            status, data = imap.uid("FETCH", group, fetch_item)
            if status != "OK":
                raise ProbeError(f"UID FETCH failed: {status}")
            got, size = count_fetch_results(data)
            part = collect_meta(data)
            fetched += got
            total_bytes += size
            for key in meta:
                meta[key] += part[key]
        pass1_ms = int((time.perf_counter() - started) * 1000)

        report["pass1_fetch_headers_ms"] = pass1_ms
        report["pass1_messages"] = fetched
        report["pass1_bytes"] = total_bytes
        report["pass1_ms_per_message"] = round(pass1_ms / fetched, 1) if fetched else None
        report.update(meta)

        commands.append(f"UID FETCH <{len(window_uids)} uids> (UID FLAGS)")
        started = time.perf_counter()
        flag_count = 0
        for group in split_batches(window_uids, batch):
            status, data = imap.uid("FETCH", group, "(UID FLAGS)")
            if status != "OK":
                raise ProbeError(f"UID FETCH flags failed: {status}")
            got, _ = count_fetch_results(data)
            flag_count += got
        pass2_ms = int((time.perf_counter() - started) * 1000)
        report["pass2_fetch_flags_ms"] = pass2_ms
        report["pass2_messages"] = flag_count
        report["pass2_ms_per_message"] = (
            round(pass2_ms / flag_count, 1) if flag_count else None
        )

        commands.append('CLOSE  # no EXPUNGE, because EXAMINE was used')
        imap.close()

    except ProbeError as exc:
        report["errors"].append(str(exc))
    except imaplib.IMAP4.error as exc:
        report["errors"].append(scrub(str(exc), password))
    except (socket.timeout, TimeoutError):
        report["errors"].append(f"socket timeout after {timeout}s")
    except ssl.SSLError as exc:
        report["errors"].append(f"TLS error: {exc}")
    except socket.gaierror as exc:
        report["errors"].append(f"DNS error: {exc}")
    except OSError as exc:
        report["errors"].append(f"connection error: {exc}")
    finally:
        if imap is not None:
            try:
                imap.logout()
            except Exception:
                pass

    report["finished_utc"] = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    report["ok"] = not report["errors"] and report.get("pass1_messages", 0) > 0
    return report


def scrub(text: str, secret: str) -> str:
    if secret and secret in text:
        return text.replace(secret, "<redacted>")
    return text


def first_response(imap: imaplib.IMAP4, name: str):
    try:
        value = imap.response(name.upper())
    except Exception:
        return None
    if not value or not value[1]:
        return None
    raw = value[1][0]
    if isinstance(raw, bytes):
        raw = raw.decode("ascii", "replace")
    return raw


def summarize_namespace(imap: imaplib.IMAP4) -> str | None:
    try:
        status, data = imap.namespace()
    except Exception:
        return None
    if status != "OK" or not data:
        return None
    text = data[0]
    if isinstance(text, bytes):
        text = text.decode("utf-8", "replace")
    return str(text)[:200]


def print_report(report: dict, out_path: str | None) -> None:
    lines = ["INBOXROVE IMAP PROBE"]
    tail = ("errors", "ok")
    for key, value in report.items():
        if key == "commands_sent" or key in tail:
            continue
        if isinstance(value, list):
            value = ", ".join(str(item) for item in value) or "none"
        lines.append(f"{key}: {value}")
    lines.append("commands_sent:")
    for index, command in enumerate(report.get("commands_sent", []), start=1):
        lines.append(f"  {index}. {command}")
    for key in tail:
        if key in report:
            value = report[key]
            if isinstance(value, list):
                value = ", ".join(str(item) for item in value) or "none"
            lines.append(f"{key}: {value}")
    text = "\n".join(lines)

    print(text)
    if out_path:
        os.makedirs(os.path.dirname(out_path) or ".", exist_ok=True)
        with open(out_path, "w", encoding="utf-8") as handle:
            handle.write(text + "\n")
        print(f"\nreport written to {out_path}")
        json_path = os.path.splitext(out_path)[0] + ".json"
        with open(json_path, "w", encoding="utf-8") as handle:
            json.dump(report, handle, indent=2, default=str)
        print(f"json written to {json_path}")


def main(argv: list[str]) -> int:
    here = os.path.dirname(os.path.abspath(__file__))
    parser = argparse.ArgumentParser(
        description="Read-only IMAP metadata probe. It never changes the mailbox."
    )
    parser.add_argument(
        "--provider",
        choices=sorted(PROVIDERS),
        help="provider preset: gmail, aol or mailcom",
    )
    parser.add_argument("--env", default=os.path.join(here, ".env"),
                        help="path to the .env file (default: next to this script)")
    parser.add_argument("--user", help="mailbox address (or IMAP_USER)")
    parser.add_argument("--password", help="app password (or IMAP_PASSWORD)")
    parser.add_argument("--cap", type=int, default=DEFAULT_CAP,
                        help=f"message window size (default {DEFAULT_CAP})")
    parser.add_argument("--batch", type=int, default=DEFAULT_BATCH,
                        help=f"uid batch size (default {DEFAULT_BATCH})")
    parser.add_argument("--timeout", type=int, default=DEFAULT_TIMEOUT,
                        help=f"socket timeout in seconds (default {DEFAULT_TIMEOUT})")
    parser.add_argument("--out", help="write the report to this file (.txt and .json)")
    args = parser.parse_args(argv)

    env = load_env_file(args.env)
    provider = (args.provider or env.get("IMAP_PROVIDER") or "").strip().lower()
    user = (args.user or env.get("IMAP_USER") or "").strip()
    password = args.password or env.get("IMAP_PASSWORD") or ""

    provider = {"mail.com": "mailcom", "mail_com": "mailcom"}.get(provider, provider)

    missing = [
        name for name, value in
        (("provider", provider), ("user", user), ("password", password))
        if not value
    ]
    if missing:
        print(f"missing required input: {', '.join(missing)}", file=sys.stderr)
        print(f"use {args.env} or the matching -- flags", file=sys.stderr)
        return 2
    if provider not in PROVIDERS:
        print(f"unknown provider '{provider}'. choose one of: "
              f"{', '.join(sorted(PROVIDERS))}", file=sys.stderr)
        return 2

    report = probe(provider, user, password, args.cap, args.batch, args.timeout)
    print_report(report, args.out)
    if report["errors"]:
        print("\nprobe finished with errors", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
