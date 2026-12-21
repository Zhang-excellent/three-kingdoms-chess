"""Build the standalone room and write the two files for manual deployment."""
import hashlib
import io
import re
import subprocess
import tarfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / '.deploy'
BUILD = OUT / 'miwu-build'
DEPLOY = ROOT / 'deploy/miwu'


def git(*args):
    return subprocess.check_output(['git', *args], cwd=ROOT).decode().strip()


def package(full, short):
    files = {'RELEASE_COMMIT': (full + '\n').encode(), 'server.cjs': (BUILD / 'server.cjs').read_bytes()}
    for name in ('miwu.conf', 'miwu.service', 'configure-nginx.py'):
        files['deploy/' + name] = (DEPLOY / name).read_bytes().replace(b'\r\n', b'\n')
    for file in sorted((BUILD / 'client').rglob('*')):
        name = file.relative_to(BUILD).as_posix()
        if file.is_symlink():
            raise SystemExit('Unexpected symlink ' + name)
        if file.is_dir():
            continue
        if name != 'client/index.html' and not re.fullmatch(r'client/assets/[\w.-]+\.(js|css|png|svg|mp3|woff2)', name):
            raise SystemExit('Unexpected client asset ' + name)
        files[name] = file.read_bytes()
    index = files['client/index.html'].decode()
    assets = re.findall(r'(?:src|href)="(?:/miwu/|\./)?(assets/[\w.-]+\.(?:js|css))"', index)
    if not any(a.endswith('.js') for a in assets) or not all(files.get('client/' + a) for a in assets):
        raise SystemExit('Missing referenced JS or CSS bundle')
    asset = next(a for a in assets if a.endswith('.js'))
    archive = OUT / ('miwu-' + short + '.tar')
    # Fixed timestamps and unix modes make repeated packaging of identical bytes idempotent.
    with tarfile.open(archive, 'w') as pack:
        for name, data in files.items():
            info = tarfile.TarInfo(name)
            info.size = len(data)
            info.mode = 0o644
            pack.addfile(info, io.BytesIO(data))
    with tarfile.open(archive) as check:
        if {item.name: check.extractfile(item).read() for item in check} != files:
            raise SystemExit('Archive verification failed')
    sha = hashlib.sha256(archive.read_bytes()).hexdigest()
    script = (DEPLOY / 'update.sh').read_text(encoding='utf-8')
    for key, value in {'short': short, 'full': full, 'sha': sha, 'asset': asset}.items():
        script = script.replace('@' + key + '@', value)
    if re.search(r'@\w+@', script):
        raise SystemExit('Unresolved activation script variable')
    update = OUT / ('update-miwu-' + short + '.sh')
    update.write_bytes(script.encode())
    print(f'{archive.name}  SHA256={sha}')
    print(f'{update.name}  DEPLOYED_COMMIT={short}  {asset}')


def main():
    full = git('rev-parse', 'HEAD')
    short = git('rev-parse', '--short', 'HEAD')
    if git('status', '--porcelain', '--', 'deploy/miwu', 'server/miwu*', 'src', 'scripts/*miwu*',
           'package*.json', 'miwu*'):
        raise SystemExit('Commit pending source changes before creating a release.')
    subprocess.run(['node', 'scripts/build-miwu.mjs'], cwd=ROOT, check=True)
    if git('rev-parse', 'HEAD') != full:
        raise SystemExit('HEAD changed during the build')
    package(full, short)


if __name__ == '__main__':
    main()
