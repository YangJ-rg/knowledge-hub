# Knowledge Hub

[简体中文](README.md) · [English](README.en.md)

Upload a travel lodging workbook, review and publish it, then use the knowledge graph, Smart Search, and AI Q&A to find the lodging limit for Hangzhou and verify it in the cited worksheet.

![Fifteen-second Knowledge Hub demo showing upload, review, publishing and indexing, graph expansion, paths and authorized evidence, search, Q&A and citations, Agent logs, MCP calls, Skill and evaluation](docs/images/knowledge-hub-demo.gif)

**[15-frame walkthrough](#demo-frames)**

<a name="demo-frames"></a>
<a name="excel"></a>
<a name="hands-on"></a>

## 15-frame walkthrough

[01 Upload the workbook](#upload) · [02 Review the workbook](#review) · [03 Publish the workbook](#publish) · [04 Check indexing](#indexing) · [05 Locate and expand neighbors](#graph-exploration) · [06 Choose a directed path](#graph-path) · [07 Open authorized evidence](#graph-evidence) · [08 Search for the lodging limit](#search-demo) · [09 Ask for the limit and its source](#qa-demo) · [10 Open the citation](#citation) · [11 Open Agent request details](#agent-logs) · [12 Inspect the MCP response](#mcp-skill) · [13 Publish a private Skill](#skill-workflow) · [14 Invoke the Skill in Q&A](#skill-invoke) · [15 Review the evaluation result](#quality-evaluation)

The video combines three synthetic datasets: the Hangzhou travel workbook, a cargo graph, and lantern inventory. The graph and Skill steps use the tested local source candidate. The [public RC3 installer](deploy/public/registry-rc3/README.md) still pulls the published RC3 images, which do not include the new graph controls or the Skill audit fix. The graph relationships were seeded as synthetic projections backed by indexed source excerpts. The demo used mock answer and embedding models, a real local MCP protocol call with synthetic inventory, and an isolated Langfuse protocol mock.

Follow the [public-image installation guide](deploy/public/registry-rc3/README.md) (in Chinese) to set up the application and configure the embedding and answer models. The recording uses the synthetic files `差旅住宿标准.xlsx` (Travel Lodging Standards) and `差旅管理规定.md` (Travel Management Policy). A local mock model generates the answer. The repository workbook `travel-policy.xlsx` is a separate Shanghai example.

> Supplemental images show the Chinese interface from source candidate `d681e8b` with synthetic, local read-only API fixtures. They illustrate controls and preset states. No write actions, backend tool calls, or key generation were submitted. Use the original step images for recorded outcomes. These previews do not establish public RC3 behavior, backend success, or a passing release gate. At 390 px, click an image to read small labels at full size.

<a name="upload"></a>

### 01 Upload the workbook

**On screen**  The workbook appears as a private draft pending review.

**Try it**

Sign in with `document:create`. Select **知识管理 → 我的文档** (Knowledge Management → My Documents), click **文件上传** (Upload File), then select and submit your Excel workbook. The recording uses the travel-document uploader account. The `差旅住宿标准.xlsx` row appears as **草稿** (Draft), with review **待审核** (Pending) and visibility **仅本人可见** (Only Me).

[![My Documents shows the travel lodging workbook as a draft pending review](docs/images/knowledge-hub-demo-01-upload.png)](docs/images/knowledge-hub-demo-01-upload.png)

<a name="review"></a>

### 02 Review the workbook

**On screen**  The Review Desk shows Approved.

**Try it**

Switch to an account with `document:review` and open **知识管理 → 审核工作台** (Knowledge Management → Review Desk). Find the pending Travel Lodging Standards entry. Use **下载源文件** (Download Source File) if you need to inspect it, then click **通过** (Approve). The recording uses the travel-document reviewer account and shows the workbook as **已通过** (Approved) in the filtered queue.

[![The Review Desk shows the Travel Lodging Standards workbook as approved](docs/images/knowledge-hub-demo-02-review.png)](docs/images/knowledge-hub-demo-02-review.png)

<a name="publish"></a>

### 03 Publish the workbook

**On screen**  The workbook is Published and its build record has a details entry.

**Try it**

Switch back to the original uploader with `document:publish` and return to **知识管理 → 我的文档** (Knowledge Management → My Documents). Open the workbook row’s **More** menu (…), select **发布文档** (Publish Document), and confirm. A confirmation appears, the workbook status changes to **已发布** (Published), and **查看详情** (View Details) appears in the build record column.

[![My Documents shows the published workbook with a View Details entry in its build record](docs/images/knowledge-hub-demo-03-publish.png)](docs/images/knowledge-hub-demo-03-publish.png)

<a name="indexing"></a>

### 04 Check indexing

**On screen**  Full-text, vector, and graph builds are Complete.

**Try it**

As the uploader, stay in **我的文档** (My Documents) and click **查看详情** (View Details) in the workbook’s **构建记录** (Build Record) column. Wait for the background build to finish. In the recording, the full-text index, vector index, and knowledge graph each show **完成** (Complete).

[![The expanded build record shows the full-text index, vector index, and knowledge graph as complete](docs/images/knowledge-hub-demo-04-index.png)](docs/images/knowledge-hub-demo-04-index.png)

<a name="graph-exploration"></a>

### 05 Locate and expand neighbors

**On screen**  Yinqiao Hub’s neighbors and edges are highlighted and the button reads Neighbors expanded. This fixture adds zero relationships.

**Try it**

1. With global graph view access (`graph:global_view`) and permission to read the sample documents, open **Knowledge Graph → Global Graph**. Use the page-level keyword, source, or category controls to load a subgraph. Use **Find node** on the canvas to locate a currently visible node. Selecting a node highlights its neighbors and connecting edges. Use **Expand neighbors** to load one hop within the current query scope. Existing relationships are deduplicated. If the UI shows **Neighbors expanded** and adds zero relationships, check whether those neighbors were already loaded.
2. Combine **Entity types** and **Relation types** in the canvas filters and check which nodes and edges remain. Use **Clear filters** to bring back a filtered node.

   [![Combined entity and relation filters](docs/images/readme-ui/05-graph-combined-filters.png)](docs/images/readme-ui/05-graph-combined-filters.png)

   *Combined entity and relation filters. Source candidate UI preview with local read-only API fixtures. Chinese UI.*

   Select a node and choose **Focus neighborhood** under **More** to see its loaded one-hop neighborhood. **Exit neighborhood** restores the current subgraph.

   [![Yinqiao Hub neighborhood and exit control](docs/images/readme-ui/05-graph-neighborhood.png)](docs/images/readme-ui/05-graph-neighborhood.png)

   *Yinqiao Hub neighborhood and exit control. Source candidate UI preview with local read-only API fixtures. Chinese UI.*

   **Full screen** enlarges the canvas.

   [![Full-screen graph canvas and exit control](docs/images/readme-ui/05-graph-fullscreen.png)](docs/images/readme-ui/05-graph-fullscreen.png)

   *Full-screen graph canvas and exit control. Source candidate UI preview with local read-only API fixtures. Chinese UI.*

   **Reset view** resets pan and zoom. Filters and paths have separate clear controls.

[![Selected node and edges after expanding neighbors](docs/images/knowledge-hub-frame-05-graph-expanded.png)](docs/images/knowledge-hub-frame-05-graph-expanded.png)

*Selected node and edges after expanding neighbors. Cropped from the accepted GIF, frame 05.*

<a name="graph-path"></a>

### 06 Choose a directed path

**On screen**  Two directed relationships are highlighted from Qinglan Cargo Port via Yinqiao Hub to Muxing Warehouse.

**Try it**

Open **More → Explore path** and pick two different visible nodes, or use **Set as start** and **Set as end** on selected nodes. In the synthetic graph with the corresponding projection, Qinglan Cargo Port reaches Muxing Warehouse via Yinqiao Hub, highlighting two directed relationships. The path search follows edge direction and finds a shortest path only within the loaded and filtered subgraph. If an endpoint is hidden or the current subgraph has no path, clear filters, expand neighbors, or exit the neighborhood. A reverse path requires edges in that direction.

[![Directed path between two selected nodes](docs/images/knowledge-hub-frame-06-graph-path.png)](docs/images/knowledge-hub-frame-06-graph-path.png)

*Directed path between two selected nodes. Cropped from the accepted GIF, frame 06.*

<a name="graph-evidence"></a>

### 07 Open authorized evidence

**On screen**  The Qinglan Cargo Port to Yinqiao Hub relationship opens an authorized source drawer.

**Try it**

Open a link or a relationship in the path results, or choose a relationship and open its source. Check the source excerpt in the drawer. Reading it requires current access to the source document. If it is unavailable, check authorization and whether the relationship has source evidence. Export PNG or SVG from **More** to capture the visible, reauthorized subgraph and labels in the current viewport. If scope or access changes, reload and confirm the current view before exporting again.

[![Reset and PNG/SVG export scope in More](docs/images/readme-ui/07-graph-view-export-controls.png)](docs/images/readme-ui/07-graph-view-export-controls.png)

*Reset and PNG/SVG export scope in More. Source candidate UI preview with local read-only API fixtures. Chinese UI.*

[![Authorized source text for the selected edge](docs/images/knowledge-hub-frame-07-graph-authorized-evidence.png)](docs/images/knowledge-hub-frame-07-graph-authorized-evidence.png)

*Authorized source text for the selected edge. Cropped from the accepted GIF, frame 07.*

<a name="search-demo"></a>

### 08 Search for the lodging limit

**On screen**  The Hangzhou search returns five results, with 450 in the first snippet.

**Try it**

With search access (`search:module_view`) and read access to the document, select **智能搜索** (Smart Search), enter `杭州 住宿限额` (Hangzhou lodging limit), and click **搜索** (Search). The recording uses the uploader account and returns five results. The first `差旅住宿标准.xlsx` snippet shows the unit, CNY per person per night, and the Hangzhou value of 450.

[![Smart Search returns five results, and the first workbook snippet shows Hangzhou and 450](docs/images/knowledge-hub-demo-06-search.png)](docs/images/knowledge-hub-demo-06-search.png)

<a name="qa-demo"></a>

### 09 Ask for the limit and its source

**On screen**  The mock model answers CNY 450 per person per night with one source.

**Try it**

With `chat:module_view` to open Q&A, `chat:module_use` to ask questions, and document read access, open **AI智能问答** (AI Q&A) and click **新建会话** (New Chat). Under the composer, set **知识范围** (Knowledge Scope) to **文档** (Documents). Enter “杭州每晚住宿限额是多少？请给出《差旅住宿标准》的依据。” (What is Hangzhou’s nightly lodging limit? Please cite the Travel Lodging Standards.) and click **发送** (Send). In the uploader’s session, the local mock model answers **CNY 450 per person per night** and lists one source.

[![AI Q&A answers that the Hangzhou limit is CNY 450 per person per night and lists one source](docs/images/knowledge-hub-demo-07-answer.png)](docs/images/knowledge-hub-demo-07-answer.png)

<a name="citation"></a>

### 10 Open the citation

**On screen**  The drawer opens worksheet range A1:C4 and highlights Hangzhou’s 450.

**Try it**

In the same chat, expand **参考来源 1** (Source 1) under the answer and click **展开引用** (Expand Citation) on the Travel Lodging Standards source card. The **正文引用** (Text Citation) tab in the right-hand drawer identifies the **住宿标准** (Lodging Standards) worksheet and range **A1:C4**. Read the lodging-limit column header and the highlighted Hangzhou row to verify **CNY 450 per person per night** in the synthetic data.

[![The citation drawer shows A1:C4 on the Lodging Standards worksheet and highlights the Hangzhou evidence containing 450](docs/images/knowledge-hub-demo-08-citation.png)](docs/images/knowledge-hub-demo-08-citation.png)

<a name="agent-logs"></a>

### 11 Open Agent request details

**On screen**  The inventory request shows completion, latency, and the mock model used.

**Try it**

With `agent:audit_read`, open **System Management → Agent logs** (`#/system/agent-audit`). After asking the synthetic inventory question in Q&A, find its record by date, request ID, or session ID.

[![Agent log filters for date, request ID, and session ID](docs/images/readme-ui/11-agent-filter-controls.png)](docs/images/readme-ui/11-agent-filter-controls.png)

*Agent log filters for date, request ID, and session ID. Source candidate UI preview with local read-only API fixtures. Chinese UI.*

Open the details to check status, latency, and recorded steps. Regular users see their own records. Platform administrators can view records in the isolated environment. If the record is missing, clear the status and slow-request filters and check the account and time range. Local logs are available without a Langfuse link. Keep real logs out of the demo and its exports.

[![Request status and timings in Agent logs](docs/images/knowledge-hub-frame-11-agent-audit.png)](docs/images/knowledge-hub-frame-11-agent-audit.png)

*Request status and timings in Agent logs. Original screenshot from the isolated synthetic run.*

<a name="mcp-skill"></a>

### 12 Inspect the MCP response

**On screen**  The real local protocol call returns 47 synthetic items.

**Try it**

1. Open **System Management → MCP** (`#/system/mcp`). Click **Add MCP service** and enter the endpoint of an authorized Streamable HTTP test service reachable from the backend.

   [![Streamable HTTP service form and endpoint field](docs/images/readme-ui/12-mcp-add-form.png)](docs/images/readme-ui/12-mcp-add-form.png)

   *Streamable HTTP service form and endpoint field. Source candidate UI preview with local read-only API fixtures. Chinese UI.*

   The recording uses the synthetic Warehouse service with only `warehouse_stock` allowed. Check permissions by action: `mcp:service_read` to view services and the tool catalog, `mcp:service_manage` to add or edit a service, `mcp:service_test` to discover tools, test the connection, or sync tools, and `mcp:service_use` to call a tool.

   [![Read-only tool allowlist and Save for the synthetic service](docs/images/readme-ui/12-mcp-allowlist-form.png)](docs/images/readme-ui/12-mcp-allowlist-form.png)

   *Read-only tool allowlist and Save for the synthetic service. Source candidate UI preview with local read-only API fixtures. Chinese UI.*

   Save, use **Test**, then **Sync tools**, and check the catalog shows the one allowed read-only tool.

   [![Test and Sync tools on the synthetic service row](docs/images/readme-ui/12-mcp-test-sync-controls.png)](docs/images/readme-ui/12-mcp-test-sync-controls.png)

   *Test and Sync tools on the synthetic service row. Source candidate UI preview with local read-only API fixtures. Chinese UI.*

   In AI Q&A, ask “Call warehouse_stock to check the synthetic lantern inventory.” Open the matching request in Agent logs and check the tool input and response: the synthetic tool returned 47 items. If the test works but the tool is absent from the catalog, check sync status and the service allowlist. Regular users manage their own services.

[![MCP tool returns 47 items of synthetic stock](docs/images/knowledge-hub-frame-12-mcp-call.png)](docs/images/knowledge-hub-frame-12-mcp-call.png)

*MCP tool returns 47 items of synthetic stock. Original screenshot from the isolated synthetic run.*

<a name="skill-workflow"></a>

### 13 Publish a private Skill

**On screen**  The private inventory Skill is Published at version 1.

**Try it**

1. In the tested local source candidate, open **System Management → Skill** (`#/system/skills`) and select **Create Skill**. As the owner, create a private Skill and bind the published synthetic inventory documents you can read and the allowed `warehouse_stock` tool from the previous step. For example, use “Use the synthetic inventory documents and only call warehouse_stock to check stock.”

   [![Create Skill form with synthetic document and tool bindings](docs/images/readme-ui/13-skill-create-form.png)](docs/images/readme-ui/13-skill-create-form.png)

   *Create Skill form with synthetic document and tool bindings. Source candidate UI preview with local read-only API fixtures. Chinese UI.*

   After saving, check for a version 1 draft and a `created` event in recent activity.
2. As the same owner, publish the new draft directly and confirm. Check that it is published at version 1 and has a `published` audit entry. As an optional exercise after publishing, select **Edit** in the table, change the instructions, and save.

   [![Edit Skill form with instructions, document selection, and tool bindings](docs/images/readme-ui/13-skill-edit-form.png)](docs/images/readme-ui/13-skill-edit-form.png)

   *Edit Skill form with instructions, document selection, and tool bindings. Source candidate UI preview with local read-only API fixtures. Chinese UI.*

   Check that the version advances once and the `updated` audit records that version. Create, edit, publish, and pause each save the change and audit in one transaction. If the audit write fails, refresh to confirm that the operation left no partial state before retrying on the original record.

[![Skill version 1 is published](docs/images/knowledge-hub-frame-13-skill-published.png)](docs/images/knowledge-hub-frame-13-skill-published.png)

*Skill version 1 is published. Cropped from the accepted GIF, frame 13.*

<a name="skill-invoke"></a>

### 14 Invoke the Skill in Q&A

**On screen**  The inventory Skill is selected and the actual tool response contains 47 items.

**Try it**

In document knowledge-base Q&A, use an account that can invoke the private Skill, read its documents, and use the MCP service. Select the published Skill and ask “Use warehouse_stock to check the synthetic lantern inventory.” Check for a `resolved` audit and open the tool response to confirm the call returned 47 synthetic items in the recording. Another regular user cannot edit, publish, or view audit activity for a Skill they do not own, or resolve another user’s private Skill. If invocation fails, check the published status, document access, the service’s trusted and ready state, and the tool allowlist, then check whether the question triggered tool selection. For connection errors, check backend connectivity and the endpoint path. Keep the endpoint access policy in place.

To continue after a failed public RC3 request in an isolated restored copy, check the original record’s ID, content, status, and version as the owner. If it is already published, resolve the original ID on the fixed candidate. If it is still a draft, publish that ID. Preserve any missing historical audit as part of the incident record without recreating or republishing the Skill to fill the gap.

A Skill combines authorized documents, tools, and answer rules. It cannot execute user-uploaded scripts. Public visibility still leaves document ACLs and MCP service and tool permissions in effect. Memory writes are off by default.

[![AI Chat uses a Skill and shows the tool response](docs/images/knowledge-hub-frame-14-skill-call.png)](docs/images/knowledge-hub-frame-14-skill-call.png)

*AI Chat uses a Skill and shows the tool response. Cropped from the accepted GIF, frame 14.*

<a name="quality-evaluation"></a>

### 15 Review the evaluation result

**On screen**  The synced run returns results. Answer-term and expected-document metrics are both 1.00. Invalid mock Judge JSON leaves semantic scores missing, and the gate does not pass.

**Try it**

1. Open **Evaluation** from the top navigation (`#/evaluation`) and create an experiment. Use an account with `evaluation:module_view`. The current implementation maps evaluation API read, edit, and run permissions to this module permission and still checks resource ownership. Regular users can access and work with only their own experiments and runs. System administrators can access other users’ experiments and runs. Prepare an isolated Langfuse project and a searchable demo document. The public RC3 installer leaves Langfuse off by default. Have the maintainer enable and configure it in the isolated evaluation environment before syncing or running an experiment.

   [![New experiment form in Evaluation](docs/images/readme-ui/15-evaluation-experiment-form.png)](docs/images/readme-ui/15-evaluation-experiment-form.png)

   *New experiment form in Evaluation. Source candidate UI preview with local read-only API fixtures. Chinese UI.*
2. Add an enabled case with the recorded question “Fictional Lantern KH151 的库存 Quantity 是多少？” (What is the stock quantity for Fictional Lantern KH151?). This case retrieves inventory from the document knowledge base. Set the reference answer to 47 items, the answer term to `47`, and the expected document to `synthetic-stock` if using the same fixture, or your published synthetic document’s actual title.

   [![Enabled inventory case with reference answer, term, and expected document](docs/images/readme-ui/15-evaluation-case-form.png)](docs/images/readme-ui/15-evaluation-case-form.png)

   *Enabled inventory case with reference answer, term, and expected document. Source candidate UI preview with local read-only API fixtures. Chinese UI.*

   Save, sync to the Langfuse Dataset, and run the experiment after sync completes.

   [![Dataset sync and Run disabled before sync](docs/images/readme-ui/15-evaluation-sync-run-controls.png)](docs/images/readme-ui/15-evaluation-sync-run-controls.png)

   *Dataset sync and Run disabled before sync. Source candidate UI preview with local read-only API fixtures. Chinese UI.*
3. Open the run details to see per-case results, aggregate scores, and the release-gate outcome. If the run cannot start, check the sync status, whether the case is enabled, and whether you synced again after editing it. If scores are low, check indexing and the Q&A account's document access before comparing the expected and actual answers.

[![Evaluation gate failed because the mock judge returned invalid scoring data](docs/images/knowledge-hub-frame-15-evaluation-result.png)](docs/images/knowledge-hub-frame-15-evaluation-result.png)

*Evaluation gate failed because the mock judge returned invalid scoring data. Original screenshot from the isolated synthetic run.*

[Separate Shanghai workbook example](examples/travel-policy.xlsx) · [Question and expected answer](examples/travel-policy.md)

## Quick Docker deployment

### Install the public RC3 images from a checkout

From the root of a checkout that includes the RC3 installer, run:

```sh
python3 deploy/public/prepare.py --install
```

The installer anonymously pulls the public `frontend-1.0.0-rc.3` and `backend-1.0.0-rc.3` images from [Docker Hub](https://hub.docker.com/r/yangjia8620/knowledge-hub/tags) using the manifest digests pinned in the [RC3 release manifest](deploy/public/registry-rc3/release.json). This path requires no local build, Node.js or development `.env` file. For older checkouts, follow the installation guide included in that checkout.

The installer creates `$HOME/knowledge-hub-rc3` and serves the app at http://127.0.0.1:39830/. Use an unused port such as `--port 39832` and a separate browser session when running alongside an older release. Each installation has its own directory, Compose project and volumes. Maintain an existing installation from its own runtime directory.

Use Python 3.9 or later, Docker with a local Linux container engine, and Compose 2.24 or later. The application images are `linux/amd64`, so ARM hosts need emulation. Initial setup needs network access for images and the IK plugin.

To register, open the registration page and activate your account.

[![Empty registration form in the source candidate](docs/images/readme-ui/candidate-register.png)](docs/images/readme-ui/candidate-register.png)

*Empty registration form in the source candidate. Source candidate UI preview with local read-only API fixtures. Chinese UI.*

After account activation, grant administrator access from the runtime directory with `python3 install.py --admin USERNAME`. Run `python3 install.py status` to view the stack, `python3 install.py stop` to stop it after pausing writes, and `python3 install.py` to start it again. Back up the full runtime directory, including the private `.kh` directory, together with the named volumes.

In **AI Q&A → Model settings**, a platform administrator can configure the answer model and a 1024-dimensional embedding model.

[![Answer and embedding model settings, with blank credentials](docs/images/readme-ui/candidate-model-config.png)](docs/images/readme-ui/candidate-model-config.png)

*Answer and embedding model settings, with blank credentials. Source candidate UI preview with local read-only API fixtures. Chinese UI.*

[RC3 deployment guide](deploy/public/registry-rc3/README.md) · [Backup and recovery](deploy/public/BACKUP_RESTORE.md)

For a specific older release, use the [RC2 public-image entry point](deploy/public/registry/README.md) (RC2 frontend, RC1 backend) or the [RC1 local archive guide](deploy/public/README.md).
