#!/usr/bin/env python3
"""Print only the part of a project doc you need, instead of reading the whole file.

Usage:
  docs.py D1                     one decision row from ARCHITECTURE.md
  docs.py D1 D4 D7               several, in the order given
  docs.py D1-D5                  a range
  docs.py TRACKER 6              a section by number (§6 works too), with its subsections
  docs.py ARCHITECTURE 1 2       several sections of one doc
  docs.py TRACKER Changelog --tail 5   a section by title; --tail keeps the last N table rows
  docs.py --rev origin/main D3   read from a git ref instead of the working tree (no checkout)
  docs.py progress               tickets done per plan, from every plans/*-tickets/README.md
  docs.py progress --plan auth   one plan's tickets: ✓ done, ◐ in progress or review, ✗ blocked, ○ to do
  docs.py progress --json        the roadmap, every plan's tickets (with a ready flag), open PRs and warnings, as JSON
  docs.py brief <ticket path>    a reviewer's brief: the ticket, its D-rows, and the UI.md / UX.md parts it names

progress (not --plan) ends with every open PR in the current repo, read with gh (DOCS_REPO=owner/name overrides
the repo). If gh is missing, signed out or offline it says so and warns; it never fails the command.
DOCS_GH overrides the gh path (tests).

Options: --docs <dir> (default: the repo's docs/, or "docs" inside --rev), --rev <ref>, --tail <n>.
Doc names are file names without .md, any case (ARCHITECTURE, TRACKER, UX, UI, REQUIREMENTS, DATA...).
Exits 1 with a message naming what it couldn't find.
"""
import argparse, datetime, json, os, re, subprocess, sys

DROW = re.compile(r'^\| D(\d+) \|')          # matches decision-row/scripts/record_decision.py
DID = re.compile(r'^D(\d+)(?:-D?(\d+))?$', re.I)
HEADING = re.compile(r'^(#{1,6}) +(.*?)\s*$')
STATUS = re.compile(r'^(to do|in progress|in review|blocked|done)\b\s*(?:\((.*)\))?', re.I)
MARKS = {'done': ('✓', 32), 'in progress': ('◐', 33), 'in review': ('◐', 33), 'blocked': ('✗', 31), 'to do': ('○', 0)}
COMMIT_TAG = re.compile(r'^Commit tag:\s*`?([\w-]+)`?', re.M | re.I)
BLOCKERS = re.compile(r'(\d+)\s*(?:to|–|-)\s*(\d+)|(\d+)')
WIDTH = 24


def load(docs, rev, name):
    fname = name if name.lower().endswith('.md') else name.upper() + '.md'
    path = os.path.normpath(os.path.join(docs, fname))
    if rev:
        r = subprocess.run(['git', 'show', f'{rev}:{path}'], capture_output=True, text=True)
        if r.returncode:
            sys.exit(f'docs.py: no doc "{name}" at {rev}:{path}')
        return r.stdout
    try:
        with open(path, encoding='utf-8') as f:
            return f.read()
    except OSError:
        sys.exit(f'docs.py: no doc "{name}" at {path}')


def drows(text, ids):
    rows = {int(m.group(1)): l for l in text.split('\n') if (m := DROW.match(l))}
    out, missing = [], []
    for i in ids:
        (out if i in rows else missing).append(rows.get(i, f'D{i}'))
    if missing:
        sys.exit('docs.py: no decision row ' + ', '.join(missing))
    return '\n'.join(out)


def heading_key(title):
    first = title.split(' ', 1)[0].rstrip('.')
    return first.lower() if re.match(r'^\d+(\.\d+)*[a-z]?$', first, re.I) else None


def section(text, query, tail=None):
    found = find_section(text, query, tail)
    if found is None:
        sys.exit(f'docs.py: no heading "{query}"')
    return found


