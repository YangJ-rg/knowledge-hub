"""Local Docker helpers. Never forward Compose settings or print command output."""
import argparse
import hashlib
import io
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tarfile
import tempfile

VERSION = "1.0.0-rc.1"
REPO = "docker.io/yangjia8620/knowledge-hub"
PLATFORM = "linux/amd64"
COMPONENT_VERSIONS = {"backend": VERSION, "frontend": VERSION}
SERVICES = tuple(COMPONENT_VERSIONS)
CONTEXTS = {
    "backend": "ae148c8a40fbf0799c8d732705318170cd4dd714793736ebb1dd942e5f0dc1ed",
    "frontend": "3c2cb0e1d45eb0db7ffea4722e4e425db956dade3aa3cd4b2ecf9aa77e882cef",
}


def reference(service):
    return f"{REPO}:{service}-{COMPONENT_VERSIONS[service]}"


HERE = Path(__file__).resolve().parent
DOCKER_ENV = {k: os.environ[k] for k in ("HOME", "PATH") if k in os.environ}


def check(ok, reason):
    if not ok:
        raise SystemExit(reason)


def docker(*args, timeout=30, env=None, required=True):
    result = subprocess.run(["docker", *args], cwd=HERE, env=env or DOCKER_ENV,
                            stdin=subprocess.DEVNULL, capture_output=True, timeout=timeout)
    if result.returncode:
        check(not required, "Docker 操作失败，请检查本机引擎、磁盘和当前权限。")
        return None
    return result.stdout.decode().strip()


def local_engine():
    host = docker("context", "inspect", "--format", "{{.Endpoints.docker.Host}}")
    check(host.startswith("unix://") and docker("info", "--format", "{{.OSType}}") == "linux",
          "需要默认上下文为本机 Unix socket 的 Linux 容器引擎。")


def candidate(path):
    doc = json.loads(path.read_bytes())
    check(doc["schemaVersion"] == 1 and doc["repository"] == REPO and
          doc["version"] == VERSION and doc["platform"] == PLATFORM and
          set(doc["images"]) == set(SERVICES), "候选清单与部署版本不匹配。")
    refs = {}
    for service, data in doc["images"].items():
        ref = reference(service)
        check(data["ref"] == ref and data["platform"] == PLATFORM and
              data["contextSha256"] == CONTEXTS[service] and
              re.fullmatch(r"sha256:[0-9a-f]{64}", data["id"]), "候选镜像记录无效。")
        check(re.fullmatch(r"sha256:[0-9a-f]{64}", data["configDigest"]), "配置摘要无效。")
        refs[ref] = (data["id"], data["configDigest"])
    return refs


def add_image_option(parser):
    parser.add_argument("--archive", dest="source", type=Path, help="同时核验并导入可信应用镜像归档")


def release():
    return candidate(HERE / "candidate.json")


def ensure_images(refs, archive, *, first_install):
    if archive:
        import_archive(archive.resolve(), refs)
    check(not inspect_refs(refs), "缺少预加载应用镜像，请按指南导入。")


def inspect_refs(refs):
    missing = []
    for ref, identities in refs.items():
        result = docker("image", "inspect", "--format", "{{.Id}} {{.Os}}/{{.Architecture}}",
                        ref, required=False)
        if result is None:
            # Distinguish a missing tag from an inspect error.
            present = docker("image", "ls", "--quiet", "--filter",
                             "reference=" + ref.removeprefix("docker.io/"))
            check(not present, f"{ref} 无法核验，停止。")
            missing.append(ref)
        else:
            check(result in {f"{ident} {PLATFORM}" for ident in identities}, f"{ref} 已存在但 ID 或架构不同，拒绝覆盖。")
    return missing


def sha256(path):
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def audit_candidate(path):
    refs = candidate(path)
    directory = path.parent
    images = json.loads(path.read_bytes())["images"]
    sums = {name: sha256(directory / name) for name in ("AUDIT.md", "candidate.json")}
    check(path.name == "candidate.json", "必须使用原候选清单。")
    for service, item in images.items():
        for suffix, field in (("licenses.json", "licensesSha256"), ("spdx.json", "sbomSha256")):
            file = f"{service}.{suffix}"
            sums[file] = sha256(directory / file)
            check(sums[file] == item[field], "SBOM 或许可清单摘要不符。")
        inventory = json.loads((directory / f"{service}.licenses.json").read_bytes())
        check(all(inventory[key] == item[key] for key in ("ref", "id", "configDigest")),
              "许可清单与候选镜像不匹配。")
    expected = "".join(f"{digest}  {name}\n" for name, digest in sorted(sums.items()))
    check((directory / "SHA256SUMS").read_text() == expected, "审计清单校验失败。")
    return refs


