# Knowledge Hub 使用与部署指南

[简体中文](README.md) · [English](README.en.md)

上传一份差旅住宿标准 Excel，审核并发布后，通过知识图谱、智能搜索和 AI 问答查找杭州的住宿限额，再展开引用核对工作表原文。

![Knowledge Hub 15 秒演示：上传、审核、发布和索引，图谱展开、路径和授权证据，搜索、问答和引用，以及 Agent 日志、MCP 调用、Skill 和质量评估](docs/images/knowledge-hub-demo.gif)

**[15帧操作指南](#demo-frames)**

<a name="demo-frames"></a>
<a name="excel"></a>
<a name="hands-on"></a>

## 15帧操作指南

[01 上传工作簿](#upload) · [02 审核工作簿](#review) · [03 发布工作簿](#publish) · [04 查看索引](#indexing) · [05 定位并展开邻点](#graph-exploration) · [06 选择有向路径](#graph-path) · [07 打开授权证据](#graph-evidence) · [08 搜索住宿限额](#search-demo) · [09 在问答里索取依据](#qa-demo) · [10 展开引用](#citation) · [11 查看 Agent 请求详情](#agent-logs) · [12 查看 MCP 调用回执](#mcp-skill) · [13 发布私有 Skill](#skill-workflow) · [14 在问答中选用 Skill](#skill-invoke) · [15 查看质量评估结果](#quality-evaluation)

成片串联三组合成数据：杭州住宿工作簿、星港货运图谱和演示灯笼库存。图谱和 Skill 步骤使用已验收的本地源码候选。[公开 RC3 安装器](deploy/public/registry-rc3/README.md)仍拉取已发布的镜像，镜像未包含新版图谱操作或 Skill 审计修复。图谱演示关系采用合成投影夹具，证据来自已索引原文；回答和向量使用本地模拟模型，MCP 通过真实本地协议返回合成库存，Langfuse 使用隔离协议模拟器。

开始前请按[公开镜像安装指南](deploy/public/registry-rc3/README.md)部署并配置向量模型和回答模型。下方实拍使用合成的 `差旅住宿标准.xlsx` 和 `差旅管理规定.md`，回答由本地模拟模型生成。仓库另附的 `travel-policy.xlsx` 对应独立的上海示例。

> 补充图片为源码候选 `d681e8b` 的真实中文前端，使用合成本地只读接口替身，只展示控件和预设状态。补图未提交写入、后端工具调用或生成 Key。实际结果以原步骤图为准；补图不作为公开 RC3、后端成功或门禁通过的证据。390 像素窄屏下可点击图片，打开原图查看细字。

<a name="upload"></a>

### 01 上传工作簿

**画面所见**  工作簿成为仅本人可见的待审核草稿。

**操作步骤**

使用具有 `document:create` 权限的账号进入顶部「知识管理」，选择左侧「我的文档」，点击「文件上传」，选择 Excel 工作簿并提交。实拍使用「差旅资料上传员」账号，上传后列表出现 `差旅住宿标准.xlsx`，文档状态为「草稿」，审核状态为「待审核」，权限范围为「仅本人可见」。

[![我的文档中，差旅住宿标准.xlsx 的文档状态为草稿、审核状态为待审核](docs/images/knowledge-hub-demo-01-upload.png)](docs/images/knowledge-hub-demo-01-upload.png)

<a name="review"></a>

### 02 审核工作簿

**画面所见**  审核工作台显示已通过。

**操作步骤**

切换到具有 `document:review` 权限的账号，进入「知识管理 → 审核工作台」。在文档审核列表中找到待审核的「差旅住宿标准」，可先点击该行的「下载源文件」核查内容，再点击「通过」。实拍使用「差旅资料审核员」账号，工作簿在「已通过」筛选结果中显示为「已通过」。

[![审核工作台显示差旅住宿标准已通过](docs/images/knowledge-hub-demo-02-review.png)](docs/images/knowledge-hub-demo-02-review.png)

<a name="publish"></a>

### 03 发布工作簿

**画面所见**  状态为已发布，构建详情入口可用。

**操作步骤**

用有 `document:publish` 权限的原上传账号回到「知识管理 → 我的文档」。在工作簿行右侧打开「更多」（…），选择「发布文档」并确认。界面提示「文档已发布」，该行的文档状态变为「已发布」，构建记录列出现「查看详情」。

[![我的文档显示工作簿已发布，构建记录可查看详情](docs/images/knowledge-hub-demo-03-publish.png)](docs/images/knowledge-hub-demo-03-publish.png)

<a name="indexing"></a>

### 04 查看索引

**画面所见**  全文、向量和图谱构建均显示完成。

**操作步骤**

用上传账号在「我的文档」找到工作簿，在「构建记录」列点击「查看详情」。等后台构建完成后，实拍中的「全文索引」「向量索引」「知识图谱」均显示「完成」。确认这些状态后再继续查询。

[![构建记录展开后显示全文索引、向量索引和知识图谱均已完成](docs/images/knowledge-hub-demo-04-index.png)](docs/images/knowledge-hub-demo-04-index.png)

<a name="graph-exploration"></a>

### 05 定位并展开邻点

**画面所见**  银桥枢纽的邻点与连边高亮，按钮显示「邻点已展开」。该样本新增关系为 0。

**操作步骤**

1. 使用具有全局图谱查看权限（`graph:global_view`）且能读取示例文档的账号，打开「知识图谱 → 全局图谱」。先用页面顶部的关键词、来源或分类取得子图，再用画布上的「搜索节点」定位当前可见节点。点击节点会高亮其相邻节点及连边。选择「展开邻点」加载当前查询范围内的一跳邻点，已在图中的关系不会重复追加。显示「邻点已展开」且新增 0 条时，先核对邻点是否已经在图中。
2. 在画布「筛选」中组合选择实体类型和关系类型，核对剩余节点和连边。找不到先前的节点时可「清除筛选」。

   [![实体与关系类型组合筛选](docs/images/readme-ui/05-graph-combined-filters.png)](docs/images/readme-ui/05-graph-combined-filters.png)

   *实体与关系类型组合筛选。源码候选界面预览，使用本地只读接口替身。中文界面。*

   选中节点后，在「更多」内点击「查看局部」，只看其已加载的一跳邻域；「退出局部」返回当前子图。

   [![银桥枢纽的局部视图与退出入口](docs/images/readme-ui/05-graph-neighborhood.png)](docs/images/readme-ui/05-graph-neighborhood.png)

   *银桥枢纽的局部视图与退出入口。源码候选界面预览，使用本地只读接口替身。中文界面。*

   「全屏」扩大画布。

   [![全屏画布和退出全屏按钮](docs/images/readme-ui/05-graph-fullscreen.png)](docs/images/readme-ui/05-graph-fullscreen.png)

   *全屏画布和退出全屏按钮。源码候选界面预览，使用本地只读接口替身。中文界面。*

   「复位视图」恢复平移和缩放，筛选和路径有各自的清除按钮。

[![展开邻点后的选中节点与连边](docs/images/knowledge-hub-frame-05-graph-expanded.png)](docs/images/knowledge-hub-frame-05-graph-expanded.png)

*展开邻点后的选中节点与连边。 取自已验 GIF 第 05 帧的界面裁图。*

<a name="graph-path"></a>

### 06 选择有向路径

**画面所见**  青岚货港经银桥枢纽到暮星仓站，两条有向关系高亮。

**操作步骤**

打开「更多 → 探索路径」，从当前可见节点选择不同的起点和终点，也可在选中节点后用「设为起点」或「设为终点」。例如在有对应投影的合成图谱中，从青岚货港到暮星仓站，经银桥枢纽会高亮两条有向关系。搜索只在当前加载且筛选后可见的子图中按边方向找最短路径。若端点被隐藏或当前子图没有路径，可清除筛选、展开邻点或退出局部；反向关系需要独立存在。

[![两节点之间的有向路径](docs/images/knowledge-hub-frame-06-graph-path.png)](docs/images/knowledge-hub-frame-06-graph-path.png)

*两节点之间的有向路径。 取自已验 GIF 第 06 帧的界面裁图。*

<a name="graph-evidence"></a>

### 07 打开授权证据

**画面所见**  青岚货港到银桥枢纽的关系打开授权来源抽屉。

**操作步骤**

点击连边、路径中的关系，或在「选择关系」后点击「查看原文」，核对证据抽屉的来源片段。原文需要当前账号具备来源文档读取权限；看不到证据时检查授权和关系是否有来源。打开「更多」导出 PNG 或 SVG，范围为当前视口内可见且经重新授权的子图和标签。若范围或权限变化，重新加载并确认当前视图后再导出。

[![更多菜单中的复位与 PNG/SVG 导出范围](docs/images/readme-ui/07-graph-view-export-controls.png)](docs/images/readme-ui/07-graph-view-export-controls.png)

*更多菜单中的复位与 PNG/SVG 导出范围。源码候选界面预览，使用本地只读接口替身。中文界面。*

[![打开关系证据并查看授权原文](docs/images/knowledge-hub-frame-07-graph-authorized-evidence.png)](docs/images/knowledge-hub-frame-07-graph-authorized-evidence.png)

*打开关系证据并查看授权原文。 取自已验 GIF 第 07 帧的界面裁图。*

<a name="search-demo"></a>

### 08 搜索住宿限额

**画面所见**  杭州查询返回五条结果，首条片段显示 450。

**操作步骤**

用有搜索权限（`search:module_view`）及文档读取权限的账号点击顶部「智能搜索」，输入 `杭州 住宿限额` 并点击「搜索」。实拍沿用上传账号，返回 5 条结果。首条 `差旅住宿标准.xlsx` 的片段显示了单位「元/人/晚」和杭州的数值 450。

[![智能搜索返回 5 条结果，首条工作簿片段显示杭州 450](docs/images/knowledge-hub-demo-06-search.png)](docs/images/knowledge-hub-demo-06-search.png)

<a name="qa-demo"></a>

### 09 在问答里索取依据

**画面所见**  模拟模型回答 450 元/人/晚，并附一条来源。

**操作步骤**

用有 `chat:module_view`（进入问答模块）、`chat:module_use`（发问）及文档读取权限的账号打开「AI智能问答」，点击左侧「新建会话」，在输入框下将「知识范围」设为「文档」。输入「杭州每晚住宿限额是多少？请给出《差旅住宿标准》的依据。」并点击「发送」。实拍沿用上传账号，本地模拟模型回答 **450 元/人/晚**，并显示一条参考来源。

[![AI 问答显示杭州住宿限额为每人每晚 450 元，并提供一条引用](docs/images/knowledge-hub-demo-07-answer.png)](docs/images/knowledge-hub-demo-07-answer.png)

<a name="citation"></a>

### 10 展开引用

**画面所见**  抽屉定位到工作表 A1:C4，并高亮杭州 450。

**操作步骤**

用同一问答账号展开答案下的「参考来源 1」，在「差旅住宿标准」来源卡上点击「展开引用」。右侧抽屉的「正文引用」显示工作表「住宿标准」及单元格范围 **A1:C4**。核对表头「住宿限额（元/人/晚）」和高亮的杭州一行，确认合成数据中的限额为 **450 元/人/晚**。

[![引用抽屉显示工作表住宿标准的 A1:C4，并高亮含有杭州 450 的证据](docs/images/knowledge-hub-demo-08-citation.png)](docs/images/knowledge-hub-demo-08-citation.png)

<a name="agent-logs"></a>

### 11 查看 Agent 请求详情

**画面所见**  库存问答记录显示完成、耗时及所用模拟模型。

**操作步骤**

有 `agent:audit_read` 权限的账号可打开「系统管理 → Agent 日志监控」(`#/system/agent-audit`)。完成合成库存问答后按日期、请求 ID 或会话 ID 找到对应记录。

[![Agent 日志的日期、请求 ID 与会话 ID 筛选](docs/images/readme-ui/11-agent-filter-controls.png)](docs/images/readme-ui/11-agent-filter-controls.png)

*Agent 日志的日期、请求 ID 与会话 ID 筛选。源码候选界面预览，使用本地只读接口替身。中文界面。*

展开详情核对状态、耗时及实际记录的调用步骤。普通账号只看自己的记录；平台管理员可查看该隔离环境的记录。找不到时先清除状态和慢请求过滤，核对登录账号与时段。没有 Langfuse 链接时，仍可查看本地日志；演示中不要导出或展示真实日志。

[![请求详情中的状态和耗时](docs/images/knowledge-hub-frame-11-agent-audit.png)](docs/images/knowledge-hub-frame-11-agent-audit.png)

*请求详情中的状态和耗时。 合成数据隔离实拍原图。*

<a name="mcp-skill"></a>

### 12 查看 MCP 调用回执

**画面所见**  真实本地协议工具返回 47 件合成库存。

**操作步骤**

1. 打开「系统管理 → MCP」(`#/system/mcp`)。点击「添加 MCP 服务」，填写后端可达且已获授权的 Streamable HTTP 服务端点。

   [![添加 Streamable HTTP 服务的表单与端点输入](docs/images/readme-ui/12-mcp-add-form.png)](docs/images/readme-ui/12-mcp-add-form.png)

   *添加 Streamable HTTP 服务的表单与端点输入。源码候选界面预览，使用本地只读接口替身。中文界面。*

   实拍使用「合成仓库」服务，仅允许只读工具 `warehouse_stock`。本步骤按操作核对权限：查看服务和工具目录需 `mcp:service_read`，新增或编辑服务需 `mcp:service_manage`，发现工具、测试连接和同步工具需 `mcp:service_test`，实际调用工具需 `mcp:service_use`。

   [![合成服务的只读工具允许列表与保存入口](docs/images/readme-ui/12-mcp-allowlist-form.png)](docs/images/readme-ui/12-mcp-allowlist-form.png)

   *合成服务的只读工具允许列表与保存入口。源码候选界面预览，使用本地只读接口替身。中文界面。*

   保存后点击「测试」，再点「同步工具」，核对目录中有一个获准的只读工具。

   [![合成服务行的测试与同步工具入口](docs/images/readme-ui/12-mcp-test-sync-controls.png)](docs/images/readme-ui/12-mcp-test-sync-controls.png)

   *合成服务行的测试与同步工具入口。源码候选界面预览，使用本地只读接口替身。中文界面。*

   在 AI 问答输入「请调用 warehouse_stock 工具查询演示灯笼库存」。到 Agent 日志打开对应请求详情，查看工具输入及回执，实拍返回合成库存 47 件。测试成功但目录没有工具时，检查同步状态及允许列表。普通用户只管理自己的服务。

[![MCP 工具返回 47 件合成库存](docs/images/knowledge-hub-frame-12-mcp-call.png)](docs/images/knowledge-hub-frame-12-mcp-call.png)

*MCP 工具返回 47 件合成库存。 合成数据隔离实拍原图。*

<a name="skill-workflow"></a>

### 13 发布私有 Skill

**画面所见**  私有库存 Skill 显示「已发布」、版本 1。

**操作步骤**

1. 在已验收的本地源码候选中打开「系统管理 → Skill」(`#/system/skills`)，点击「创建 Skill」。以所有者账号新建私有 Skill，绑定可读取的已发布合成库存文档和上一步已获准的 `warehouse_stock`。说明可写「先读取合成库存资料，核对库存时仅调用 warehouse_stock」。

   [![创建私有 Skill 并绑定演示文档和工具](docs/images/readme-ui/13-skill-create-form.png)](docs/images/readme-ui/13-skill-create-form.png)

   *创建私有 Skill 并绑定演示文档和工具。源码候选界面预览，使用本地只读接口替身。中文界面。*

   保存后确认列表显示草稿、版本 1，最近审计有 `created`。
2. 用同一所有者账号直接发布新建草稿并确认，检查状态为「已发布」、版本仍为 1，并有 `published` 审计。发布后可选练习：点击列表中的「编辑」，例如调整说明。

   [![编辑 Skill 表单中的说明、文档和工具绑定](docs/images/readme-ui/13-skill-edit-form.png)](docs/images/readme-ui/13-skill-edit-form.png)

   *编辑 Skill 表单中的说明、文档和工具绑定。源码候选界面预览，使用本地只读接口替身。中文界面。*

   保存后核对版本增加一次，并产生对应版本的 `updated` 审计。创建、编辑、发布或暂停的业务写入与审计同事务；若审计写失败，刷新确认操作未留下部分状态后，再按原记录重试。

[![Skill 版本 1 已发布](docs/images/knowledge-hub-frame-13-skill-published.png)](docs/images/knowledge-hub-frame-13-skill-published.png)

*Skill 版本 1 已发布。 取自已验 GIF 第 13 帧的界面裁图。*

<a name="skill-invoke"></a>

### 14 在问答中选用 Skill

**画面所见**  问答已选中库存 Skill，实际工具回执为 47 件。

**操作步骤**

回到文档知识库问答，以可使用该私有 Skill、可读绑定文档且可用 MCP 服务的账号选择它，再问「请用 warehouse_stock 核对演示灯笼库存」。确认产生 `resolved` 审计；再展开工具回执核对是否实际调用，实拍返回合成库存 47 件。普通账号不能编辑、发布或查看他人的 Skill 审计，也不能解析他人的私有 Skill。若无法调用，检查发布状态、文档 ACL、服务是否可信且就绪及工具允许列表，再核对问题是否触发工具选择。遇到连接错误，检查后端网络和接口路径，保持现有端点访问策略。

若在隔离副本接续公开 RC3 的一次失败请求，先按原所有者和记录核对 ID、内容、状态和版本。确认已发布时直接在修复候选解析原 ID，仍为草稿时在原 ID 上发布。历史缺失的审计不应通过重复创建或发布补写。

Skill 只编排已授权的文档、工具和回答规则，不能执行用户上传的脚本。即使把 Skill 设为公开，调用仍受文档 ACL 和 MCP 服务及工具权限约束；记忆写入默认关闭。

[![问答选择 Skill 并展示工具回执](docs/images/knowledge-hub-frame-14-skill-call.png)](docs/images/knowledge-hub-frame-14-skill-call.png)

*问答选择 Skill 并展示工具回执。 取自已验 GIF 第 14 帧的界面裁图。*

<a name="quality-evaluation"></a>

### 15 查看质量评估结果

**画面所见**  同步后实测返回结果，关键词和文档召回均为 1.00；模拟 Judge 返回无效 JSON，语义评分缺失，门禁未通过。

**操作步骤**

1. 从顶部「质量评估」(`#/evaluation`) 新建实验。使用具有 `evaluation:module_view` 权限的账号。评估接口的读取、编辑和运行权限在当前实现中归到该模块权限，资源仍按归属检查。普通用户只能访问和操作自己的实验及其运行记录，系统管理员可访问其他用户的实验与运行记录。准备隔离的 Langfuse 项目和可检索的演示文档。公开 RC3 安装默认关闭 Langfuse，需在隔离评估环境由维护者启用并配置后再继续同步和运行。

   [![质量评估的新建实验表单](docs/images/readme-ui/15-evaluation-experiment-form.png)](docs/images/readme-ui/15-evaluation-experiment-form.png)

   *质量评估的新建实验表单。源码候选界面预览，使用本地只读接口替身。中文界面。*
2. 添加启用的测试用例，问题填「Fictional Lantern KH151 的库存 Quantity 是多少？」。该用例通过文档知识库检索库存，参考答案填「47 件」，答案关键词填 `47`，期望文档填 `synthetic-stock`（使用同一夹具时）或实际发布的合成文档标题。

   [![启用的库存用例与参考答案、关键词和预期文档](docs/images/readme-ui/15-evaluation-case-form.png)](docs/images/readme-ui/15-evaluation-case-form.png)

   *启用的库存用例与参考答案、关键词和预期文档。源码候选界面预览，使用本地只读接口替身。中文界面。*

   保存后点击「同步到 Langfuse Dataset」，同步完成再运行实验。

   [![同步 Dataset 和同步前禁用的运行按钮](docs/images/readme-ui/15-evaluation-sync-run-controls.png)](docs/images/readme-ui/15-evaluation-sync-run-controls.png)

   *同步 Dataset 和同步前禁用的运行按钮。源码候选界面预览，使用本地只读接口替身。中文界面。*
3. 从运行记录打开详情，查看每题结果、汇总分数和门禁结论。若无法启动，检查同步是否成功、用例是否启用，以及修改用例后是否重新同步；若结果偏低，先检查文档索引和问答账号的读取权限，再检查期望答案与实际返回。

[![模拟评分数据无效，门禁未通过](docs/images/knowledge-hub-frame-15-evaluation-result.png)](docs/images/knowledge-hub-frame-15-evaluation-result.png)

*模拟评分数据无效，门禁未通过。 合成数据隔离实拍原图。*

[独立上海工作簿示例](examples/travel-policy.xlsx) · [问题与预期答案](examples/travel-policy.md)

## Docker 快速部署

### 从源码检出安装公开 RC3 镜像

在包含 RC3 安装入口的源码检出根目录运行：

```sh
python3 deploy/public/prepare.py --install
```

安装器从 [Docker Hub](https://hub.docker.com/r/yangjia8620/knowledge-hub/tags) 匿名拉取公开的 `frontend-1.0.0-rc.3` 和 `backend-1.0.0-rc.3`，均为 `linux/amd64`，并按 [RC3 清单](deploy/public/registry-rc3/release.json)中的 manifest 摘要固定镜像。此方式无需本地构建、Node.js 或开发用 `.env`。旧检出请使用其自带的安装指南。

- **环境**　Linux 或 macOS、Python ≥ 3.9、本机 Docker Linux 引擎（默认上下文使用 Unix socket）、Compose ≥ 2.24。应用为 `linux/amd64`，ARM 需仿真。首次安装需联网获取镜像和 IK 插件。
- **访问与首管**　打开 [http://127.0.0.1:39830/](http://127.0.0.1:39830/)，注册并激活账号。

[![源码候选的注册表单，字段为空](docs/images/readme-ui/candidate-register.png)](docs/images/readme-ui/candidate-register.png)

*源码候选的注册表单，字段为空。源码候选界面预览，使用本地只读接口替身。中文界面。*

将下方用户名换成实际账号执行授权，最多等待 60 秒后重新登录，在「AI智能问答 → 模型配置」接入自备的 1024 维向量模型和回答模型。

[![源码候选的回答与向量模型配置，密钥为空](docs/images/readme-ui/candidate-model-config.png)](docs/images/readme-ui/candidate-model-config.png)

*源码候选的回答与向量模型配置，密钥为空。源码候选界面预览，使用本地只读接口替身。中文界面。*

```sh
cd "$HOME/knowledge-hub-rc3" && python3 install.py --admin 已注册用户名
```

**日常操作**　运行目录生成后，重试、启动和停止都在该目录执行，无需重新准备。

```sh
cd "$HOME/knowledge-hub-rc3" && python3 install.py
```

用 `python3 install.py status` 查状态，暂停写入后用 `python3 install.py stop` 停止。密钥保存在运行目录的 `.kh`，数据在独立 Docker 命名卷中，请一起加密备份。自定义端口、依赖与恢复见[部署指南](deploy/public/registry-rc3/README.md)。

与旧版共存时，在首次命令后加 `--port 39832`，选用空闲端口并使用独立浏览器会话。RC3 默认使用新的 `$HOME/knowledge-hub-rc3` 目录以及独立项目和卷。已有安装的维护操作应在各自运行目录执行。

如需明确选择历史版本，请使用 [RC2 公开镜像入口](deploy/public/registry/README.md)（RC2 前端、RC1 后端）或 [RC1 本地归档指南](deploy/public/README.md)。下方源码开发环境使用根目录 Compose 和 `.env`。

## 源码开发环境

Knowledge Hub 包含 Vue 前端、NestJS 后端，以及 PostgreSQL、MongoDB、Elasticsearch、Neo4j、RabbitMQ、RustFS、Redis、MinerU 和 Langfuse 等服务。日常开发建议在宿主机运行前后端、用 Docker 运行基础设施；也可以将整个项目交给 Docker Compose 运行。以下命令均在**项目根目录**执行。

## 环境要求

- Node.js 22、pnpm 10（项目 Dockerfile 使用 pnpm 10.33.0）。尚未安装 pnpm 时可通过 Corepack 启用：`corepack enable && corepack prepare pnpm@10.33.0 --activate`。
- Docker Desktop 或 Docker Engine，并确保 Docker daemon 已启动；Docker Compose 2.20 及以上版本（根目录 Compose 使用 `include`）。
- 为多项数据库、Langfuse 和 MinerU 留出足够的内存与磁盘空间。第一次运行需要拉取或构建多个镜像，耗时取决于网络和机器性能。

可用 `node --version`、`pnpm --version`、`docker compose version` 和 `docker info` 检查环境；最后一个命令失败时先启动 Docker。

## 统一环境变量配置

源码模式下，项目根目录的 `.env` 是应用运行时环境变量文件。后端、前端开发服务器、数据库迁移、维护脚本和 Docker Compose 都会读取该文件。请勿在 `knowledge-hub-backend` 或 `knowledge-hub-frontend` 中创建额外的 `.env` 文件。

直接在宿主机开发时，`MONGO_URI`、`RABBITMQ_URL` 等变量使用宿主机地址。Docker Compose 会将对应的 `*_CONTAINER_*` 变量映射为 Docker 服务名，因此同一份根目录 `.env` 可以同时支持宿主机开发和容器部署。

根目录 Compose 项目集成了前端、后端应用镜像以及所需的基础设施服务。前端和后端分别运行在独立容器中，但都通过根目录的同一个多阶段 `Dockerfile` 构建。由于项目在 Elasticsearch 官方镜像中额外安装了 IK 中文分词插件，因此 Elasticsearch 使用单独的自定义镜像。

## 首次配置

第一次运行时在项目根目录创建 `.env`；如果已经有 `.env`，不要覆盖：

```bash
cp .env.example .env
```

将 `.env` 中所有必填但为空的密码、密钥和连接地址补充完整；缺失时 Compose 会拒绝启动。不要提交 `.env` 或将真实密钥写入 `.env.example`。重点检查：

- 将 `JWT_SECRET` 设置为长度不少于 32 个字符的随机密钥，并为 `MODEL_CONFIG_ENCRYPTION_KEY` 设置独立密钥。
- 使用 `openssl rand -hex 32` 生成 `LANGFUSE_ENCRYPTION_KEY`，并设置 Langfuse 初始化账号密码及其他密钥。
- 修改 PostgreSQL、MongoDB、Elasticsearch、Neo4j、Redis、RabbitMQ 和对象存储的账号密码；数据库已有持久化数据时，仅修改 `.env` 不会自动修改数据库内原有账号密码。
- 保持宿主机连接地址及其对应的 `*_CONTAINER_*` 容器连接地址使用相同的账号和密码。
- 如果 URL 密码中包含保留字符，需要对密码部分进行百分号编码。
- 如需真实模型生成和文档向量检索，配置相应服务商的 `ANSWER_LLM_API_KEY`、`EMBEDDING_API_KEY` 等参数；示例配置的 `ANSWER_LLM_ENABLED=false`，未启用或未配置模型时不能期待完整的模型问答能力。MCP 也默认关闭，使用前需按需启用并在系统管理中配置服务。
- 如需将场景化 MCP 应用开放给外部客户端，在 `.env` 设置 `MCP_ENABLED=true`、`MCP_SERVER_ENABLED=true`，并设置外部客户端实际可访问的 `MCP_PUBLIC_BASE_URL`。本地开发可使用 `http://127.0.0.1:3000`；生产环境应填写 HTTPS 网关域名，例如 `https://knowledge.example.com`。

### 源码模式首次初始化 MongoDB

已初始化的卷沿用原账号、密码和 URI，无需改动。空卷首次启动需额外提供独立的应用密码。使用权限为 0600 的私有文件（以下以 `$HOME/.kh-mongo-init` 为例）保存 `MONGO_APP_USER`（默认 `knowledge_hub_user`）和 `MONGO_APP_PASSWORD` 原文，密码须与 Mongo root 密码不同。请在密码管理器生成并保存随机值，不要向终端打印。

根 `.env` 中的 `MONGO_URI` 和 `MONGO_CONTAINER_URI` 均使用该应用账号和密码，分别指向宿主和容器地址。用户名和密码按 URI 组件编码，数据库名和 `authSource` 均等于 `MONGO_DB`（默认 `knowledge_hub`）。完整 URI 与分项凭据不可同时传给后端，故只给 Mongo 首次启动的 Compose 插值额外提供私有文件，不将两个 `MONGO_APP_*` 变量加入根 `.env` 或导出到当前 shell。

```bash
docker compose --env-file .env --env-file "$HOME/.kh-mongo-init" -p knowledge-hub \
  -f compose.infrastructure.yml up -d --wait mongodb
```

初始化完成后按下文运行。若空卷初始化中断，请先核对数据库实际状态，不要删除有数据的卷。

## 本地运行（前后端源码）

适合修改代码并使用热更新。前端和后端在本机运行，数据库、搜索、MinerU、Langfuse 等由 Docker 提供。首次运行按顺序执行：

```bash
pnpm run install:all
docker compose -p knowledge-hub -f compose.infrastructure.yml build es mineru
docker compose -p knowledge-hub -f compose.infrastructure.yml up -d --wait
pnpm --dir knowledge-hub-backend run migration:run
pnpm run start
```

示例中的 Elasticsearch 和 MinerU 均从仓库内 Dockerfile 本地构建，不要求登录任何私有镜像仓库。若部署环境已显式配置并拉取对应的预构建镜像，可以跳过构建。迁移命令用于新数据库建表及升级已有数据库；`start` 会停用容器版前后端（若存在），确保基础设施就绪，再启动本机后端和前端。之后日常启动只需：

```bash
pnpm run start
```

默认访问 `http://127.0.0.1:5173`，后端 API 位于 `http://127.0.0.1:3000`。前端的 `/api/*` 请求由 Vite 代理到后端；若 5173 被占用，Vite 可能使用其他端口，请以 `.knowledge-hub-runtime/logs/frontend.log` 中的地址为准。`pnpm run start` 在服务已运行时会显示地址并正常退出，不会重复启动。

`pnpm run status` 查看运行状态。服务启动后，在另一个本地终端执行 `pnpm run logs:backend` 可实时查看后端的接口请求、异常、MQ 和图谱任务日志；执行 `pnpm run logs:frontend` 可查看前端日志。后端和前端日志文件分别位于 `.knowledge-hub-runtime/logs/backend.log` 和 `.knowledge-hub-runtime/logs/frontend.log`。在启动终端按 Ctrl+C 或执行 `pnpm run stop` 仅停止本机前后端，Docker 基础设施继续运行。要停止基础设施可执行 `docker compose -p knowledge-hub -f compose.infrastructure.yml down`，不会删除根目录的持久化数据。

## 本地运行（全部容器）

适合检查完整容器部署。先停止本机前后端，避免占用后端 3000 端口，然后构建和启动：

```bash
pnpm run stop
pnpm run docker:build
pnpm run docker:up
docker compose ps
```

`docker:build` 构建后端、前端、带 IK 插件的 Elasticsearch 和 MinerU 镜像，首次构建可能较慢；`docker:up` 启动 Compose 服务，本身不会启动 Docker Desktop。容器版后端会在启动时自动运行数据库迁移。访问地址为 `http://127.0.0.1:8080`（由 `.env` 中的 `APP_PORT` 控制）；后端仍通过 `127.0.0.1:3000` 提供服务。前端会将 `/api/*` 请求代理到后端，并支持流式响应。

默认启动应用、核心基础设施、MinerU 和 Langfuse。管理工具使用独立 Compose 文件，只有显式启用时才会读取其账号密码；Mem0 通过 profile 按需启用：

```bash
# PostgreSQL、MongoDB 和 Elasticsearch 管理界面
# 运行前需在 .env 中配置 PGADMIN_*、MONGO_EXPRESS_* 和 KIBANA_SYSTEM_PASSWORD
docker compose -f docker-compose.yml -f compose.admin.yml up -d pgadmin mongo-express kibana

# Mem0 长期记忆服务
docker compose --profile mem0 up -d
```

常用命令：

```bash
# 静默校验 Compose 配置（不打印环境变量）
docker compose config --quiet

# 持续查看前端和后端日志
pnpm run docker:logs

# 停止并移除当前 Compose 容器；不会删除根目录 volumes 中的数据
pnpm run docker:down
```

`pnpm run docker:config` 会打印完整的 Compose 配置，可能包含 `.env` 中的密钥和密码，不要将其输出粘贴到公开位置。

## 启动后如何使用

1. 打开对应模式的前端地址，进入登录页。首次使用可在页面上注册账号，再返回登录页登录。状态为 `active` 的注册用户会获得基础功能权限，但只能读取或管理自己拥有、公开或通过用户/团队/角色 ACL 明确授权的资源。匿名、已停用和不存在的账号不能获得权限。
2. 基础上传、检索和问答见[演示步骤](#hands-on)。开发模式的模型可在问答侧栏「模型配置」设置。若配置了本地 Langfuse，可在其页面查看追踪。
3. 将工具提供给外部客户端时，按下方「MCP 应用发布」配置。文档问答中的 MCP 与 Skill 用法见[第 12 帧](#mcp-skill)和[第 13 帧](#skill-workflow)。

说明文档页面可通过 `#/docs` 直接访问。文档、图谱检索、聊天、记忆、评测实验、代码仓库、MCP 配置及 AI 工具调用均按登录用户隔离；公开资源或显式 ACL 授权是跨用户读取的唯一普通用户入口。MCP 凭据、聊天、记忆和评测实验默认私有。全局角色、模型凭据、审核工作台及系统运维能力仅授予全局 `platform_admin`；首次部署可在后端运行 `pnpm rbac:grant-admin -- <用户名>` 显式指定平台管理员。

## MCP 应用发布

“MCP 应用发布”将用户有权访问的指定文档，以及已明确授权为 `read_only` 的外部 MCP 工具，封装为独立、可审计的公开 MCP Endpoint。它不改变全局 `/mcp` Server，也不信任调用方传入的 `userId`。

启用公开 Endpoint：

```dotenv
MCP_ENABLED=true
MCP_SERVER_ENABLED=true
# 必须填写外部 MCP 客户端实际访问到的后端或网关地址，不要填写 Vite 前端地址。
MCP_PUBLIC_BASE_URL=https://knowledge.example.com
```

在“系统管理 > MCP 应用发布”中创建应用后，选择至少一篇有权访问的文档；可选地绑定自己配置、已连接、可信且满足服务级 `allowedTools` / `blockedTools` 工具边界的外部工具。

[![MCP 应用创建表单与合成文档、工具绑定](docs/images/readme-ui/mcp-app-create-form.png)](docs/images/readme-ui/mcp-app-create-form.png)

*MCP 应用创建表单与合成文档、工具绑定。源码候选界面预览，使用本地只读接口替身。中文界面。*

发布并生成 API Key 后，外部客户端使用列表中的完整 Endpoint 和 Key 调用：

```http
POST https://knowledge.example.com/mcp/apps/product-support
X-API-Key: khmcp_...
```

也可使用 `Authorization: Bearer khmcp_...`。Key 只在生成时展示一次，后端只保存其哈希；暂停应用会立即拒绝外部调用，重新发布后未撤销的 Key 可以继续使用。应用调用审计会记录工具、状态和耗时，但不会保存 Key 明文。

[![合成应用列表的生成 Key 和暂停入口，未生成 Key](docs/images/readme-ui/mcp-app-key-pause-controls.png)](docs/images/readme-ui/mcp-app-key-pause-controls.png)

*合成应用列表的生成 Key 和暂停入口，未生成 Key。源码候选界面预览，使用本地只读接口替身。中文界面。*

[![夹具中已发布和暂停状态及发布入口](docs/images/readme-ui/mcp-app-publish-republish-controls.png)](docs/images/readme-ui/mcp-app-publish-republish-controls.png)

*夹具中已发布和暂停状态及发布入口。源码候选界面预览，使用本地只读接口替身。中文界面。*

更换域名时，仅修改 `MCP_PUBLIC_BASE_URL` 并重启后端、刷新应用列表即可。应用标识、资源绑定和 API Key 无需修改；同时应确保新域名的反向代理将 `/mcp/apps/*` 转发到后端，并且使用 HTTPS。历史部署若已设置 `MCP_BASE_URL`，仍可作为兼容别名读取，但新部署建议统一使用 `MCP_PUBLIC_BASE_URL`。

## 维护者生成本地候选归档和部署包

维护者在独立构建机使用 `pnpm run public:build --out "$AUDIT"` 生成本地应用镜像和审计清单，目标为仓库外空目录，已有同名标签时停止。已具备通过审计的预加载镜像和清单时可跳过构建。请将 `AUDIT` 和 `OUT` 分别设为审计目录和另一新建私有输出目录的绝对路径。以下命令仅核验和导出本地制品。

```bash
pnpm run public:verify --out "$AUDIT"
CANDIDATE="$AUDIT/candidate.json"
python3 deploy/public/images.py save "$OUT/knowledge-hub-apps-1.0.0-rc.1.tar" --candidate "$CANDIDATE"
python3 deploy/public/package.py --output "$OUT" --candidate "$CANDIDATE" --images "$OUT/knowledge-hub-apps-1.0.0-rc.1.tar"
```

打包器只读取清单中的部署文件和两个初始化脚本。镜像归档与部署包须分别核验，发布前仍需人工复核内容、许可、SBOM 及安全风险。

## 原有源码镜像维护流程（独立部署包不使用）

源码开发模式可以在本机构建应用镜像。维护者如需发布镜像，应先登录目标镜像仓库，并显式指定镜像仓库地址：

```bash
docker login <registry>
export KNOWLEDGE_HUB_DOCKER_REPOSITORY=docker.io/<namespace>/knowledge-hub
```

修改前后端、MinerU 或 Elasticsearch 源码后，在项目根目录运行一条命令：

```bash
pnpm run docker:release
```

该命令根据未提交的源码变更选择镜像，默认构建 Linux AMD64，自动生成新版本标签并推送到 `KNOWLEDGE_HUB_DOCKER_REPOSITORY`。推送成功后更新本机 `.env` 和 `.env.example` 中所选组件的镜像标签；发布前应确认这些文件不包含不应公开的地址或凭据。`pnpm run docker:push` 是同一命令的别名。`.env`、依赖、构建产物和根目录 `volumes` 不会进入应用镜像；PostgreSQL、Redis 等基础设施镜像由服务器上的 Compose 另外拉取。

可先只读查看本次发布范围：

```bash
pnpm run docker:release:plan
```

若代码已经提交、检测不到未提交的源码变更，需要显式指定组件；确实需要完整重建四类镜像时可传 `all`：

```bash
pnpm run docker:release -- --components backend,frontend
pnpm run docker:release -- --components all
```

## 源码全栈服务器部署

### 阿里云演示规格

本项目会同时运行应用、PostgreSQL、MongoDB、Elasticsearch、Neo4j、RabbitMQ、Redis、RustFS、MinerU 和 Langfuse。Elasticsearch、Neo4j、MongoDB、ClickHouse/Langfuse 和 MinerU 均会消耗明显的内存与磁盘，不能按普通静态网站规格选择服务器。

当前 MinerU Compose 配置使用 `linux/arm64`。在阿里云部署时，推荐使用 ARM64 ECS 和 Alibaba Cloud Linux 3 ARM64，以保持与本项目 MinerU 运行环境一致。

| 场景 | ECS 建议 | 系统盘 | 数据盘 | 说明 |
| --- | --- | ---: | ---: | --- |
| 基础功能预演 | ARM64 `4 vCPU / 16 GiB` | 60 至 80 GiB ESSD | 150 至 200 GiB ESSD | 仅适合少量预置文档和单人操作；演示前必须完成预热，不建议现场批量 OCR。 |
| 完整功能演示，推荐 | ARM64 `8 vCPU / 32 GiB` | 80 GiB ESSD | 200 GiB ESSD | 可演示登录、权限、文档审核发布、MinerU 解析、搜索、图谱、问答和 MCP 界面。 |
| 小团队持续使用 | ARM64 `16 vCPU / 64 GiB` | 100 GiB ESSD | 500 GiB ESSD | 适合多用户、持续索引、图谱抽取、Langfuse 追踪和更多文档。 |

GPU 不是演示环境的必需项。当前 ARM CPU 路线可运行 MinerU；只有在需要大量扫描件 OCR、批量 PDF 解析或多人并发解析时，才建议将 MinerU 单独迁移到带 NVIDIA GPU 的 x86 ECS，并重新验证 CUDA、镜像平台和资源隔离。

### 演示成本估算

以下为阿里云中国大陆地域的常见估算区间，不是固定报价。实际费用受地域、可用区、实例代次、包年包月/按量付费、活动、磁盘类型和公网流量影响；购买前应以阿里云价格计算器和下单页为准。

| 项目 | 按量付费月度估算 | 包年包月月均估算 | 说明 |
| --- | ---: | ---: | --- |
| ARM64 `8C32G` ECS | 约 1,000 至 1,800 元 | 约 700 至 1,300 元 | 推荐的完整功能演示规格。 |
| 80 GiB 系统盘 | 约 20 至 50 元 | 通常较低或随套餐计费 | 推荐 ESSD。 |
| 200 GiB 数据盘 | 约 80 至 180 元 | 约 60 至 150 元 | 保存数据库、索引、模型缓存和文档。 |
| 3 至 5 Mbps 公网带宽、EIP 与流量 | 约 120 至 500 元 | 约 100 至 450 元 | 可按流量计费；演示访问量低时通常较低。 |

完整功能演示环境的月度预算通常为 **约 1,300 至 2,300 元（按量付费）**，或 **约 900 至 1,700 元（包年包月月均）**。若仅运行一至三个月，建议预留 3,000 至 5,000 元预算。模型问答、向量化和 LLM 图谱抽取的供应商 Token 费用不包含在上述服务器成本中。

如果仅演示基础流程，且不进行现场 OCR、批量上传和多用户并发，可使用 `4C16G` 并在 `.env` 中关闭非核心服务：

```dotenv
MEM0_ENABLED=false
LANGFUSE_ENABLED=false
KG_LLM_EXTRACTION_ENABLED=false
```

在演示前应提前启动 MinerU、完成模型下载，预先上传并发布一到三篇演示文档，等待 Elasticsearch 索引与图谱任务完成，并验证模型配置、登录账号、角色和 ACL。这样可避免首次模型下载或异步索引影响现场体验。

### 网络、磁盘与安全组

将持久化数据放在独立数据盘，不要全部放在系统盘。例如将数据盘挂载到 `/data` 后，在服务器根目录 `.env` 中设置：

```dotenv
DOCKER_VOLUME_DIRECTORY=/data/knowledge-hub
```

公网安全组只建议开放 `80` 和 `443`，通过 Nginx 或 Caddy 提供 HTTPS；SSH `22` 应仅允许固定管理 IP、堡垒机或阿里云 Workbench。不要向公网开放 `3000`、`8080`、`8000`、`9200`、`5432`、`27017`、`7474`、`7687`、`5672`、`15672`、`6379`、`9000`、`9001`、`3001` 等应用或基础设施端口。

中国大陆地域通过域名对外提供服务通常需要完成 ICP 备案。临时内测可使用受限公网 IP 或其他合规访问方式，但正式对外服务应使用域名、HTTPS、备案和定期数据盘快照。

下列服务器示例适用于源码模式的根目录 Compose。首次部署时按前文配置环境变量和 MongoDB 应用账号，保留已有配置。

```bash
test -e .env || cp .env.example .env
# 填写 .env 中必填密钥和密码
pnpm run docker:build
pnpm run docker:up
```

如已自行取得适配根目录 Compose 的四个镜像，可在服务器 `.env` 中设置相应的 `KNOWLEDGE_HUB_*_IMAGE` 变量。仅在仓库要求认证时登录。页首公开的 RC3 仅提供前后端两个应用镜像，使用它们时请走页首的独立部署流程。

```bash
# 仅需认证时执行 docker login <registry>
pnpm run docker:pull
docker compose up -d --no-build
```

Mem0 仍包含需要根据项目源码构建的可选镜像。启用该服务时，需要在部署服务器上进行构建：

```bash
docker compose --profile mem0 up -d --build
```

## 持久化数据

默认情况下，数据库、缓存、对象存储、模型缓存和代码仓库等持久化数据保存在：

```text
volumes
```

旧版 `knowledge-hub-backend/volumes` 的数据需要迁移到根目录 `volumes`。如果服务器需要将数据保存在其他磁盘或目录，可以在根目录 `.env` 中设置：

```dotenv
DOCKER_VOLUME_DIRECTORY=/path/to/knowledge-hub-data
```

请确保目标目录具备足够的磁盘空间，并允许 Docker 进程读写。

## 常见问题

- `docker info` 失败：先启动 Docker Desktop 或 Docker daemon，再执行 `pnpm run start` 或 `pnpm run docker:up`；这些 pnpm 命令不会启动 Docker 本身。
- `pnpm run start` 提示已经运行：无需再次启动，使用 `pnpm run status` 查看状态；需要重新加载环境变量时执行 `pnpm run stop`，再执行 `pnpm run start`。如果只启动了部分服务，也先检查对应日志。
- 前端打不开或显示 5174 等其他端口：查看 `.knowledge-hub-runtime/logs/frontend.log` 中 Vite 实际输出的地址，并检查 5173、3000、8080 等端口是否被其他进程占用。不要同时运行本机后端和容器版后端。
- 注册、知识管理提示数据库表不存在：确认基础设施已就绪，在项目根目录执行 `pnpm --dir knowledge-hub-backend run migration:run`，然后重启本机后端；容器版则检查 `docker compose logs backend` 中的自动迁移日志。
- 容器未就绪或镜像拉取失败：先运行 `docker compose ps` 和 `docker compose logs --tail=100 <服务名>` 查看具体原因。根目录 Compose 默认从源码构建应用，数据库等基础服务仍需获取对应镜像。若提示容器名称冲突，先用 `docker ps -a` 确认旧容器归属，不要直接删除 `volumes` 或不明容器。
- 问答结果不符合预期：检查 `.env` 中模型开关、API Key、模型地址、文档是否已发布并完成索引，以及当前用户是否为文档所有者或具备相应 ACL。状态正常的注册用户会自动获得问答和检索功能权限，但检索结果仍受资源级权限过滤；修改 `.env` 后应重启对应应用进程或容器。

## 安全与开源

- `.env`、`volumes`、运行日志、克隆的代码库和本地运行状态均已被 Git 忽略；不要用 `git add -f` 提交这些内容。
- Compose 不提供密码、Token 或加密密钥的默认值，缺少必填变量时会直接拒绝启动。请为不同环境生成独立随机值，并通过服务器密钥管理或权限受限的 `.env` 注入。
- 数据库、缓存、队列、对象存储和管理界面默认只绑定 `127.0.0.1`。公网部署应使用 HTTPS 反向代理暴露前端，不要直接开放基础设施端口。
- 在公开仓库前必须扫描当前文件和完整 Git 历史；仅删除当前工作树中的敏感文件不能清除旧提交。

本项目以 Apache License 2.0 发布，详见 [LICENSE](LICENSE)。仓库包含的第三方代码及其许可证信息见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