def find_section(text, query, tail=None):
    q = query.lstrip('§').rstrip('.').strip().lower()
    lines = text.split('\n')
    start = level = None
    for i, l in enumerate(lines):
        m = HEADING.match(l)
        if not m:
            continue
        title = m.group(2)
        key = heading_key(title)
        bare = title.split(' ', 1)[1] if key and ' ' in title else title
        if q in (key, title.lower(), bare.lower()):
            start, level = i, len(m.group(1))
            break
    if start is None:
        return None
    end = len(lines)
    for j in range(start + 1, len(lines)):
        m = HEADING.match(lines[j])
        if m and len(m.group(1)) <= level:
            end = j
            break
    body = lines[start:end]
    if tail is not None:
        rows = [k for k, l in enumerate(body) if l.startswith('|')]
        drop = set(rows[2:-tail] if tail else rows[2:])
        body = [l for k, l in enumerate(body) if k not in drop]
    return '\n'.join(body).rstrip()


TICKET_DREF = re.compile(r'\bD(\d+)(?:\s*(?:-|–|to)\s*D(\d+))?\b')
REF = r'(?:§\s*\d+(?:\.\d+)*[a-z]?|"[^"\n]+")'
# "UI.md "Empty state" and "Buttons"", "UX.md §4 (Trips empty) and §6": a doc, then a list of parts of it.
DOC_REFS = re.compile(r'\b(UI|UX)(?:\.md)?\s+(' + REF + r'(?:(?:\s*\([^)\n]*\))?(?:\s*,\s*|\s+and\s+)' + REF + r')*)')


def named_rule(text, name):
    """Sections, table rows and bold bullets called `name`; a plural also finds "Primary button" and "Button states"."""
    want = name.lower()
    one = want[:-1] if want.endswith('s') else None
    heading, found = '', []
    for l in text.split('\n'):
        m = HEADING.match(l)
        if m:
            heading = m.group(2)
            bare = heading.split(' ', 1)[1] if heading_key(heading) and ' ' in heading else heading
            if bare.lower() == want or (one and bare.lower().startswith(one + ' ')):
                found.append(find_section(text, heading))
            continue
        label = None
        if l.startswith('|'):
            label = l.strip('|').split('|')[0].strip().strip('*')
        elif b := re.match(r'^\s*- \*\*(.+?):?\*\*', l):
            label = b.group(1)
        if label and (label.lower() == want or (one and label.lower().endswith(' ' + one))):
            found.append(f'(under "{heading}")\n{l}')
    return '\n\n'.join(found) or None


def brief(docs, rev, path):
    """One reviewer brief: the ticket, the D-rows it cites, and the UI.md / UX.md parts it names."""
    ticket = read(path, rev)
    if ticket is None:
        sys.exit(f'docs.py: no ticket at {path}' + (f' in {rev}' if rev else ''))
    parts, missing = [f'# Ticket: {path}\n\n{ticket.rstrip()}'], []

    ids = []
    for lo, hi in TICKET_DREF.findall(ticket):
        ids += [i for i in range(int(lo), int(hi or lo) + 1) if i not in ids]
    if ids:
        text = load(docs, rev, 'ARCHITECTURE')
        rows = {int(m.group(1)): l for l in text.split('\n') if (m := DROW.match(l))}
        header = next((l for l in text.split('\n') if l.startswith('| #')), '')
        parts.append('# Decisions\n\n' + '\n'.join([header, *(rows[i] for i in ids if i in rows)]).strip())
        missing += [f'D{i}' for i in ids if i not in rows]

    refs = []
    for doc, listed in DOC_REFS.findall(ticket):
        bare = re.sub(r'\([^)\n]*\)', '', listed)
        refs += [r for r in ((doc, x) for x in re.findall(REF, bare)) if r not in refs]
    texts = {}
    for doc, ref in refs:
        if doc not in texts:
            texts[doc] = read(os.path.normpath(os.path.join(docs, doc + '.md')), rev) or ''
        number = ref.startswith('§')
        shown = f'{doc}.md ' + (ref.replace(' ', '') if number else ref)
        body = find_section(texts[doc], ref) if number else named_rule(texts[doc], ref.strip('"'))
        if body is None:
            missing.append(shown)
        else:
            parts.append(f'# {shown}\n\n{body}')
    parts += ['\n'.join(f'Unresolved: {m}' for m in missing)] if missing else []
    print('\n\n'.join(parts))


