# Knowledge Hub

[简体中文](README.md) · [English](README.en.md)

Upload a travel lodging workbook, review and publish it, then use the knowledge graph, Smart Search, and AI Q&A to find the lodging limit for Hangzhou and verify it in the cited worksheet.

![Fifteen-second Knowledge Hub demo showing upload, review, publishing and indexing, graph expansion, paths and authorized evidence, search, Q&A and citations, Agent logs, MCP calls, Skill and evaluation](docs/images/knowledge-hub-demo.gif)

[Eight-step walkthrough](#excel) · [Download the separate Excel example](examples/travel-policy.xlsx) · [Separate example question and expected answer](examples/travel-policy.md)

[Walkthrough](#hands-on) · [Agent logs](#agent-logs) · [MCP and Skill](#mcp-skill) · [Quality evaluation](#quality-evaluation) · [Updated graph walkthrough](#graph-exploration) · [Skill walkthrough](#skill-workflow)

<a name="excel"></a>

## From workbook upload to citation verification

Follow the [public-image installation guide](deploy/public/registry-rc3/README.md) (in Chinese) to set up the application and configure the embedding and answer models. The recording uses the synthetic files `差旅住宿标准.xlsx` (Travel Lodging Standards) and `差旅管理规定.md` (Travel Management Policy). A local mock model generates the answer. The repository workbook `travel-policy.xlsx` is a separate Shanghai example.

### 01 Upload the workbook

Sign in with upload permission. Select **知识管理 → 我的文档** (Knowledge Management → My Documents), click **文件上传** (Upload File), then select and submit your Excel workbook. The recording uses the travel-document uploader account. The `差旅住宿标准.xlsx` row appears as **草稿** (Draft), with review **待审核** (Pending) and visibility **仅本人可见** (Only Me).

![My Documents shows the travel lodging workbook as a draft pending review](docs/images/knowledge-hub-demo-01-upload.png)

### 02 Review the workbook

Switch to an account with document review permission and open **知识管理 → 审核工作台** (Knowledge Management → Review Desk). Find the pending Travel Lodging Standards entry. Use **下载源文件** (Download Source File) if you need to inspect it, then click **通过** (Approve). The recording uses the travel-document reviewer account and shows the workbook as **已通过** (Approved) in the filtered queue.

![The Review Desk shows the Travel Lodging Standards workbook as approved](docs/images/knowledge-hub-demo-02-review.png)

### 03 Publish the approved workbook

Switch back to the original uploader and return to **知识管理 → 我的文档** (Knowledge Management → My Documents). Open the workbook row’s **More** menu (…), select **发布文档** (Publish Document), and confirm. A confirmation appears, the workbook status changes to **已发布** (Published), and **查看详情** (View Details) appears in the build record column.

![My Documents shows the published workbook with a View Details entry in its build record](docs/images/knowledge-hub-demo-03-publish.png)

### 04 Check indexing progress

As the uploader, stay in **我的文档** (My Documents) and click **查看详情** (View Details) in the workbook’s **构建记录** (Build Record) column. Wait for the background build to finish. In the recording, the full-text index, vector index, and knowledge graph each show **完成** (Complete).

![The expanded build record shows the full-text index, vector index, and knowledge graph as complete](docs/images/knowledge-hub-demo-04-index.png)

### 05 Explore the knowledge graph

As an account with graph access, open **知识图谱 → 全局图谱** (Knowledge Graph → Global Graph). To narrow the view, enter an entity or relationship keyword at the top and click **搜索** (Search). The recording uses the uploader account. The canvas shows nodes such as Travel Lodging Standards and Lodging Limit, the links between them, and a statistics panel on the right.

![The global graph shows travel lodging nodes and relationships with graph statistics at the right](docs/images/knowledge-hub-demo-05-graph.png)

### 06 Search for the Hangzhou lodging limit

As an account with access to the document, select **智能搜索** (Smart Search), enter `杭州 住宿限额` (Hangzhou lodging limit), and click **搜索** (Search). The recording uses the uploader account and returns five results. The first `差旅住宿标准.xlsx` snippet shows the unit, CNY per person per night, and the Hangzhou value of 450.

![Smart Search returns five results, and the first workbook snippet shows Hangzhou and 450](docs/images/knowledge-hub-demo-06-search.png)

### 07 Ask for the limit and its source

As an account with AI Q&A access and document read permission, open **AI智能问答** (AI Q&A) and click **新建会话** (New Chat). Under the composer, set **知识范围** (Knowledge Scope) to **文档** (Documents). Enter “杭州每晚住宿限额是多少？请给出《差旅住宿标准》的依据。” (What is Hangzhou’s nightly lodging limit? Please cite the Travel Lodging Standards.) and click **发送** (Send). In the uploader’s session, the local mock model answers **CNY 450 per person per night** and lists one source.

![AI Q&A answers that the Hangzhou limit is CNY 450 per person per night and lists one source](docs/images/knowledge-hub-demo-07-answer.png)

<a name="citation"></a>

### 08 Open the citation and verify the worksheet

In the same chat, expand **参考来源 1** (Source 1) under the answer and click **展开引用** (Expand Citation) on the Travel Lodging Standards source card. The **正文引用** (Text Citation) tab in the right-hand drawer identifies the **住宿标准** (Lodging Standards) worksheet and range **A1:C4**. Read the lodging-limit column header and the highlighted Hangzhou row to verify **CNY 450 per person per night** in the synthetic data.

![The citation drawer shows A1:C4 on the Lodging Standards worksheet and highlights the Hangzhou evidence containing 450](docs/images/knowledge-hub-demo-08-citation.png)

<a name="graph-exploration"></a>

## Walkthrough: explore the updated knowledge graph

These steps apply to the tested local source candidate. The public RC3 images still ship the original graph and Skill implementations. Installing RC3 from the guide on this page does not include the graph changes below or the Skill audit fix.

1. With global graph view access (`graph:global_view`) and permission to read the sample documents, open **Knowledge Graph → Global Graph**. Use the page-level keyword, source, or category controls to load a subgraph. Use **Find node** on the canvas to locate a currently visible node. Selecting a node highlights its neighbors and connecting edges. Use **Expand neighbors** to load one hop within the current query scope. Existing relationships are deduplicated. If the UI shows **Neighbors expanded** and adds zero relationships, check whether those neighbors were already loaded.
2. Combine **Entity types** and **Relation types** in the canvas filters and check which nodes and edges remain. Use **Clear filters** to bring back a filtered node. Select a node and choose **Focus neighborhood** under **More** to see its loaded one-hop neighborhood. **Exit neighborhood** restores the current subgraph. **Full screen** enlarges the canvas. **Reset view** resets pan and zoom. Filters and paths have separate clear controls.
3. Open **More → Explore path** and pick two different visible nodes, or use **Set as start** and **Set as end** on selected nodes. In the synthetic graph with the corresponding projection, Qinglan Cargo Port reaches Muxing Warehouse via Yinqiao Hub, highlighting two directed relationships. The path search follows edge direction and finds a shortest path only within the loaded and filtered subgraph. If an endpoint is hidden or the current subgraph has no path, clear filters, expand neighbors, or exit the neighborhood. A reverse path requires edges in that direction.
4. Open a link or a relationship in the path results, or choose a relationship and open its source. Check the source excerpt in the drawer. Reading it requires current access to the source document. If it is unavailable, check authorization and whether the relationship has source evidence. Export PNG or SVG from **More** to capture the visible, reauthorized subgraph and labels in the current viewport. If scope or access changes, reload and confirm the current view before exporting again.

<a name="hands-on"></a>

## Walkthrough: from knowledge-base Q&A to evaluation

Follow the upload steps above. In an isolated demo environment, create `Lunar Travel Policy.md` with the sentence “The lunar station lodging limit is 450 demo credits per night.” Use an authorized account to upload, review, and publish it, then wait for indexing. In AI Q&A, choose the document knowledge base and ask “What is the lunar station lodging limit?” Check for 450 demo credits before using the same synthetic question to review Agent call details, try MCP and Skill, and run an evaluation. Use a working answer model and 1024-dimensional embedding model with isolated accounts and synthetic data.

<a name="agent-logs"></a>

### Agent logs

With `agent:audit_read`, open **System Management → Agent logs** (`#/system/agent-audit`). After the initial Q&A request, find its record by date, request ID, or session ID. Open the details to check status, latency, and recorded steps. Regular users see their own records. Platform administrators can view records in the isolated environment. If the record is missing, clear the status and slow-request filters and check the account and time range. Local logs are available without a Langfuse link. Keep real logs out of the demo and its exports.

<a name="mcp-skill"></a>

### MCP and Skill integration

1. Open **System Management → MCP** (`#/system/mcp`). Add an authorized Streamable HTTP test service reachable from the backend. Check permissions by action: `mcp:service_read` to view services and the tool catalog, `mcp:service_manage` to add or edit a service, `mcp:service_test` to discover tools, test the connection, or sync tools, and `mcp:service_use` to call a tool. Expose one read-only synthetic tool, such as `demo_lodging_limit`, that returns the lunar station and 450 demo credits. Enter the service's MCP endpoint, test the connection, check the tool catalog, and allow only that tool. Regular users manage their own services.

<a name="skill-workflow"></a>

#### Create, edit, publish, and invoke a Skill

1. In the tested local source candidate, open **System Management → Skill** (`#/system/skills`) and select **Create Skill**. As the owner, create a private Skill and bind a readable published document and the allowed tool from the previous step. For example, use “Read the policy first. If you need to verify the demo lodging limit, only call demo_lodging_limit.” After saving, check for a version 1 draft and a `created` event in recent activity.
2. As the same owner, select **Edit** in the table, change the instructions, and save. Check that the version advances once and the `updated` audit records that version. Publish and confirm, then check the published status, unchanged version, and `published` audit. Create, edit, publish, and pause each save the change and audit in one transaction. If the audit write fails, refresh to confirm that the operation left no partial state before retrying on the original record.
3. In document knowledge-base Q&A, use an account that can invoke the private Skill, read its documents, and use the MCP service. Select the published Skill and ask “Use the demo tool to check the lunar station lodging limit.” Check for a `resolved` audit and use the actual tool event or response to confirm a tool call. Another regular user cannot edit, publish, or view audit activity for a Skill they do not own, or resolve another user’s private Skill. If invocation fails, check the published status, document access, the service’s trusted and ready state, and the tool allowlist, then check whether the question triggered tool selection. For connection errors, check backend connectivity and the endpoint path. Keep the endpoint access policy in place.
4. To continue after a failed public RC3 request in an isolated restored copy, check the original record’s ID, content, status, and version as the owner. If it is already published, resolve the original ID on the fixed candidate. If it is still a draft, publish that ID. Preserve any missing historical audit as part of the incident record without recreating or republishing the Skill to fill the gap.

<a name="quality-evaluation"></a>

### Quality evaluation

1. Open **Evaluation** from the top navigation (`#/evaluation`) and create an experiment. Use an account with `evaluation:module_view`. The current implementation maps evaluation API read, edit, and run permissions to this module permission and still checks resource ownership. Regular users can access and work with only their own experiments and runs. System administrators can access other users’ experiments and runs. Prepare an isolated Langfuse project and a searchable demo document. The public RC3 installer leaves Langfuse off by default. Have the maintainer enable and configure it in the isolated evaluation environment before syncing or running an experiment.
2. Add an enabled case with “What is the lunar station lodging limit?” Set the reference answer to “450 demo credits per night,” the answer term to `450`, and the expected document to the demo document's actual title. Save, sync to the Langfuse Dataset, and run the experiment after sync completes.
3. Open the run details to see per-case results, aggregate scores, and the release-gate outcome. If the run cannot start, check the sync status, whether the case is enabled, and whether you synced again after editing it. If scores are low, check indexing and the Q&A account's document access before comparing the expected and actual answers.

The isolated evaluation synced and produced results. Its mock Judge returned invalid JSON, leaving semantic scores missing and the release gate failed.

## Quick Docker deployment

### Install the public RC3 images from a checkout

From the root of a checkout that includes the RC3 installer, run:

```sh
python3 deploy/public/prepare.py --install
```

The installer anonymously pulls the public `frontend-1.0.0-rc.3` and `backend-1.0.0-rc.3` images from [Docker Hub](https://hub.docker.com/r/yangjia8620/knowledge-hub/tags) using the manifest digests pinned in the [RC3 release manifest](deploy/public/registry-rc3/release.json). This path requires no local build, Node.js or development `.env` file. For older checkouts, follow the installation guide included in that checkout.

The installer creates `$HOME/knowledge-hub-rc3` and serves the app at http://127.0.0.1:39830/. Use an unused port such as `--port 39832` and a separate browser session when running alongside an older release. Each installation has its own directory, Compose project and volumes. Maintain an existing installation from its own runtime directory.

Use Python 3.9 or later, Docker with a local Linux container engine, and Compose 2.24 or later. The application images are `linux/amd64`, so ARM hosts need emulation. Initial setup needs network access for images and the IK plugin.

After account activation, grant administrator access from the runtime directory with `python3 install.py --admin USERNAME`. Run `python3 install.py status` to view the stack, `python3 install.py stop` to stop it after pausing writes, and `python3 install.py` to start it again. Back up the full runtime directory, including the private `.kh` directory, together with the named volumes.

[RC3 deployment guide](deploy/public/registry-rc3/README.md) · [Backup and recovery](deploy/public/BACKUP_RESTORE.md)

For a specific older release, use the [RC2 public-image entry point](deploy/public/registry/README.md) (RC2 frontend, RC1 backend) or the [RC1 local archive guide](deploy/public/README.md).
