# Knowledge Hub

[简体中文](README.md) · [English](README.en.md)

Upload a travel policy in Excel, ask Knowledge Hub about the nightly lodging limit in Shanghai, and expand the source to check the amount and unit.

[Watch the 30-second demo](https://lbgcrm015.58wos.com.cn/MnrjIhGfEMSp/video/Knowledge-Hub-demo-30s.mp4)

**[Download the Excel sample](examples/travel-policy.xlsx)** · [Four-step tutorial](#excel) · [Question and expected answer](examples/travel-policy.md)

**The screenshot shows the RC1 Chinese UI.** The running RC1 application parsed the synthetic workbook, retrieved the evidence, and displayed the source. A local mock endpoint supplied embeddings, intent planning, and answers. The run covered this Chinese demo workflow.

<a name="citation"></a>

[![RC1 Chinese UI. What is the lodging limit in Shanghai in yuan per person per night? The answer is 580 yuan per person per night with medium confidence. The expanded travel-policy source shows the header, Shanghai 580, and View excerpt.](docs/images/excel-citation.png)](docs/images/excel-citation.png)

RC1 Chinese UI · Mock answer · Source expanded, excerpt drawer closed.

<a name="excel"></a>

## Check a lodging limit in a travel policy

Follow the [public-image installation guide](deploy/public/registry/README.md) (in Chinese) to set up the application and configure the embedding and answer models. All spending limits in this workbook are fictional.

### 01 Upload the workbook

In **知识管理 → 我的文档** (Knowledge management → My documents), select **文件上传** (Upload file) and choose [travel-policy.xlsx](examples/travel-policy.xlsx). Keep the Markdown file for comparison. Upload only the workbook.

[![RC1 Chinese UI. My documents lists travel-policy.xlsx as an XLSX draft.](docs/images/excel-upload.png)](docs/images/excel-upload.png)

### 02 Review and publish

An administrator approves the document in **审核工作台** (Review desk). The uploader then publishes it manually in **我的文档** (My documents). Confirm publication and wait for parsing and indexing. If a draft preview returns HTTP 404 or keeps loading, check its publication status first.

[![RC1 Chinese UI. My documents shows travel-policy.xlsx as published, with a View details link in the build history column.](docs/images/excel-publish.png)](docs/images/excel-publish.png)

### 03 Ask a question

Open **AI智能问答** (AI Q&A). Under **知识范围** (Knowledge scope), select **文档** (Documents), then enter and send the question below. This control sets the search scope for documents.

> 上海的住宿费上限是多少元每人每晚？请给出依据。

The question asks “What is the lodging limit in Shanghai in yuan per person per night? Please cite the source.”

[![RC1 Chinese UI before sending. Documents is selected under Knowledge scope. The Chinese question asks for the Shanghai lodging limit per person per night and supporting evidence.](docs/images/excel-question.png)](docs/images/excel-question.png)

The workbook `travel-policy.xlsx` was the only source. The mock endpoint extracted 580 from the retrieved evidence and answered **580 yuan per person per night**.

### 04 Check the source

Expand **参考来源 1** (Source 1) and compare the [source card in the first image](#citation). Its title is `travel-policy` and the answer confidence is 中 (medium). Select **查看片段** (View excerpt) to see this message.

> 无法精确定位，以下为当前可查看的证据片段。

The app could not pinpoint the exact location and is showing the available evidence. The excerpt contains **the header and three city rows**. Read the heading **住宿费上限（元/人/晚）** (lodging limit in yuan per person per night), then find **上海** (Shanghai) and **580**.

To check individual cells, open the [original workbook](examples/travel-policy.xlsx) manually and select the **差旅政策** sheet. Read the unit in B1, the city in A2, and the amount in B2.

## Quick Docker deployment

### RC2 standalone deployment package (pending release)

`deploy-v1.0.0-rc.2.tar.gz` and its companion `.sha256` checksum file are pending release. Once published, get both files from [GitHub Releases](https://github.com/YangJ-rg/knowledge-hub/releases), verify the archive, and follow the installation guide included in it. The RC2 installer fetches the `frontend-1.0.0-rc.2` and `backend-1.0.0-rc.1` images by pinned digest.

### Install from a checkout that includes the RC2 configuration

From the repository root, run:

```sh
python3 deploy/public/registry/prepare.py --install
```

The installer creates `$HOME/knowledge-hub-rc2` and serves the app at http://127.0.0.1:39830/. Use an unused port such as `--port 39832` and a separate browser session when running alongside RC1. Each installation has its own directory, Compose project, and volumes. A publicly available older checkout should be installed using its own guide.

Use Python 3.9 or later, Docker with a local Linux container engine, and Compose 2.24 or later. The application images are linux/amd64, so ARM hosts need emulation. Initial setup needs network access for images and the IK plugin.

After account activation, grant administrator access from the runtime directory with `python3 install.py --admin USERNAME`. Run `python3 install.py status` to view the stack, `python3 install.py stop` to stop it after pausing writes, and `python3 install.py` to start it again. Back up the full runtime directory, including the private `.kh` directory, together with the named volumes.

[Docker Hub tags](https://hub.docker.com/r/yangjia8620/knowledge-hub/tags) · [Deployment guide](deploy/public/registry/README.md) · [Backup and recovery](deploy/public/BACKUP_RESTORE.md)