WARNINGS = []   # every warning this run; --json prints them instead of stderr
QUIET = False


def warn(msg):
    WARNINGS.append(msg)
    if not QUIET:
        print(f'docs.py: {msg}', file=sys.stderr)


def git(*args, cwd=None):
    r = subprocess.run(['git', *args], capture_output=True, text=True, cwd=cwd)
    return None if r.returncode else r.stdout.strip()


PR_FIELDS = 'number,title,headRefName,baseRefName,isDraft,mergeable'


def open_prs():
    """(every open PR in the repo, None) or, with a warning, (None, why gh couldn't say)."""
    cmd = [os.environ.get('DOCS_GH') or 'gh', 'pr', 'list', '--state', 'open', '--json', PR_FIELDS]
    if os.environ.get('DOCS_REPO'):
        cmd += ['-R', os.environ['DOCS_REPO']]
    reason = None
    try:
        r = subprocess.run(cmd, capture_output=True, text=True, timeout=30)
    except FileNotFoundError:
        reason = 'gh not found'
    except subprocess.TimeoutExpired:
        reason = 'gh timed out'
    except OSError as e:
        reason = f'gh failed: {e}'
    else:
        if r.returncode:
            first = (r.stderr.strip() or r.stdout.strip()).split('\n')[0]
            reason = f'gh failed: {first}' if first else f'gh failed (exit {r.returncode})'
        else:
            try:
                rows = json.loads(r.stdout)
                return [{'number': p['number'], 'title': p['title'], 'head': p['headRefName'],
                         'base': p['baseRefName'], 'draft': bool(p.get('isDraft')),
                         'mergeable': p.get('mergeable', 'UNKNOWN')} for p in rows], None
            except (ValueError, TypeError, KeyError):
                reason = 'gh gave bad JSON'
    warn(f"Open PRs: couldn't check ({reason})")
    return None, reason


def print_open_prs(prs, reason):
    if prs is None:
        print('\n' + paint(f"Open PRs: couldn't check ({reason})", 33))
        return
    if not prs:
        print('\nOpen PRs: none')
        return
    print(f'\nOpen PRs ({len(prs)})')
    width = max(len(p['title']) for p in prs)
    for p in prs:
        flags = [f for f, on in (('draft', p['draft']), ('conflicts', p['mergeable'] == 'CONFLICTING')) if on]
        line = f"  #{p['number']:<4} {p['title']:<{width}}  {p['head']} → {p['base']}"
        print(line + (f"  {paint(' · '.join(flags), 33)}" if flags else ''))


def ticket_folders(docs, rev):
    plans = os.path.normpath(os.path.join(docs, 'plans'))
    if rev:
        names = (git('ls-tree', '--name-only', f'{rev}:{plans}') or '').split('\n')
    else:
        names = os.listdir(plans) if os.path.isdir(plans) else []
    return plans, sorted(n for n in names if n.endswith('-tickets'))


