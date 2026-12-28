"""Install or operate one local, isolated Knowledge Hub stack. Python >= 3.9."""
import argparse
import fcntl
import hashlib
import json
import os
import re
import secrets
import socket
import subprocess
import tarfile
import sys
from pathlib import Path
from urllib.parse import urlsplit
from urllib.request import ProxyHandler, build_opener

sys.dont_write_bytecode = True
# The local packager and registry preparer each supply their own images.py.
from images import HERE, DOCKER_ENV, add_image_option, check, docker, ensure_images, local_engine, release

STATE = HERE / ".kh"
CONFIG = STATE / "state.json"
KEYS = ("PG", "MONGO", "ROOT", "AMQP", "REDIS", "ES", "JWT", "MODEL", "ACCESS", "STORAGE")
IK = "https://release.infinilabs.com/analysis-ik/stable/elasticsearch-analysis-ik-8.17.0.zip"
IK_SHA = "8426e752b16efacc13a7098ca84b08a61a163d1778570697636f45efeffe4c1a"
INFRA = ("postgres", "mongodb", "rabbitmq", "redis", "es", "rustfs")
VOLUMES = ("postgres", "mongodb", "mongoconfig", "rabbitmq", "redis", "elastic", "rustfs", "repositories")


def validate(state):
    check(set(state) == {"project", "port", "owner", "mineru", "keys"} and
          re.fullmatch(r"kh[a-z0-9]{3,28}", state["project"]) and
          type(state["port"]) is int and 1024 <= state["port"] <= 65535 and
          re.fullmatch("[0-9a-f]{32}", state["owner"]), "项目、端口或配置格式不正确。")
    if state["mineru"]:
        uri = urlsplit(state["mineru"])
        check(re.fullmatch(r"https?://[A-Za-z0-9._:/-]+", state["mineru"]) and
              uri.hostname and uri.port != 0, "MinerU 需要不含凭据的 HTTP(S) 服务地址。")
    values = state["keys"]
    check(set(values) == set(KEYS) and len(set(values.values())) == len(KEYS) and
          all(re.fullmatch("[0-9a-f]{20}" if k == "ACCESS" else "[0-9a-f]{64}", v)
              for k, v in values.items()), "凭据缺失、格式错误或重复，请从备份恢复。")


def private(path, mode):
    st = path.lstat()
    check(not path.is_symlink() and st.st_uid == os.getuid() and st.st_mode & 0o777 == mode,
          "配置所有者或权限异常。需要当前用户所有的私有目录 0700 和文件 0600。")


def settings(args):
    for name in ("compose.yaml", "init.sql", "init.js"):
        path = HERE / name
        check(path.is_file() and not path.is_symlink() and path.stat().st_size,
              "请在独立空目录完整解包，缺少 " + name)
    if CONFIG.is_symlink() or CONFIG.exists():
        private(CONFIG, 0o600)
        state = json.loads(CONFIG.read_bytes())
        validate(state)
        for name in ("project", "port", "mineru"):
            requested = getattr(args, name)
            check(requested is None or requested == state[name], "参数与已有配置冲突，未覆盖。")
        return state
    check(args.action == "install" and not args.admin and
          not any(f.name != "lock" for f in STATE.iterdir()) and not (HERE / ".env").exists(), "配置缺失，请检查安装目录或恢复备份。")
    state = {"owner": secrets.token_hex(16), "project": args.project or "kh" + secrets.token_hex(6),
             "port": args.port if args.port is not None else 39830, "mineru": args.mineru or "",
             "keys": {k: secrets.token_hex(10 if k == "ACCESS" else 32) for k in KEYS}}
    validate(state)
    return state