def verify_archive(path, refs):
    # Docker save supplies manifest.json. Containerd may also import tags from index.json.
    with tarfile.open(path, "r:") as archive:
        members = {}
        for entry in archive:
            name = entry.name.removeprefix("./")
            check(name not in members and not name.startswith("/") and
                  ".." not in Path(name).parts and (entry.isreg() or entry.isdir()),
                  "归档条目无效。")
            members[name] = entry

        def read(name):
            entry = members[name]
            check(entry.isreg() and entry.size < 16 * 1024 * 1024, "镜像元数据过大。")
            return json.load(archive.extractfile(entry))

        tags = []
        for item in read("manifest.json"):
            config = read(item["Config"])
            check(config["os"] + "/" + config["architecture"] == PLATFORM,
                  "归档内平台不匹配。")
            actual = "sha256:" + hashlib.sha256(archive.extractfile(members[item["Config"]]).read()).hexdigest()
            for tag in item["RepoTags"]:
                name = tag.removeprefix("docker.io/")
                check(refs["docker.io/" + name][1] == actual, "配置摘要不匹配。")
                tags.append(name)
        expected = sorted(ref.removeprefix("docker.io/") for ref in refs)
        check(sorted(tags) == expected, "镜像包标签不匹配。")
        if "index.json" in members:
            indices = read("index.json")["manifests"]
            names = []
            for entry in indices:
                labels = entry.get("annotations", {})
                ref = labels.get("io.containerd.image.name", "").removeprefix("docker.io/")
                tag = labels.get("org.opencontainers.image.ref.name")
                check(ref in expected and tag in (None, ref, "docker.io/" + ref, ref.split(":")[-1]),
                      "OCI 索引标签不匹配。")
                ident, config = refs["docker.io/" + ref]
                check(entry["digest"] == ident and labels.get("config.digest", config) == config,
                      "OCI 清单与可信记录不匹配。")
                names.append(ref)
            check(sorted(names) == expected, "OCI 镜像集合不匹配。")
        if "repositories" in members:
            legacy = [repo.removeprefix("docker.io/") + ":" + tag
                      for repo, tags in read("repositories").items() for tag in tags]
            check(sorted(legacy) == expected, "历史标签不匹配。")


def load_missing(path, missing, refs):
    if len(missing) == len(refs):
        docker("image", "load", "--input", str(path), timeout=1800)
        return
    # Keep only missing tags in both OCI and Docker views of the validated archive.
    wanted = missing[0].removeprefix("docker.io/")
    with tempfile.NamedTemporaryFile() as partial:
        with tarfile.open(path, "r:") as source, tarfile.open(fileobj=partial, mode="w") as dest:
            for member in source:
                file = source.extractfile(member) if member.isfile() else None
                name = member.name.removeprefix("./")
                if name in ("manifest.json", "index.json", "repositories"):
                    doc = json.load(file)
                    if name == "manifest.json":
                        doc = [row for row in doc if any(
                            tag.removeprefix("docker.io/") == wanted for tag in row["RepoTags"])]
                        for row in doc:
                            row["RepoTags"] = [wanted]
                    elif name == "index.json":
                        doc["manifests"] = [row for row in doc["manifests"] if
                            row["annotations"]["io.containerd.image.name"].removeprefix("docker.io/") == wanted]
                    else:
                        repo, tag = wanted.split(":")
                        doc = {repo: {tag: value[tag]} for key, value in doc.items()
                               if key.removeprefix("docker.io/") == repo and tag in value}
                    data = json.dumps(doc).encode()
                    file = io.BytesIO(data)
                    member.size = len(data)
                dest.addfile(member, file)
        partial.flush()
        verify_archive(Path(partial.name), {missing[0]: refs[missing[0]]})
        check(inspect_refs(refs) == missing, "镜像标签已改变，请重新核验。")
        docker("image", "load", "--input", partial.name, timeout=1800)


def main():
    parser = argparse.ArgumentParser(description="双应用镜像本机转移，需可信部署清单。")
    parser.add_argument("action", choices=("save", "load"))
    parser.add_argument("archive", type=Path)
    parser.add_argument("--candidate", type=Path, default=HERE / "candidate.json")
    args = parser.parse_args()
    local_engine()
    path = args.archive.resolve()
    checksum = Path(str(path) + ".sha256")
    refs = audit_candidate(args.candidate) if args.action == "save" else candidate(args.candidate)
    if args.action == "save":
        check(not inspect_refs(refs), "缺少候选镜像。")
        check(not path.exists() and not checksum.exists(), "归档或校验文件已存在。")
        with path.open("xb") as dest:
            subprocess.run(["docker", "image", "save", *refs], env=DOCKER_ENV,
                           stdout=dest, stderr=subprocess.DEVNULL, check=True, timeout=1800)
        verify_archive(path, refs)
        check(not inspect_refs(refs), "导出期间镜像发生变化。")
        with checksum.open("x") as stream:
            stream.write(f"{sha256(path)}  {path.name}\n")
        print("已导出并核验两张应用镜像。")
        return
    import_archive(path, refs)


def import_archive(path, refs):
    checksum = Path(str(path) + ".sha256")
    digest = sha256(path)
    check(checksum.read_text().strip() == f"{digest}  {path.name}" and
          (HERE / "images.sha256").read_text().strip() == digest, "镜像包校验失败。")
    verify_archive(path, refs)
    missing = inspect_refs(refs)
    if missing:
        load_missing(path, missing, refs)
        check(not inspect_refs(refs), "导入后缺少镜像。")
        print("导入成功，ID 和平台已核验。")
    else:
        print("两张镜像 ID 和平台均匹配，跳过加载。")


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError, tarfile.TarError):
        sys.exit("镜像操作失败，请检查文件格式、空间、引擎和版本。")
