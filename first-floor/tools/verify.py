"""Check this source snapshot locally. No application services are started."""
from pathlib import Path
import argparse
import base64
import hashlib
import json
import re
import shutil
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]


def require(ok, label):
    if not ok:
        raise SystemExit("FAIL " + str(label))


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def check_manifest():
    known = {}
    for line in (ROOT / "SHA256SUMS").read_text("ascii").splitlines():
        value, path = line.split("  ", 1)
        target = (ROOT / path).resolve()
        require(ROOT in target.parents and path not in known, path)
        require(target.is_file() and digest(target) == value, path)
        known[path] = value
    source = json.loads((ROOT / "SOURCE.json").read_text("utf-8"))
    for path, record in source["files"].items():
        require(known.get(path) == record["sha256"], path)
    print("PASS checksums:", len(known), "files,", len(source["files"]), "matched source files", flush=True)
    return source


def validate_js(js, mode, name, node):
    if not node:
        return
    res = subprocess.run([node, "--input-type=" + mode, "--check"], input=js.encode("utf-8"),
                         stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=20)
    require(res.returncode == 0, "JS syntax " + name)


def check_code(source):
    node = shutil.which("node")
    total_py = 0
    total_js = 0
    for file in sorted(ROOT.rglob("*.py")):
        compile(file.read_bytes(), str(file), "exec")
        total_py += 1
    for path in sorted((ROOT / "client").rglob("*.js")):
        kind = "module" if path.name in ("roads.js", "table.js") else "commonjs"
        validate_js(path.read_text("utf-8"), kind, path.name, node)
        total_js += 1
    found_bank = False
    for path in sorted((ROOT / "client").rglob("*.html")):
        html = path.read_text("utf-8")
        for attrs, code in re.findall(r"<script([^>]*)>(.*?)</script>", html, re.I | re.S):
            if 'id="table-voice"' in attrs:
                bank = json.loads(code)
                sound = base64.b64decode(bank["mp3"], validate=True)
                require(len(bank["clips"]) == 42 and len(sound) > 0, "voice bank")
                found_bank = True
                continue
            if code.strip():
                kind = "module" if 'type="module"' in attrs else "commonjs"
                validate_js(code, kind, path.name, node)
                total_js += 1
    require(found_bank, "missing voice bank")
    for route in source["routes"].values():
        folder = route["assetURL"].rstrip("/").split("/")[-1]
        entry = (ROOT / route["entry"]).read_text("utf-8")
        require(folder + "/hall.html" in entry, route["entry"])
        for file in ("hall.html", "desk.html", "roads.js", "squeeze.html", "dealer-606.jpg",
                     "dealer.webp", "table.css", "table.js"):
            require((ROOT / "client" / folder / file).is_file(), file)
    print("PASS Python syntax:", total_py, "files. Voice bank: 42 clips. Routes: 3.", flush=True)
    print("PASS JS syntax: " + str(total_js) + " scripts" if node else "SKIP JS syntax (Node.js unavailable)", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--tests", action="store_true", help="Also run the offline SQLite tests.")
    args = parser.parse_args()
    source = check_manifest()
    check_code(source)
    if args.tests:
        for name in ("test_hall_orders.py", "test_hall_drafts.py"):
            subprocess.run([sys.executable, "-I", "-B", "-X", "utf8", str(ROOT / "tests" / name)],
                           cwd=ROOT, check=True, timeout=90)


if __name__ == "__main__":
    main()