def resources(state):
    project = state["project"]
    owner = state["owner"]
    seen = set()
    frontend = False
    for kind in ("container", "volume", "network"):
        flag = ["-a"] if kind == "container" else []
        field = ".Names" if kind == "container" else ".Name"
        # Limit results to project names and Compose labels. Do not read other environments.
        items = set()
        for selector in ("name=" + project, "label=com.docker.compose.project=" + project):
            items.update(docker(kind, "ls", *flag, "--filter", selector, "--format",
                                "{{" + field + "}}").splitlines())
        for name in items:
            labels = ".Config.Labels" if kind == "container" else ".Labels"
            fmt = ('{{index ' + labels + ' "com.docker.compose.project"}}|'
                   '{{index ' + labels + ' "io.knowledgehub.install"}}')
            if kind == "container":
                fmt += '|{{index .Config.Labels "com.docker.compose.service"}}|{{.State.Running}}'
            parts = docker(kind, "inspect", "--format", fmt, name).split("|")
            if parts[0] != project and not name.startswith((project + "_", project + "-")) and name != project:
                continue
            check(CONFIG.exists() and parts[:2] == [project, owner],
                  "项目名、网络、卷或容器冲突。请在全新目录选用其他 --project。")
            if kind == "volume":
                seen.add(name)
            if kind == "container" and parts[2:] == ["frontend", "true"]:
                bindings = docker("port", name, "80/tcp")
                frontend = bindings == f"127.0.0.1:{state['port']}"
    if (STATE / "installed").exists():
        check(all(project + "_" + v in seen for v in VOLUMES),
              "原有持久卷缺失，拒绝创建空卷，请恢复原安装及完整数据。")
    return frontend


def plugin(source):
    target = STATE / "ik.zip"
    check(not target.is_symlink(), "IK 路径不能为符号链接。")
    if target.exists():
        data = target.read_bytes()
    elif source:
        data = source.read_bytes()
    else:
        print("下载并核验上游 IK 8.17.0…", flush=True)
        with build_opener(ProxyHandler({})).open(IK, timeout=45) as response:
            data = response.read(8 * 1024 * 1024)
    check(hashlib.sha256(data).hexdigest() == IK_SHA, "IK 校验失败，请核对版本、来源和缓存。")
    if not target.exists():
        # Non-secret archive, read by UID 1000 through a read-only single-file bind.
        old = os.umask(0o022)
        try:
            with target.open("xb") as stream:
                stream.write(data)
        finally:
            os.umask(old)


