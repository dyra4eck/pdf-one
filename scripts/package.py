"""Build a test ZIP from verified Vite output. Run after scripts/verify.sh."""
import json
import re
import subprocess
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

dist = Path("dist")
version = json.loads((dist / "manifest.json").read_text())["version"]
if not re.fullmatch(r"[0-9]+(?:\.[0-9]+){1,3}", version):
    raise ValueError("Invalid extension version")

commit = subprocess.check_output(["git", "rev-parse", "HEAD"], text=True).strip()
output = Path("artifacts") / f"pdf-one-{version}-{commit[:8]}.zip"
output.parent.mkdir(exist_ok=True)
required = {"manifest.json", "popup.html", "editor.html", "fonts/DEJAVU-FONT-LICENSE.txt"}
allowed = re.compile(r"standard_fonts/(?:LICENSE_FOXIT|LICENSE_LIBERATION|Foxit[A-Za-z]+\.pfb|LiberationSans-[A-Za-z]+\.ttf)|assets/[\w-]+(?:\.[\w-]+)*\.(?:js|mjs|css)|fonts/DejaVu[\w-]+\.ttf")
files = {}
for path in sorted(dist.rglob("*")):
    name = path.relative_to(dist).as_posix()
    if path.is_symlink():
        raise ValueError(f"Unexpected symlink: {name}")
    if path.is_dir():
        continue
    if name not in required and not allowed.fullmatch(name):
        raise ValueError(f"Unexpected file in dist: {name}")
    files[name] = path

if missing := required.difference(files):
    raise ValueError(f"Missing files: {missing}")
with ZipFile(output, "w", ZIP_DEFLATED) as archive:
    for name, path in files.items():
        archive.write(path, name)
with ZipFile(output) as archive:
    if archive.testzip() or set(archive.namelist()) != files.keys():
        raise ValueError("ZIP verification failed")
print(output)
