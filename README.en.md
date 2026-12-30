# Knowledge Hub

[简体中文](README.md) · [English](README.en.md)

Upload a travel lodging workbook, review and publish it, then use the knowledge graph, Smart Search, and AI Q&A to find the lodging limit for Hangzhou and verify it in the cited worksheet.

![Eight-second Knowledge Hub demo showing upload, review, publishing, indexing, the knowledge graph, search, Q&A, and citation verification](docs/images/knowledge-hub-demo.gif)

[Eight-step walkthrough](#excel) · [Download the separate Excel example](examples/travel-policy.xlsx) · [Separate example question and expected answer](examples/travel-policy.md)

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