def parse_index(text, where):
    """Parse a ticket index README as (name, note, tickets), or None if it has no ticket table."""
    lines = text.split('\n')
    title = next((m.group(2) for l in lines if (m := HEADING.match(l))), '')
    name = re.sub(r'\s*:?\s*\btickets\b.*$', '', title, flags=re.I)
    prose = ' '.join(l for l in lines if l and not l.startswith(('#', '|')))
    note = ' '.join(s for s in re.split(r'(?<=\.)\s+', prose) if 'note:' in s.lower())
    head, tickets = None, []
    for l in lines:
        if not l.startswith('|'):
            if tickets:
                break
            head = None
            continue
        cells = [c.strip() for c in l.strip().strip('|').split('|')]
        if head is None:
            head = [c.lower() for c in cells]
            continue
        if 'ticket' not in head or 'status' not in head or all(set(c) <= set('-: ') for c in cells):
            continue
        row = dict(zip(head, cells)) if len(cells) == len(head) else None
        m = row and re.match(r'^\[?(\d+):?\s+(.*?)(?:\]\((.*)\))?$', row['ticket'])
        if not m:
            warn(f'{where}: skipped a row it could not read: {l}')
            continue
        status = STATUS.match(row['status'])
        if not status:
            warn(f'{where}: ticket {m.group(1)} has an unknown status "' + row['status'] + '"')
        tickets.append({'num': int(m.group(1)), 'title': m.group(2).replace('`', ''),
                        'state': status.group(1).lower() if status else None,
                        'ref': (status and status.group(2) or '').replace('`', ''),
                        'blockers': row.get('blocked by', ''), 'file': m.group(3)})
    tag = COMMIT_TAG.search(text)
    return (name, note, tickets, tag and tag.group(1)) if tickets else None


def label(state):
    return state.capitalize() if state else 'unreadable'


def drift(plans_dir, folder, name, tickets, tag, rev, docs):
    """⚠ lines for tickets whose README status disagrees with their file or with a tagged commit."""
    out = []
    for t in tickets:
        if not t['file'] or not t['state']:
            continue
        where = os.path.join(plans_dir, folder, t['file'])
        line = next((l for l in (read(where, rev) or '').split('\n') if '**Status:**' in l), None)
        if line is None:
            continue
        said = line.split('**Status:**', 1)[1].strip()
        status = STATUS.match(said)
        if not status:
            warn(f'{where}: ticket {t["num"]:02} file has an unknown status "{said}"')
        elif status.group(1).lower() != t['state']:
            out.append(f'⚠ {name} {t["num"]:02}: README {label(t["state"])}, ticket file {label(status.group(1).lower())}')
    if tag:
        ref = rev or 'HEAD'
        log = git('log', '--format=%h%x09%s', ref, cwd=None if rev else docs) or ''
        tagged = re.compile(r'\(' + re.escape(tag) + r'-(\d+)\)')
        first = {}
        for entry in log.split('\n'):
            sha, _, subject = entry.partition('\t')
            m = tagged.search(subject)
            if m:
                first.setdefault(int(m.group(1)), (sha, subject))
        for t in tickets:
            if t['state'] != 'done' and t['num'] in first:
                sha, subject = first[t['num']]
                out.append(f'⚠ {name} {t["num"]:02}: README {label(t["state"])}, but {sha} {subject} is on {ref}')
    return out


def ready(ticket, done):
    text = ticket['blockers']
    if text.lower() in ('', 'none'):
        return True
    needed = []
    for lo, hi, one in BLOCKERS.findall(text):
        needed += [int(one)] if one else range(int(lo), int(hi) + 1)
    return bool(needed) and done.issuperset(needed)


def plan_state(tickets):
    done = {t['num'] for t in tickets if t['state'] == 'done'}
    if len(done) == len(tickets):
        return 'done', 32
    active = sum(t['state'] in ('in progress', 'in review') for t in tickets)
    blocked = sum(t['state'] == 'blocked' for t in tickets)
    if active or blocked:
        return f'{active} in progress · {blocked} blocked', 33
    nexts = [t['num'] for t in tickets if t['state'] == 'to do' and ready(t, done)]
    return (f'next: {min(nexts):02}' if nexts else 'waiting'), 0


def paint(text, code):
    colour = sys.stdout.isatty() and not os.environ.get('NO_COLOR')
    return f'\x1b[{code}m{text}\x1b[0m' if colour and code and text else text


