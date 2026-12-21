"""Plan per-site includes using only files reported by nginx -T."""
import re
import subprocess
import sys
from pathlib import Path

IP = '47.95.251.153'
DOMAIN = 'chess.zlydev.cn'
INCLUDE = '/etc/nginx/snippets/miwu.conf'
TOKENS = re.compile(r"""#[^\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\\.|[{};]|[^\s{};#'"\\]+""")


def servers(text):
    """Yield insertion positions and direct directives, ignoring nested locations."""
    depth = 0
    block = None
    words = []
    for token in TOKENS.finditer(text):
        word = token.group()
        if word.startswith('#'):
            continue
        if word == '{':
            depth += 1
            if words == ['server'] and block is None:
                block = (depth, token.end(), [])
            elif block and depth == block[0] + 1:
                block[2].append(words)
        elif word == '}':
            if block and depth == block[0]:
                yield block[1], block[2]
                block = None
            depth -= 1
        elif word == ';':
            if block and depth == block[0]:
                block[2].append(words)
        else:
            words.append(word.strip('"\''))
            continue
        words = []


def plan(files):
    changes = {}
    found = set()
    for path, text in files.items():
        inserts = []
        for pos, directives in servers(text):
            names = {name for d in directives if d[:1] == ['server_name'] for name in d[1:]}
            targets = names & {IP, DOMAIN}
            if not targets or not any(len(d) > 2 and d[0] == 'listen'
                                      and d[1].split(':')[-1] == '443' and 'ssl' in d
                                      for d in directives):
                continue
            if found & targets:
                raise SystemExit('Multiple HTTPS server blocks for the same miwu host. Check nginx -T.')
            found.update(targets)
            if any(d and d[0] == 'location' and '/miwu' in ' '.join(d) for d in directives):
                raise SystemExit('Existing /miwu location in ' + str(path))
            if ['include', INCLUDE] not in directives:
                inserts.append(pos)
        if inserts:
            for pos in reversed(inserts):
                text = text[:pos] + '\n    include ' + INCLUDE + ';' + text[pos:]
            changes[path] = text
    if not found:
        raise SystemExit('No named HTTPS site for ' + IP + ' or ' + DOMAIN + '. Check nginx -T.')
    return changes, found


def main(out):
    config = subprocess.check_output(['nginx', '-T']).decode(errors='replace')
    paths = {Path(p).resolve() for p in re.findall(r'^# configuration file (/.+):$', config, re.M)}
    files = {p: p.read_bytes().decode('utf-8', 'surrogateescape') for p in paths
             if Path('/etc/nginx') in p.parents and p.is_file()}
    changes, found = plan(files)
    for path, text in changes.items():
        target = out / path.relative_to('/')
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(text.encode('utf-8', 'surrogateescape'))
        print('Adding miwu route in', path)
    (out.parent / 'hosts').write_text(''.join(h + '\n' for h in sorted(found)))
    for host in {IP, DOMAIN} - found:
        print('Warning: no matching HTTPS site, skipped', host, file=sys.stderr)


if __name__ == '__main__':
    main(Path(sys.argv[1]))
