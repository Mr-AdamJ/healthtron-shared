#!/usr/bin/env python3
"""Backup verification helpers for scripts/backup/restore-test.sh.

  verify.py dump-counts                  pg_restore SQL on stdin → "table<TAB>rows" per COPY block
  verify.py stub-users                   post-data SQL on stdin → INSERTs filling the auth.users stub
  verify.py manifest OUT ERRFILE...      compare counts, write OUT/manifest.json, exit 1 on any problem

Counting rows from the dump itself (not just the live database) is what makes
the restore test exact: the live count can drift by a write or two while the
dump runs, but the dump and its restore must agree row for row.
"""
import datetime
import hashlib
import json
import os
import re
import sys

# Tables that must never come back empty. An empty backup of these is a
# broken backup even if it restores cleanly. Each copy lists its own in
# healthtron.config.json: a new one has no meals or workouts yet.
CONFIG = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'healthtron.config.json')
with open(CONFIG, encoding='utf-8') as config_file:
    REQUIRED_NONEMPTY: list[str] = json.load(config_file)['backupMustContain']

# pg_restore errors the scratch database is expected to raise. Keep this EMPTY
# unless an error is understood and harmless; anything else fails the run.
ALLOWED_RESTORE_ERRORS: list[str] = []


def dump_counts() -> None:
    """pg_restore --data-only -f - emits `COPY public.t (...) FROM stdin;`, one
    line per row (COPY text format escapes embedded newlines), then `\\.`."""
    table, n, inside = None, 0, False
    for line in sys.stdin:
        line = line.rstrip('\n')
        if not inside and line.startswith('COPY '):
            table, n, inside = line.split()[1], 0, True
        elif inside and line == '\\.':
            print(f'{table.split(".", 1)[-1].strip(chr(34))}\t{n}')
            inside = False
        elif inside:
            n += 1


def stub_users() -> None:
    """Every `FOREIGN KEY (col) REFERENCES auth.users(id)` in the post-data
    section → an INSERT of that column's distinct values into the stub."""
    sql = sys.stdin.read()
    pat = re.compile(
        r'ALTER TABLE ONLY (\S+)\s+ADD CONSTRAINT \S+ FOREIGN KEY \(([^)]+)\) REFERENCES auth\.users\(id\)')
    seen = set()
    for table, col in pat.findall(sql):
        if (table, col) in seen:
            continue
        seen.add((table, col))
        print(f'insert into auth.users (id) select distinct {col} from {table} '
              f'where {col} is not null on conflict do nothing;')


def read_tsv(path: str) -> dict[str, int]:
    out = {}
    with open(path) as f:
        for line in f:
            if line.strip():
                name, count = line.rstrip('\n').split('\t')
                out[name] = int(count)
    return out


def sha256(path: str) -> str:
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        for chunk in iter(lambda: f.read(1 << 20), b''):
            h.update(chunk)
    return h.hexdigest()


def manifest(out: str, err_files: list[str]) -> None:
    live = read_tsv(os.path.join(out, 'live-counts.tsv'))
    dumped = read_tsv(os.path.join(out, 'dump-counts.tsv'))
    restored = read_tsv(os.path.join(out, 'restored-counts.tsv'))
    with open(os.path.join(out, 'user-ids.txt')) as f:
        user_ids = [l.strip() for l in f if l.strip()]
    problems, warnings = [], []

    if not dumped:
        problems.append('the dump contains no tables')
    for t in sorted(set(dumped) | set(restored)):
        if dumped.get(t) != restored.get(t):
            problems.append(f'{t}: {dumped.get(t)} rows in the dump but {restored.get(t)} after restore')
    for t in sorted(set(live) - set(dumped)):
        problems.append(f'{t}: exists live but is missing from the dump')
    for t in REQUIRED_NONEMPTY:
        if dumped.get(t, 0) == 0:
            problems.append(f'{t}: empty or missing in the dump')
    if not user_ids:
        problems.append('no user_id in the dump — the data belongs to no login')
    for t, n in live.items():
        d = dumped.get(t)
        if d is not None and abs(n - d) > max(5, n // 100):
            warnings.append(f'{t}: {n} live vs {d} dumped (writes during the dump?)')

    errors = []
    for path in err_files:
        with open(path) as f:
            errors += [l.strip() for l in f if 'ERROR:' in l]
    unexpected = [e for e in errors if not any(re.search(p, e) for p in ALLOWED_RESTORE_ERRORS)]
    problems += [f'restore error: {e}' for e in unexpected]

    files = {name: {'bytes': os.path.getsize(os.path.join(out, name)), 'sha256': sha256(os.path.join(out, name))}
             for name in ('public.dump',)}
    with open(os.path.join(out, 'server-version.txt')) as f:
        server_version = f.read().strip()

    doc = {
        'created_at': datetime.datetime.now(datetime.timezone.utc).isoformat(timespec='seconds'),
        'server_version': server_version,
        'restore_verified': not problems,
        'tables': {t: {'live': live.get(t), 'dumped': dumped.get(t), 'restored': restored.get(t)}
                   for t in sorted(set(live) | set(dumped))},
        'user_ids': user_ids,
        'files': files,
        'restore_errors': errors,
        'warnings': warnings,
    }
    with open(os.path.join(out, 'manifest.json'), 'w') as f:
        json.dump(doc, f, indent=1)

    rows = sum(dumped.values())
    print(f'{len(dumped)} tables, {rows} rows dumped; data belongs to {len(user_ids)} user id(s)')
    for w in warnings:
        print(f'::warning::{w}')
    gh_out = os.environ.get('GITHUB_OUTPUT')
    if gh_out:
        with open(gh_out, 'a') as f:
            f.write(f'tables={len(dumped)}\nrows={rows}\n')
    if problems:
        for p in problems:
            print(f'::error::{p}')
        sys.exit(1)
    print('Restore verified: every table came back with exactly the rows that were dumped.')


if __name__ == '__main__':
    cmd = sys.argv[1] if len(sys.argv) > 1 else ''
    if cmd == 'dump-counts':
        dump_counts()
    elif cmd == 'stub-users':
        stub_users()
    elif cmd == 'manifest':
        manifest(sys.argv[2], sys.argv[3:])
    else:
        sys.exit(__doc__)