def bar_line(name, width, tickets):
    done = sum(t['state'] == 'done' for t in tickets)
    full = done * WIDTH // len(tickets)
    bar = paint('█' * full, 32) + paint('░' * (WIDTH - full), 2)
    return f'  {name:<{width}}  {bar}  {f"{done}/{len(tickets)}":>7}  {done * 100 // len(tickets):>3}%'


def read(where, rev):
    """A file's text from the working tree or from `rev`, or None if it isn't there."""
    if rev:
        return git('show', f'{rev}:{where}')
    if os.path.isfile(where):
        with open(where, encoding='utf-8') as f:
            return f.read()
    return None


def table_rows(text, needed):
    """Rows (dicts keyed by lower-case header) of the first table whose header has every `needed` column."""
    head, rows = None, []
    for l in text.split('\n'):
        if not l.startswith('|'):
            if rows:
                break
            head = None
            continue
        cells = [c.strip() for c in l.strip().strip('|').split('|')]
        if head is None:
            head = [c.lower() for c in cells]
            continue
        if not set(needed) <= set(head) or all(set(c) <= set('-: ') for c in cells):
            continue
        if len(cells) == len(head):
            rows.append(dict(zip(head, cells)))
    return rows


LINK = re.compile(r'^\[(.*?)\]\((.*?)\)$')
EST = re.compile(r'(\d+)')


def roadmap(plans_dir, rev, folders):
    """The plans table in plans/README.md, in its order, as dicts; [] if there is none."""
    text = read(os.path.join(plans_dir, 'README.md'), rev)
    out = []
    for row in table_rows(text or '', ('#', 'plan', 'status')):
        link = LINK.match(row['plan'])
        name = link.group(1) if link else row['plan']
        stem = os.path.splitext(os.path.basename(link.group(2)))[0] if link else None
        folder = f'{stem}-tickets' if stem and f'{stem}-tickets' in folders else None
        est_cell = row.get('est. tickets', '')
        est = EST.search(est_cell)
        out.append({'number': row['#'], 'name': name.replace('`', ''), 'folder': folder,
                    'status': row['status'].replace('**', ''),
                    'est_tickets': int(est.group(1)) if est else None,
                    'estimated': bool(est) and ('est' in est_cell.lower() or '~' in est_cell)})
    return out


def load_plans(docs, rev):
    plans_dir, folders = ticket_folders(docs, rev)
    plans = []
    for folder in folders:
        where = os.path.join(plans_dir, folder, 'README.md')
        text = read(where, rev)
        parsed = text is not None and parse_index(text, where)
        if not parsed:
            warn(f'skipped {where}: no table with Ticket and Status columns')
            continue
        name, note, tickets, tag = parsed
        name = name or folder
        plans.append((name, folder, note, tickets, drift(plans_dir, folder, name, tickets, tag, rev, docs)))
    if not plans:
        sys.exit(f'docs.py: no ticket indexes in {plans_dir}' + (f' at {rev}' if rev else ''))
    return plans_dir, folders, plans


def progress_json(docs, rev):
    plans_dir, folders, plans = load_plans(docs, rev)
    out = []
    for name, folder, _, tickets, drifted in plans:
        done = {t['num'] for t in tickets if t['state'] == 'done'}
        out.append({'name': name, 'folder': folder, 'state': plan_state(tickets)[0],
                    'done': len(done), 'total': len(tickets), 'drift': drifted,
                    'tickets': [{**t, 'ready': t['state'] == 'to do' and ready(t, done)} for t in tickets]})
    rows = roadmap(plans_dir, rev, folders)
    prs, _ = open_prs()
    warnings = WARNINGS + [line for p in plans for line in p[4]]
    print(json.dumps({'roadmap': rows, 'plans': out, 'open_prs': prs, 'warnings': warnings},
                     ensure_ascii=False, indent=1))


