# Knowledge Hub 1.0.0-rc.3 公开镜像安装指南

需要本机 Linux 容器引擎（本机 Unix socket）、Compose ≥ 2.24 和 Python ≥ 3.9。应用镜像为 linux/amd64，ARM 主机需启用兼容仿真。建议给 Docker 至少 8 GB 内存与 20 GB 可用空间。默认只有前端发布到回环端口 39830。并行验证需使用独立运行目录、空卷、独立浏览器配置及不同端口。

## 准备独立目录

在包含 RC3 入口的完整源码根目录执行。默认安装入口使用本目录的固定摘要配置：

```sh
python3 deploy/public/prepare.py --install
```

只准备不启动时去掉 `--install`，可用 `--output` 指定新目录。需要显式选择 RC3 时，也可以直接调用 `python3 deploy/public/registry-rc3/prepare.py`，参数相同。RC2 的公开入口仍是 `deploy/public/registry/prepare.py`。

若已从可信渠道单独收到部署归档，先校验归档 SHA-256，再解压到新的私有目录：

```sh
shasum -a 256 -c deploy-v1.0.0-rc.3.tar.gz.sha256 &&
mkdir -m 700 "$HOME/knowledge-hub-rc3" &&
tar -xzf deploy-v1.0.0-rc.3.tar.gz -C "$HOME/knowledge-hub-rc3"
```

## 启动

候选测试先校验交接材料中的两个镜像归档 SHA-256。测试引擎需在导入时保留归档的仓库摘要，已在 Docker Desktop 的 containerd 镜像存储上核对。

```sh
docker load -i /path/to/frontend.tar
docker load -i /path/to/backend.tar
cd "$HOME/knowledge-hub-rc3"
python3 install.py --local-candidate --port 39833
```

`--local-candidate` 校验本机候选的仓库摘要、镜像身份和架构。基础服务与 IK 插件照常按锁定值获取。公开安装或在新运行目录中执行 `python3 install.py` 会匿名获取 RC3 前后端固定摘要。安装器验证部署文件，然后用 `--pull never --no-build` 启动。应用和基础服务的引用可在 release.json 与 compose.yaml 核对。

若首次安装中断，在原运行目录带上相同安装参数重试。启动后访问所选回环端口，注册并激活账号，然后执行 `python3 install.py --admin 已注册用户名` 授予首个管理员。可用 `python3 install.py status` 查看状态，使用 `python3 install.py stop` 依次停止服务。再次启动沿用当前项目、私有 .kh 状态和命名卷。应用配置及健康检查说明参见既有 RC2 指南的对应章节。

## 备份与迁移

适用全新安装，以及由原可信环境确认已完成 `GenericPlatformAdmin2026092000000` 迁移的历史库。若历史库状态未知，先由原可信环境核对 TypeORM migrations 表并完成升级。使用 [备份与恢复指南](BACKUP_RESTORE.md) 在同一停机窗口备份完整运行目录和全部八个卷，保留项目、卷归属和 .kh 中的密钥。先在独立环境演练恢复，停止旧栈后再迁移状态，同一数据库与卷仅交由一个版本写入。失败时恢复同一时间点的旧版完整目录、镜像和全部卷。

应用许可见 LICENSE 与 NOTICE，第三方组件和插件见 THIRD_PARTY_NOTICES.md。镜像的 SPDX、许可清单及再分发审阅记录随候选检查材料交付。
