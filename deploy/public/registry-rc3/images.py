"""Use a new credential-free Docker CLI configuration for each run."""
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile

HERE = Path(__file__).resolve().parent
VERSION = "1.0.0-rc.3"
REPO = "docker.io/yangjia8620/knowledge-hub"
PLATFORM = "linux/amd64"
TAGS = {name: name + "-" + VERSION for name in ("backend", "frontend")}
LOCK_SHA = "0b85feead2efdd8dcada3104f6e25d757a33c690ae67579fc351ac2476deccfa"
COMPOSE_SHA = "71d3a1a9dcffed467fb67d061256deeb561cda03215758e4d6f6c5ff17af29be"
DEPLOYMENT = {
    "compose.yaml": COMPOSE_SHA,
    "init.js": "30c80d12024d506807fccf99a85ba6b79f220c2a4311e0b660557d2ae7a949d4",
    "init.sql": "76b90c994ab247e02eee7a7211dc20bba4e2d12e3aed904acee6c18504679522",
}
DOCKER = shutil.which("docker")
DOCKER_ENV = {}
SESSION = None


def check(ok, message):
    if not ok:
        raise SystemExit(message)


def docker(*args, timeout=30, env=None, required=True):
    proc = subprocess.run([DOCKER, *args], cwd=HERE, env=env or DOCKER_ENV,
                          stdin=subprocess.DEVNULL, capture_output=True, timeout=timeout)
    if proc.returncode:
        check(not required, "Docker 操作失败，请检查本机引擎、资源、网络或权限。")
        return None
    return proc.stdout.decode().strip()


def local_engine():
    global SESSION
    check(DOCKER, "未找到 Docker CLI。")
    # Read the local socket endpoint only. No inherited Docker CLI environment.
    endpoint = docker("context", "inspect", "--format", "{{.Endpoints.docker.Host}}",
                      env={"HOME": str(Path.home()), "PATH": os.defpath})
    check(endpoint.startswith("unix:///"), "仅支持本机 Unix socket 引擎。")
    SESSION = tempfile.TemporaryDirectory(prefix="kh-session-")
    home = Path(SESSION.name)
    cfg = home / "config"
    cfg.mkdir()
    # An empty search path for external helpers prevents automatic keychain discovery.
    tools = home / "bin"
    tools.mkdir()
    (tools / "docker").symlink_to(Path(DOCKER).resolve())
    DOCKER_ENV.update(HOME=str(home), PATH=str(tools), DOCKER_HOST=endpoint,
                      DOCKER_CONFIG=str(cfg), COMPOSE_DISABLE_ENV_FILE="1")
    for plugin in (Path("/Applications/Docker.app/Contents/Resources/cli-plugins/docker-compose"),
                   Path.home()/".docker/cli-plugins/docker-compose"):
        if plugin.is_file() and os.access(plugin, os.X_OK):
            (cfg / "cli-plugins").mkdir()
            (cfg / "cli-plugins/docker-compose").symlink_to(plugin.resolve())
            break
    check(docker("info", "--format", "{{.OSType}}") == "linux", "需要 Linux 容器引擎。")


def locked(path, expected):
    check(path.is_file() and not path.is_symlink(), "部署文件缺失。")
    raw = path.read_bytes()
    check(hashlib.sha256(raw).hexdigest() == expected, "部署文件校验失败。")
    return raw


def add_image_option(parser):
    source = parser.add_mutually_exclusive_group()
    source.add_argument("--refresh", dest="source", action="store_const", const="refresh",
                        help="按固定摘要重新联系镜像仓库")
    source.add_argument("--local-candidate", dest="source", action="store_const", const="candidate",
                        help="使用已导入的两个精确摘要候选镜像")


def manifest():
    raw = locked(HERE / "release.json", LOCK_SHA)
    doc = json.loads(raw)
    check(doc["version"] == VERSION and doc["platform"] == PLATFORM and
          doc["repository"] == REPO and set(doc["images"]) == {"backend", "frontend"},
          "发布清单头不匹配。")
    images = {}
    for name, entry in doc["images"].items():
        check(entry["tag"] == TAGS[name] and all(
            re.fullmatch("sha256:[0-9a-f]{64}", entry[k]) for k in
            ("manifestDigest", "imageDigest", "configDigest")), "发布清单条目不匹配。")
        images[REPO + "@" + entry["manifestDigest"]] = entry
    check(len(images) == 2, "发布摘要冲突。")
    return images


def release():
    for name, expected in DEPLOYMENT.items():
        locked(HERE / name, expected)
    return manifest()


def ensure_images(images, source, *, first_install):
    for ref, entry in images.items():
        def inspect():
            return docker("image", "inspect", "--format", "{{.Id}} {{.Os}}/{{.Architecture}}",
                          ref, required=False)
        if source != "candidate" and (first_install or source == "refresh" or not inspect()):
            print("匿名获取 " + entry["tag"] + " @" + entry["manifestDigest"], flush=True)
            result = docker("pull", "--platform", PLATFORM, ref, timeout=1200, required=False)
            check(result is not None, "镜像拉取失败，请检查 Docker Hub 匿名限流、磁盘或网络。")
            reported = re.findall(r"(?m)^Digest: (sha256:[0-9a-f]{64})$", result)
            check(not reported or set(reported) <= {entry["manifestDigest"], entry["imageDigest"]},
                  "镜像拉取摘要与清单不符。")
            if "Already exists" in result or "is up to date" in result:
                print("引擎报告命中本地缓存。")
            else:
                print("拉取完成，底层缓存复用情况以引擎为准。")
        valid = {entry[k] + " " + PLATFORM for k in ("manifestDigest", "imageDigest", "configDigest")}
        check(inspect() in valid, "本地镜像身份或平台不匹配。")
