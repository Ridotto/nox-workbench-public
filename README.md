# NOX - AI 短剧生产工作台

<div align="center">

**基于 TypeScript 全栈的 AI 短剧自动化生产平台**

[![Node Version](https://img.shields.io/badge/Node.js-22+-339933?style=flat&logo=node.js)](https://nodejs.org)
[![Vue Version](https://img.shields.io/badge/Vue-3.x-4FC08D?style=flat&logo=vue.js)](https://vuejs.org)
[![License](https://img.shields.io/badge/License-CC%20BY--NC--SA%204.0-lightgrey.svg)](https://creativecommons.org/licenses/by-nc-sa/4.0/)

[功能特性](#功能特性) | [快速开始](#快速开始) | [部署指南](#部署指南)

</div>

---

## 公开源码版

这是 NOX Film 的 Nox Workbench 源码快照，基于 NOX 最新工作区整理，包含尚未推送到原仓的分镜检索和提示词更新。不包含生产数据库、内部文档、真实项目素材或私有提交历史。

本项目基于火宝（Chatfire）的作品修改，保留原作者署名，按 [CC BY-NC-SA 4.0](LICENSE) 公开，许可不含商业用途。

## 项目简介

NOX 是一个 AI 短剧生产工作台，用来把剧本推进到角色、场景、道具、分镜、片段、故事板图、视频、配音、合成、合并和导出。

### 核心能力

- **AI 剧本处理**：解析剧本，提取角色、场景、道具和分镜信息。
- **资产管理**：管理角色、场景、道具、参考图和生成历史。
- **媒体生产**：支持故事板图、单镜头视频、片段视频、配音、合成和整集合并。
- **生产工作流**：围绕剧集、分镜版本、片段分组 / 片段准备和下游产物组织制作流程。

### 技术架构

```text
frontend/   - Nuxt 3 + Vue 3 + TypeScript
backend/    - Hono + Drizzle ORM + Mastra AI Agents + better-sqlite3
configs/    - 配置示例
data/       - SQLite 数据库 + 本地生成资源
skills/     - Agent 技能定义
```

---

## 功能特性

### 角色 / 场景 / 道具

- AI 提取与去重
- 图片生成、上传和当前图管理
- 角色音色分配与试听
- 跨集复用和待定冲突处理

### 分镜与片段

- AI 自动拆解分镜
- 分镜版本锁定
- 片段自动编排、手动拆分和合并
- 片段剧情说明和视频 Prompt 编译

### 媒体生成

- 角色图、场景图、道具图、故事板图
- 单镜头视频、片段视频、自定义修补镜头
- TTS 配音
- FFmpeg 合成与整集合并

### AI 配置

- 文本、图片、视频、音频配置管理
- OpenAI 兼容接口和多个媒体 provider adapter
- 模型能力声明驱动前端参数展示

---

## 快速开始

### 环境要求

| 软件 | 版本要求 | 说明 |
|---|---|---|
| Node.js | 22+ | 前后端运行环境 |
| npm | 9+ | 包管理工具 |
| FFmpeg | 4.0+ | 视频处理必需 |

安装 FFmpeg：

```bash
# macOS
brew install ffmpeg

# Ubuntu / Debian
sudo apt update && sudo apt install ffmpeg
```

验证安装：

```bash
ffmpeg -version
```

### 配置文件

复制并编辑配置文件：

```bash
cp configs/config.example.yaml configs/config.yaml
```

配置示例：

```yaml
app:
  name: "NOX API"
  version: "1.0.0"
  debug: false

server:
  port: 5679
  host: "0.0.0.0"
  cors_origins:
    - "http://localhost:3013"
    - "http://localhost:5679"

database:
  type: "sqlite"
  path: "./data/huobao_drama.db"

storage:
  type: "local"
  local_path: "./data/static"
  base_url: "http://localhost:5679/static"
```

AI 服务的 API Key 和模型参数在 Web 界面的「设置」页面中配置。

### 安装依赖

在项目根目录执行：

```bash
cd backend && npm install
cd ../frontend && npm install
```

### 启动项目

macOS 快捷方式：

```bash
./start-nox.command
```

也可以直接在 Finder 里双击仓库根目录的 `start-nox.command`。它会：

- 自动检查前后端依赖是否已安装
- 已有 `5679` / `3013` 监听时跳过，避免重复起服务
- 分别在新的 Terminal 窗口里启动后端和前端

如果只想先看它会执行什么，不真正拉起服务：

```bash
NOX_DRY_RUN=1 ./start-nox.command
```

开发模式：

```bash
# 终端 1：启动后端
cd backend
npm run dev

# 终端 2：启动前端
cd frontend
npm run dev
```

- 前端地址：`http://localhost:3013`
- 后端 API：`http://localhost:5679/api/v1`
- 前端代理 `/api` 和 `/static` 到后端

单服务模式：

```bash
cd frontend && npm run generate
cd ../backend && npm start
```

访问：`http://localhost:5679`

### 数据库

数据库表在首次启动时自动创建。默认路径是 `data/huobao_drama.db`，可通过环境变量覆盖：

```bash
DB_PATH=/path/to/your.db npm start
```

### 本地检查

```bash
cd backend && npm run typecheck
cd ../frontend && npm run build
```

---

## 部署指南

### Docker Compose

```bash
docker compose up -d
docker compose logs -f
docker compose down
```

### 本地 Docker 构建

```bash
docker build -t nox:latest .
docker run -d --name nox -p 5679:5679 \
  -v $(pwd)/data:/app/data \
  -v $(pwd)/configs/config.yaml:/app/configs/config.yaml \
  nox:latest
```

Linux 用户如需在容器内访问宿主机服务，可添加：

```bash
--add-host=host.docker.internal:host-gateway
```

### 传统部署

```bash
cd frontend && npm run generate && cd ..
cd backend && npm start
```

需要保留的目录和文件：

```text
backend/
frontend/dist/
configs/config.yaml
data/
skills/
```

Nginx 反向代理示例：

```nginx
server {
    listen 80;
    server_name your-domain.com;

    location / {
        proxy_pass http://localhost:5679;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    }
}
```

---

## 技术栈

### 后端

- Node.js 22+
- Hono
- Drizzle ORM + better-sqlite3
- Mastra + AI SDK
- FFmpeg
- Sharp

### 前端

- Nuxt 3，SPA 模式
- Vue 3 + TypeScript
- Vue Router 4
- CSS Variables
- Lucide Vue

---

## 常见问题

### Docker 容器如何访问宿主机的 Ollama？

使用 `http://host.docker.internal:11434/v1` 作为 Base URL。宿主机 Ollama 需要监听 `0.0.0.0`：

```bash
export OLLAMA_HOST=0.0.0.0:11434 && ollama serve
```

Linux 用户使用 `docker run` 时需额外添加 `--add-host=host.docker.internal:host-gateway`。

### FFmpeg 未安装或找不到？

确认 FFmpeg 已安装并在 PATH 中：

```bash
ffmpeg -version
```

### 前端无法连接后端 API？

检查后端是否启动、端口是否为 `5679`。开发模式下前端代理配置在 `frontend/nuxt.config.ts`。

### 数据库表未创建？

后端首次启动会自动创建表。若启动失败，先检查后端日志和数据库路径。

---

## 常用检查命令

```bash
cd backend && npm run typecheck
cd ../frontend && npm run build
```