def progress(docs, rev, query):
    _, _, plans = load_plans(docs, rev)

    if query is not None:
        q = query.lower()
        hits = [p for p in plans if q == p[0].lower()] or [p for p in plans if q in p[0].lower() or q in p[1].lower()]
        if len(hits) != 1:
            sys.exit(f'docs.py: --plan "{query}" matches {len(hits)} plans; plans: ' + ', '.join(p[0] for p in plans))
        name, _, note, tickets, drifted = hits[0]
        state, code = plan_state(tickets)
        print(f'{bar_line(name, len(name), tickets)}  {paint(state, code)}\n')
        for t in tickets:
            mark, colour = MARKS.get(t['state'], MARKS['to do'])
            print(f'  {paint(mark, colour)} {t["num"]:02}  {t["title"]}' + (f'  {paint(t["ref"], 2)}' if t['ref'] else ''))
        if note:
            print(f'\n  Note: {note}')
        print_drift(drifted)
        return

    source = rev or git('rev-parse', '--abbrev-ref', 'HEAD', cwd=docs) or 'working tree'
    repo_name = os.path.basename(os.path.dirname(os.path.abspath(docs))) or 'Project'
    today = datetime.date.today()
    width = max(len('All plans'), *(len(p[0]) for p in plans))
    right = f'{source} · {today.day} {today:%b %Y}'
    print(f'{f"{repo_name} progress":<{width + WIDTH + 18}}  {right}\n')
    for name, _, _, tickets, _ in plans:
        state, code = plan_state(tickets)
        print(f'{bar_line(name, width, tickets)}  {paint(state, code)}')
    print('\n' + bar_line('All plans', width, [t for p in plans for t in p[3]]))
    print_drift([line for p in plans for line in p[4]])
    print_open_prs(*open_prs())


def print_drift(lines):
    if lines:
        print('\n' + '\n'.join(f'  {paint(line, 33)}' for line in lines))


def main():
    ap = argparse.ArgumentParser(description='Print part of a project doc.')
    ap.add_argument('items', nargs='+')
    ap.add_argument('--docs'); ap.add_argument('--rev'); ap.add_argument('--tail', type=int)
    ap.add_argument('--plan', help="with progress: list one plan's tickets")
    ap.add_argument('--json', action='store_true', help='with progress: print JSON for scripts')
    a = ap.parse_args()
    if a.docs:
        docs = a.docs
    elif a.rev:
        docs = 'docs'
    elif os.path.isdir('docs'):
        docs = 'docs'
    else:
        docs = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'docs')

    if a.items == ['progress']:
        if a.json and a.plan is not None:
            sys.exit('docs.py: give --json or --plan, not both')
        if a.json:
            global QUIET
            QUIET = True
            progress_json(docs, a.rev)
        else:
            progress(docs, a.rev, a.plan)
        return
    for flag, given in (('--plan', a.plan is not None), ('--json', a.json)):
        if given:
            sys.exit(f'docs.py: {flag} only goes with "docs.py progress"')

    if a.items[0] == 'brief':
        if len(a.items) != 2:
            sys.exit('docs.py: brief takes one ticket path')
        brief(docs, a.rev, a.items[1])
        return

    if DID.match(a.items[0]):
        ids = []
        for it in a.items:
            m = DID.match(it)
            if not m:
                sys.exit(f'docs.py: "{it}" is not a decision ID; give D-rows or a doc and headings, not both')
            lo = int(m.group(1)); hi = int(m.group(2) or lo)
            ids += range(lo, hi + 1)
        print(drows(load(docs, a.rev, 'ARCHITECTURE'), ids))
        return
    if len(a.items) < 2:
        sys.exit('docs.py: give a doc and at least one heading, e.g. "docs.py TRACKER 6"')
    text = load(docs, a.rev, a.items[0])
    print('\n\n'.join(section(text, q, a.tail) for q in a.items[1:]))


if __name__ == '__main__':
    main()
