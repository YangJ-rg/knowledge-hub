"""Prepare a self-contained, digest-pinned installation outside the checkout."""
import argparse
import hashlib
import os
from pathlib import Path
import sys

sys.dont_write_bytecode = True
from images import DEPLOYMENT, HERE, REPO, check, manifest

SOURCE_TAGS = ("backend-1.0.0-rc.1", "frontend-1.0.0-rc.1")
SHARED = HERE.parent
ROOT = SHARED.parents[1]
DB = ROOT / "knowledge-hub-backend/init-scripts"
SOURCES = {
    "README.md": HERE / "README.md",
    "BACKUP_RESTORE.md": SHARED / "BACKUP_RESTORE.md",
    "images.py": HERE / "images.py",
    "release.json": HERE / "release.json",
    "install.py": SHARED / "install.py",
    "compose.yaml": SHARED / "compose.yaml",
    "THIRD_PARTY_NOTICES.md": SHARED / "THIRD_PARTY_NOTICES.md",
    "LICENSE": ROOT / "LICENSE",
    "NOTICE": ROOT / "NOTICE",
    "init.js": DB / "mongodb/init.js",
    "init.sql": DB / "postgresql/init.sql",
}


def contents():
    files = {}
    for name, path in SOURCES.items():
        check(path.is_file() and path.resolve() == path, "部署源文件缺失或为链接：" + name)
        files[name] = path.read_bytes()
    # The local archive uses tags. Only the two known application references change.
    refs = {record["tag"].split("-", 1)[0]: ref for ref, record in manifest().items()}
    for tag in SOURCE_TAGS:
        ref = refs[tag.split("-", 1)[0]]
        marker = ("image: " + REPO + ":" + tag).encode()
        check(files["compose.yaml"].count(marker) == 1, "Compose 应用引用不匹配。")
        files["compose.yaml"] = files["compose.yaml"].replace(marker, ("image: " + ref).encode())
    for name, expected in DEPLOYMENT.items():
        check(hashlib.sha256(files[name]).hexdigest() == expected, "部署文件校验失败：" + name)
    return files


def prepare(target):
    check(not target.is_symlink() and not target.exists(), "目标已存在或为链接，拒绝覆盖。请在原运行目录重试安装。")
    target = target.parent.resolve(strict=True) / target.name
    check(target != ROOT and ROOT not in target.parents, "请选择源码仓库之外的新目录。")
    files = contents()
    target.mkdir(mode=0o700)
    for name, data in files.items():
        with (target / name).open("xb") as stream:
            stream.write(data)
    return target


def main():
    parser = argparse.ArgumentParser(description="从仓库生成独立运行目录，拒绝覆盖已有目录。")
    parser.add_argument("--output", type=Path, default=Path.home() / "knowledge-hub-rc3",
                        help="新目录，默认 ~/knowledge-hub-rc3，父目录须已存在")
    parser.add_argument("--install", action="store_true", help="生成后立即安装")
    parser.add_argument("--port", type=int, help="与 --install 一起指定回环端口")
    parser.add_argument("--local-candidate", action="store_true",
                        help="与 --install 一起使用已导入的候选镜像")
    args = parser.parse_args()
    if args.port is not None and (not args.install or not 1024 <= args.port <= 65535):
        parser.error("--port 需要 --install，且端口须为 1024–65535")
    if args.local_candidate and not args.install:
        parser.error("--local-candidate 需要 --install")
    # SQL and JS bind mounts must be readable by the database containers.
    os.umask(0o022)
    target = prepare(args.output.expanduser())
    print("运行目录已就绪：", target, flush=True)
    install_args = ["--port", str(args.port)] if args.port is not None else []
    if args.local_candidate:
        install_args.append("--local-candidate")
    print("如需重试，请进入该目录运行 " + " ".join(["python3", "install.py", *install_args]), flush=True)
    if args.install:
        os.chdir(target)
        os.execv(sys.executable, [sys.executable, "install.py", *install_args])


if __name__ == "__main__":
    try:
        main()
    except (OSError, RuntimeError, ValueError, KeyError, TypeError):
        sys.exit("准备失败，请核对完整源码、路径、父目录权限及可用空间。不会覆盖已有文件。")