def operate(args):
    refs = release()
    state = settings(args)
    live = resources(state)
    env = dict(DOCKER_ENV, COMPOSE_DISABLE_ENV_FILE="1", KH_OWNER=state["owner"],
               KH_PORT=str(state["port"]), KH_IK_SHA=IK_SHA, KH_MINERU=state["mineru"],
               KH_MINERU_ENABLED=str(bool(state["mineru"])).lower())
    env.update({"KH_" + key: value for key, value in state["keys"].items()})

    def compose(*cmd, **kwargs):
        return docker("compose", "--env-file", os.devnull, "-f", str(HERE / "compose.yaml"),
                      "-p", state["project"], *cmd, env=env, **kwargs)

    def status():
        print(compose("ps", "-a", "--format", "{{.Service}} {{.State}} {{.Health}}")
              or "无本项目容器。")

    check(compose("config", "--quiet", required=False) is not None, "Compose 配置校验失败。")
    if args.action == "status":
        return status()
    if args.action == "stop":
        # Close ingress before the application. Keep its dependencies available
        # until it exits, including when a previous stop was interrupted.
        compose("stop", "-t", "30", "frontend", timeout=90)
        compose("stop", "-t", "120", "backend", timeout=180)
        compose("stop", "-t", "120", *INFRA, timeout=840)
        abnormal = []
        for service in ("frontend", "backend", *INFRA):
            for container in compose("ps", "-a", "-q", service).splitlines():
                result = docker(
                    "container", "inspect", "--format",
                    "{{.State.Status}} {{.State.ExitCode}} {{.State.OOMKilled}}",
                    container,
                ).split()
                if result not in (["created", "0", "false"],
                                  ["exited", "0", "false"],
                                  ["exited", "143", "false"]):
                    abnormal.append(f"{service}: {' '.join(result)}")
        if abnormal:
            print("\n".join(abnormal), file=sys.stderr)
            sys.exit("停机出现异常退出或容器仍在运行。请查明原因后再制作冷备份。")
        return status()
    if args.admin:
        check(re.fullmatch(r"[A-Za-z0-9_一-龥-]{3,64}", args.admin), "请提供合法用户名。")
        result = compose("exec", "-T", "backend", "node", "dist/scripts/grant-platform-admin.js",
                         args.admin, required=False)
        check(result is not None, "授予失败，请核对服务、用户名和账号激活状态。")
        print("指定账号已授权，请重新登录，权限缓存最长 60 秒。")
        return
    if not live:
        with socket.socket() as sock:
            try:
                # A just-stopped local proxy can leave a TCP connection in TIME_WAIT.
                sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
                sock.bind(("127.0.0.1", state["port"]))
            except OSError:
                sys.exit("回环端口不可用，请检查占用或在首次安装时指定 --port。")

    images = set(compose("config", "--images").splitlines())
    infra = images - set(refs)
    check(set(refs) <= images and len(infra) == len(INFRA) and
          all(re.fullmatch("[a-z0-9./-]+@sha256:[0-9a-f]{64}", ref) for ref in infra),
          "镜像集合或依赖摘要无效。")
    ensure_images(refs, args.source, first_install=not (STATE / "installed").exists())
    if not CONFIG.exists():
        with CONFIG.open("x") as stream:
            json.dump(state, stream)
    plugin(args.ik)
    for ref in sorted(infra):
        if not docker("image", "inspect", "--format", "{{.Id}}", ref, required=False):
            print("获取依赖 " + ref.split("@")[0], flush=True)
            check(docker("pull", ref, timeout=1200, required=False) is not None,
                  "依赖获取失败，请检查网络、磁盘及架构。")

    resources(state)
    print(f"启动 {state['project']} 并等待全部健康检查…", flush=True)
    try:
        result = compose("up", "-d", "--pull", "never", "--no-build", "--wait",
                         "--wait-timeout", str(args.timeout), required=False, timeout=args.timeout + 60)
    except subprocess.TimeoutExpired:
        result = None
    if result is None:
        status()
        sys.exit("启动或等待健康失败。按指南排查服务状态后原目录重试，勿重置卷和密钥。")
    if not (STATE / "installed").exists():
        (STATE / "installed").touch(exist_ok=False)
    print(f"服务就绪 http://127.0.0.1:{state['port']}/")


def main():
    parser = argparse.ArgumentParser(description="Knowledge Hub 独立部署")
    parser.add_argument("action", nargs="?", choices=["install", "status", "stop"], default="install")
    add_image_option(parser)
    parser.add_argument("--admin", help="授予已注册的激活账号平台管理员权限")
    parser.add_argument("--project", help="kh 开头的 5–30 位小写字母或数字，默认随机")
    parser.add_argument("--port", type=int)
    parser.add_argument("--mineru", help="可选的外接 MinerU 服务地址")
    parser.add_argument("--ik", type=Path, help="由用户提供的 IK 8.17.0 zip")
    parser.add_argument("--timeout", type=int, default=360)
    args = parser.parse_args()
    check(not args.source or (args.action == "install" and not args.admin), "镜像参数仅适用于安装。")
    check(30 <= args.timeout <= 3600 and (args.admin is None or
          (args.admin.strip() and args.action == "install")), "超时或授权参数无效。")
    check((HERE / "init.js").is_file() and (HERE / "init.sql").is_file(),
          "请先生成独立运行目录或解包，再运行安装器。")
    os.umask(0o077)
    local_engine()
    version = docker("compose", "version", "--short")
    check(tuple(map(int, version.lstrip("v").split(".")[:2])) >= (2, 24), "需要 Docker Compose ≥ 2.24。")
    STATE.mkdir(exist_ok=True)
    private(STATE, 0o700)
    with os.fdopen(os.open(STATE / "lock", os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600), "r+") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        operate(args)


if __name__ == "__main__":
    try:
        main()
    except BlockingIOError:
        sys.exit("安装目录已有操作正在运行。")
    except (OSError, TypeError, ValueError, KeyError, tarfile.TarError, subprocess.SubprocessError):
        sys.exit("操作失败，请检查 Docker、安装文件、网络、权限和磁盘，敏感输出已隐藏。")
