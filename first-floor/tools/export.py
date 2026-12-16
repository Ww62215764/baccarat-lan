"""Export client/ and server/ to a fresh directory outside this repository."""
import argparse
import hashlib
import ipaddress
import json
from pathlib import Path
import re
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[1]


def check(condition, label):
    if not condition:
        raise SystemExit("Invalid or missing " + label)


def read_json(path):
    return json.loads(path.read_text("utf-8-sig"))


def validate(name, value):
    check(isinstance(value, str) and 0 < len(value) < 256, name)
    if name.endswith(("_origin", "_url")):
        check(re.fullmatch(r"https?://[A-Za-z0-9.-]+(?::[1-9]\d{0,4})?(?:/[A-Za-z0-9._/-]*)?", value), name)
        url = urlsplit(value)
        try:
            port = url.port
        except ValueError:
            raise SystemExit("Bad port in " + name)
        check(url.hostname and ".." not in value and (url.scheme == "https" or (
            name == "identity_url" and url.hostname == "127.0.0.1")), name)
        if name.endswith("_origin"):
            check(not url.path and port is None, name)
        else:
            check(url.path.startswith("/"), name)
    elif name.endswith("_ipv4"):
        try:
            ipaddress.IPv4Address(value)
        except ValueError:
            raise SystemExit("Bad IPv4 address in " + name)
    elif name == "legacy_member":
        check(re.fullmatch(r"[1-9][0-9]{0,9}", value) and int(value) <= 2147483647, name)
    elif name.endswith("_file"):
        check(re.fullmatch(r"/[A-Za-z0-9_./-]+", value) and ".." not in value, name)
    elif name.endswith("_table"):
        check(re.fullmatch(r"[a-zA-Z_][a-zA-Z0-9_]*(?:\.[a-zA-Z_][a-zA-Z0-9_]*){1,2}", value), name)
    elif name == "lock_namespace":
        check(re.fullmatch(r"[A-Za-z][A-Za-z0-9_]{0,62}:", value), name)
    elif name.endswith("_channel"):
        check(re.fullmatch(r"[A-Za-z][A-Za-z0-9_]{0,30}", value), name)
    else:
        raise SystemExit("Unexpected setting")


def render(config):
    samples = read_json(ROOT / "deployment.example.json")
    check(set(config) == set(samples), "profile keys")
    for name, value in config.items():
        validate(name, value)
    for tail, count in (("_origin", 3), ("_table", 4), ("_channel", 2)):
        check(len({v for k, v in config.items() if k.endswith(tail)}) == count, "distinct " + tail)
    if config != samples:
        check(not any(v == samples[k] for k, v in config.items()), "partly configured profile")
    output = {}
    for name, record in read_json(ROOT / "SOURCE.json")["files"].items():
        path = (ROOT / name).resolve()
        check(re.fullmatch(r"(?:client|server)/[A-Za-z0-9._/-]+", name) and ".." not in name
              and ROOT in path.parents and name == path.relative_to(ROOT).as_posix(), name)
        data = path.read_bytes()
        check(hashlib.sha256(data).hexdigest() == record["sha256"], name)
        if record["settings"]:
            changes = {}
            for key, count in record["settings"].items():
                before = samples[key].encode("ascii")
                check(count > 0 and data.count(before) == count, name + " " + key)
                changes[before] = config[key].encode("ascii")
            pattern = b"|".join(re.escape(k) for k in sorted(changes, key=len, reverse=True))
            data = re.sub(pattern, lambda m: changes[m.group(0)], data)
        output[name] = data
    return output


def main():
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument("profile", type=Path, help="JSON profile, kept outside Git")
    args.add_argument("destination", type=Path, help="New location outside the repository")
    options = args.parse_args()
    profile = options.profile.resolve()
    dest = options.destination.resolve()
    checkout = ROOT.parent
    check(dest != checkout and checkout not in dest.parents and not dest.exists(), "destination")
    check(profile == ROOT / "deployment.example.json" or checkout not in profile.parents, "profile location")
    output = render(read_json(profile))
    dest.mkdir(parents=True)
    for rel, data in output.items():
        file = dest / rel
        file.parent.mkdir(parents=True, exist_ok=True)
        with file.open("xb") as stream:
            stream.write(data)
    print("Exported", len(output), "source files. No deployment performed.")


if __name__ == "__main__":
    main()
