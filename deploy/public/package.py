"""Maintainer only. Deterministic deployment bundle, never copies runtime directories."""
import argparse
import gzip
import hashlib
import io
from pathlib import Path
import re
import sys
import tarfile

sys.dont_write_bytecode = True
from images import HERE, VERSION, audit_candidate, check, sha256, verify_archive

ROOT = HERE.parents[1]
DB = ROOT / "knowledge-hub-backend/init-scripts"
SOURCES = {
    "LICENSE": ROOT / "LICENSE",
    "NOTICE": ROOT / "NOTICE",
    "THIRD_PARTY_NOTICES.md": HERE / "THIRD_PARTY_NOTICES.md",
    "README.md": HERE / "README.md",
    "compose.yaml": HERE / "compose.yaml",
    "install.py": HERE / "install.py",
    "images.py": HERE / "images.py",
    "init.sql": DB / "postgresql/init.sql",
    "init.js": DB / "mongodb/init.js",
}
FORBIDDEN = re.compile(
    r"/Users/|/home/|/private/tmp/|\.git/|knowledge-hub-backend:|"
    r"-----BEGIN .*PRIVATE KEY|(?:ghp_|github_pat_|AKIA|sk-)[A-Za-z0-9_-]{16,}|"
    r"(?i:(?:password|api_key|jwt_secret)\s*[:=]\s*['\"]?[a-z0-9]{12,})|"
    r"(?i:(?:https?|mongodb|postgresql)://[^/\s]+:[^/\s$]+@)|"
    r"(?:10\.\d+|172\.(?:1[6-9]|2\d|3[01])|192\.168)\.\d+\.\d+")


def payload(args):
    for path in SOURCES.values():
        check(path.is_file() and not path.is_symlink(), f"缺少常规文件 {path.name}")
    files = {name: path.read_bytes() for name, path in SOURCES.items()}
    check(sha256(SOURCES["init.js"]) == "30c80d12024d506807fccf99a85ba6b79f220c2a4311e0b660557d2ae7a949d4"
          and sha256(SOURCES["init.sql"]) == "76b90c994ab247e02eee7a7211dc20bba4e2d12e3aed904acee6c18504679522",
          "请复核初始化文件版本。")
    refs = audit_candidate(args.candidate)
    digest = sha256(args.images)
    check(Path(str(args.images) + ".sha256").read_text().strip() ==
          f"{digest}  {args.images.name}", "应用镜像包校验失败。")
    verify_archive(args.images, refs)
    files["images.sha256"] = (digest + "\n").encode()
    check(sha256(args.candidate) == "e3083a90d3bd292406e55e916202bead674a825c43fdf588858ddb799c3c8197",
          "候选清单与最终审计版本不一致。")
    files["candidate.json"] = args.candidate.read_bytes()
    return files


def audit(data, prefix, files):
    with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as archive:
        check(archive.getnames() == [prefix + "/" + name for name in sorted(files)], "包成员异常。")
        for member in archive:
            name = member.name.split("/")[1]
            check(member.isfile() and member.mode == 0o644 and not member.pax_headers and
                  not any((member.linkname, member.mtime, member.uid, member.gid, member.uname,
                           member.gname)), "包元数据异常。")
            content = archive.extractfile(member).read()
            check(content == files[name] and not FORBIDDEN.search(content.decode("utf-8")),
                  "内容审查未通过 " + name)
            print(name, len(content), hashlib.sha256(content).hexdigest())


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--candidate", type=Path, required=True)
    parser.add_argument("--images", type=Path, required=True)
    args = parser.parse_args()
    files = payload(args)
    prefix = f"knowledge-hub-{VERSION}" + "-local"
    path = args.output / (prefix + ".tar.gz")
    checksum = path.with_suffix(".gz.sha256")
    check(not path.exists() and not checksum.exists(), "目标制品已存在，请指定新的空目录。")
    raw = io.BytesIO()
    with tarfile.open(fileobj=raw, mode="w", format=tarfile.USTAR_FORMAT) as archive:
        for name, data in sorted(files.items()):
            entry = tarfile.TarInfo(prefix + "/" + name)
            entry.size = len(data)
            archive.addfile(entry, io.BytesIO(data))
    data = gzip.compress(raw.getvalue(), mtime=0)
    audit(data, prefix, files)
    with path.open("xb") as target:
        target.write(data)
    with checksum.open("x") as target:
        target.write(f"{sha256(path)}  {path.name}\n")
    print(checksum.read_text().strip())


if __name__ == "__main__":
    main()
