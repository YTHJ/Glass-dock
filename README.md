# GlassDock

**影音/家庭 NAS 的毛玻璃快捷按钮面板**：全屏壁纸 + 仅作用于壁纸的毛玻璃 + 居中快捷按钮网格。
Docker 单容器部署，Node.js 零第三方依赖，所有链接与 PIN 均加密保存，支持每按钮 4 位访问密码、免密记住、密码错误锁定与首页访问密码。

![首页 · 透明清玻璃（桌面端）](docs/screenshots/home-glass-desktop.png)

## 目录

- [功能特性](#功能特性)
- [界面截图](#界面截图)
- [快速开始（一键部署）](#快速开始一键部署)
- [手动部署](#手动部署)
- [使用说明](#使用说明)
- [环境变量](#环境变量)
- [数据卷、备份与迁移](#数据卷备份与迁移)
- [反向代理（HTTPS / 域名）](#反向代理https--域名)
- [安全说明](#安全说明)
- [本地开发与测试](#本地开发与测试)
- [常见问题（FAQ）](#常见问题faq)
- [目录结构](#目录结构)
- [许可证](#许可证)

## 功能特性

- **壁纸**：默认自动获取 Bing 每日壁纸并缓存到本地；也可在管理端上传自定义图片（jpg / png / webp，≤ 15MB），上传后立即启用。
- **毛玻璃只作用于壁纸**：模糊强度 0–40px、暗色遮罩浓度 0–80% 可调；按钮外观不受影响。
- **按钮网格**：数量 1–10 个；桌面端 5 列居中（最大宽度 930px，行距 52px、列距 40px，约 154×91px）；宽度 ≤640px 的手机端自动变为单列（按钮宽 240px，等距垂直排列）。
- **两套按钮风格**：
  - **透明清玻璃**（默认）：透明玻璃板 + 黄铜胶囊 + 四角螺钉；
  - **实木胡桃木板**：真实木纹 + 立体板边 + 两颗黄铜铆钉。
- **按钮上直接显示名称**；设置了 PIN 的按钮右上角显示小锁角标。
- **点击跳转**：
  - 未设 PIN（或关闭了「启用 4 位密码保护」）的按钮：点击直接跳转，不弹确认、不弹提示；
  - 设置了 PIN 的按钮：在居中弹窗中输入 4 位数字，**输对立即跳转**；支持取消按钮与 Esc 关闭。
- **每按钮独立 4 位 PIN**：可为每个按钮单独设置或留空；全局「启用 4 位密码保护」开关关闭时所有按钮免密跳转，但已保存的 PIN 与锁角标保留。
- **输错锁定**：输错提示剩余次数；连续输错达到上限（默认 5 次，可配置 1–50）后锁定（默认 30 分钟，可配置 1–1440 分钟）；**按 IP 全局累计（跨按钮共享）**，锁定期内即使输入正确 PIN 也会被拒绝；验证成功后计数清零；管理员可在设置页单独解除或全部解除锁定记录。
- **记住验证（免密记录）**：按按钮分别记住，有效期可选 7 天 / 30 天 / 永久（默认）/ 自定义 1–3650 天；记住后再次点击直接跳转，不弹窗。修改或清除按钮 PIN、关闭再开启「启用 4 位密码保护」、点击「清除所有免密记录」都会让对应免密记录立即失效。
- **首页访问密码（门禁）**：默认关闭。开启后访问首页先显示整页 4 位密码验证（错误次数与锁定规则复用「访问密码」设置，按 IP 计数）；验证通过后才显示按钮，并通过签名 HttpOnly Cookie 记住当前浏览器；关闭再开启或修改访问密码后旧记录立即失效。
- **安全设计**：
  - 按钮链接与 PIN 使用 **AES-256-GCM** 加密后存入 `data.json`，主密钥保存在 `/data/secret.key`（随机生成、权限 600、不随镜像分发）；
  - 管理密码使用 **scrypt** 哈希保存，永不回显；首页及公开接口不返回任何链接或 PIN；
  - 管理员登录连续输错 10 次锁定 10 分钟；
  - 点击带 PIN 的按钮需先验证，成功后签发一次性跳转令牌（默认 20 秒有效，绑定按钮与 IP），由 `/go/<id>?t=...` 校验后 302 跳转；无令牌或令牌错误返回 403；302 响应带 `Cache-Control: no-store`、`Referrer-Policy: no-referrer`，地址栏显示真实目标网址；
  - 所有 Cookie（管理会话、免密记录、首页门禁）均为签名 HttpOnly Cookie，且不在 Cookie 中包含链接或 PIN；
  - 严格的服务端校验、CSP（随机 nonce）、静态资源白名单、自定义请求头 + SameSite 的 CSRF 防护、常量时间比较；
  - 容器内以非 root 用户（`node`）运行。
- **管理后台 `/admin`**：按钮设置、按钮风格、壁纸、毛玻璃、首页访问密码、访问密码与记住验证、免密/锁定记录、修改管理密码；底部「保存设置」后首页即时生效。支持手机浏览器管理。
- **单容器、零第三方 npm 依赖**，首次启动引导设置管理密码。

## 界面截图

> 以下截图均由仓库内的 Playwright 测试脚本在真实运行的服务上生成（`node tests/e2e.cjs --screenshots`），非设计稿或模拟图。

### 首页 · 透明清玻璃（默认）

<p align="center">
  <img src="docs/screenshots/home-glass-desktop.png" width="72%" alt="首页 · 透明清玻璃（桌面端）">
  <img src="docs/screenshots/home-glass-mobile.png" width="22%" alt="首页 · 透明清玻璃（移动端）">
</p>

### 首页 · 实木胡桃木板

<p align="center">
  <img src="docs/screenshots/home-wood-desktop.png" width="72%" alt="首页 · 实木胡桃木板（桌面端）">
  <img src="docs/screenshots/home-wood-mobile.png" width="22%" alt="首页 · 实木胡桃木板（移动端）">
</p>

### 按钮 PIN 验证弹窗

<p align="center">
  <img src="docs/screenshots/pin-modal-desktop.png" width="56%" alt="PIN 验证弹窗（桌面端）">
  <img src="docs/screenshots/pin-modal-mobile.png" width="34%" alt="PIN 验证弹窗（移动端）">
</p>

### 首页访问密码（门禁）

<p align="center">
  <img src="docs/screenshots/gate-desktop.png" width="54%" alt="首页访问密码（桌面端）">
  <img src="docs/screenshots/gate-mobile.png" width="38%" alt="首页访问密码（移动端）">
</p>

### 首次设置 / 管理员登录 / 管理后台

<table align="center">
  <tr>
    <td align="center"><img src="docs/screenshots/setup.png" width="100%" alt="首次设置管理密码"><br>首次设置管理密码</td>
    <td align="center"><img src="docs/screenshots/login.png" width="100%" alt="管理员登录"><br>管理员登录 /admin</td>
  </tr>
</table>

<p align="center">
  <img src="docs/screenshots/admin-desktop.png" width="72%" alt="管理后台（桌面端，完整页面）">
  <img src="docs/screenshots/admin-mobile.png" width="22%" alt="管理后台（移动端，完整页面）">
</p>

## 快速开始（一键部署）

环境要求：可运行 Docker 的 Linux / 飞牛 fnOS / 群晖 DSM 7。
官方多架构镜像已发布到 GitHub Container Registry：**`ghcr.io/ythj/glass-dock:latest`**（版本标签 `:1.0.0`，支持 `linux/amd64` 与 `linux/arm64`）；同时也在 [GitHub Releases](https://github.com/YTHJ/Glass-dock/releases) 提供离线镜像包（单个约 58–59MB）。镜像已包含 `node:22-alpine` 运行时与应用代码，无需本地构建、不依赖 Docker Hub。

部署脚本会依次尝试：① `docker pull ghcr.io/ythj/glass-dock:<版本>`（自动匹配设备架构）→ ② 下载 Release 镜像包并 `docker load` → ③ 下载源码本地构建；设置 `GLASSDOCK_FORCE_BUILD=1` 可直接跳到本地构建。

手动 `docker pull`、离线镜像包导入与本地构建方式见下方[手动部署](#手动部署)。

不想使用一键脚本时，也可以按下方[手动部署](#手动部署)使用 Docker CLI / Docker Compose 安装。

> 通用环境变量（三个脚本均支持）：`GLASSDOCK_PORT`（对外端口）、`GLASSDOCK_DIR`（管理目录）、`GLASSDOCK_VOLUME`（Docker 命名卷名称，默认 `glassdock-data`）、`GLASSDOCK_SRC`（本地源码目录，直接本地构建）、`GLASSDOCK_FORCE_BUILD=1`（跳过拉取/预构建镜像，强制本地构建）、`GLASSDOCK_VERSION`（镜像版本 / 标签，默认 `1.0.0`）、`GLASSDOCK_IMAGE_REPO`（镜像仓库，默认 `ghcr.io/ythj/glass-dock`）、`GLASSDOCK_PULL=0`（跳过 GHCR 拉取，直接用 Release 镜像包）、`GLASSDOCK_IMAGE_URL`（自定义预构建镜像 `.tar.gz` 地址）。

### 1) Linux（Debian / Ubuntu / CentOS 等）

```bash
# 方式 A：直接一键执行（自动下载并导入预构建镜像）
curl -fsSL https://raw.githubusercontent.com/YTHJ/Glass-dock/main/deploy/install-linux.sh | sudo sh

# 方式 B：先克隆仓库再执行
git clone https://github.com/YTHJ/Glass-dock.git
cd Glass-dock
sudo sh deploy/install-linux.sh
```

- 默认管理目录：`/opt/glassdock`（仅保存 `docker-compose.yml`）
- 数据保存位置：Docker 命名卷 `glassdock-data`（挂载到容器 `/data`）
- 完成后访问 `http://<服务器IP>:4004`，首次访问会先进入 `/setup` 设置管理密码。
- 未安装 Docker 时脚本会尝试通过官方 `get.docker.com` 自动安装。

可选参数（环境变量）：

```bash
sudo GLASSDOCK_PORT=4005 GLASSDOCK_DIR=/srv/glassdock sh deploy/install-linux.sh
```

### 2) 飞牛 fnOS

在 fnOS 的「系统设置 → SSH」中开启 SSH，使用终端以管理员/root 登录后执行：

```bash
# 方式 A：一键执行（脚本自动下载并导入预构建镜像）
curl -fsSL https://raw.githubusercontent.com/YTHJ/Glass-dock/main/deploy/install-fnos.sh | sudo sh

# 方式 B：先克隆仓库再执行
git clone https://github.com/YTHJ/Glass-dock.git
cd Glass-dock
sudo sh deploy/install-fnos.sh
```

- 默认管理目录：`/vol1/1000/docker/glassdock`（若不存在 `/vol1/1000` 则使用 `/vol1/docker/glassdock`，仅保存 `docker-compose.yml`）
- 数据保存位置：Docker 命名卷 `glassdock-data`（挂载到容器 `/data`；可用 `GLASSDOCK_VOLUME` 自定义卷名）
- 若未安装 Docker，脚本会尝试自动安装；自动安装失败时请先在飞牛「应用中心」安装并启动 Docker，再重新运行脚本。
- 完成后访问 `http://<飞牛IP>:4004`。

自定义目录或端口：

```bash
sudo GLASSDOCK_DIR=/vol1/1000/docker/glassdock GLASSDOCK_PORT=4004 sh deploy/install-fnos.sh
```

### 3) 群晖 Synology DSM 7

1. 在 DSM「套件中心」安装并启动 **Container Manager**（旧版 DSM 为 Docker）。
2. 在「File Station」中确认存在共享文件夹 `docker`（没有则新建，路径为 `/volume1/docker`）。
3. 在「控制面板 → 终端机和 SNMP」中启用 SSH，使用管理员账号 SSH 登录后执行：

```bash
# 方式 A：一键执行（脚本自动下载并导入预构建镜像）
curl -fsSL https://raw.githubusercontent.com/YTHJ/Glass-dock/main/deploy/install-synology.sh | sudo sh

# 方式 B：先克隆仓库再执行
git clone https://github.com/YTHJ/Glass-dock.git
cd Glass-dock
sudo sh deploy/install-synology.sh
```

- 默认管理目录：`/volume1/docker/glassdock`（仅保存 `docker-compose.yml`）
- 数据保存位置：Docker 命名卷 `glassdock-data`（挂载到容器 `/data`；可用 `GLASSDOCK_VOLUME` 自定义卷名）
- 脚本会自动把 `/usr/local/bin` 加入 PATH 以找到 Docker CLI。
- 完成后访问 `http://<群晖IP>:4004`，也可以之后在 Container Manager 的「容器」列表中管理 `glassdock`。

> 提示：部分群晖机型（ARM）同样可用；若你的 DSM 版本较旧，请确保 Container Manager / Docker 套件已更新。

一键脚本执行完成后会打印访问地址、管理入口、数据卷名称以及常用维护命令（查看日志、重启、停止、重置管理密码）。

## 手动部署

### 方式零：GHCR 直接拉取（推荐）

```bash
# 拉取多架构镜像（amd64 / arm64 自动匹配；也可用固定版本 :1.0.0）
docker pull ghcr.io/ythj/glass-dock:latest

docker volume create glassdock-data
docker run -d \
  --name glassdock \
  --restart unless-stopped \
  -p 4004:4004 \
  -v glassdock-data:/data \
  -e TZ=Asia/Shanghai \
  ghcr.io/ythj/glass-dock:latest
```

- 镜像为多架构 manifest list：`linux/amd64` + `linux/arm64`，Docker 会自动选择与设备匹配的架构。
- 可用标签：`latest`、`1.0.0`（以及按架构区分的 `1.0.0-amd64` / `1.0.0-arm64`）。
- 公开镜像包可匿名拉取，无需 `docker login`；若提示 `unauthorized` / `denied`，请确认包的可见性为 public，或先执行 `docker login ghcr.io`（使用具有 `read:packages` 权限的令牌）。

### 预构建镜像（GitHub Release 压缩包，离线 / 备用）

[GitHub Releases](https://github.com/YTHJ/Glass-dock/releases) 提供可直接 `docker load` 的镜像压缩包（采用通用 `docker save` 格式，Docker 20.10 及以上版本均可导入；适合无法访问 `ghcr.io` 的环境）：

| 文件 | 镜像架构 | 适用设备 | 大小 |
| --- | --- | --- | --- |
| `glassdock-1.0.0-amd64.tar.gz` | linux/amd64 | Intel / AMD x86_64（常见 NAS、PC、服务器） | 约 59 MB |
| `glassdock-1.0.0-arm64.tar.gz` | linux/arm64 | ARM64 设备（如 64 位 ARM 群晖 / 飞牛、树莓派 4/5 64 位等） | 约 58 MB |

```bash
# 1) 按设备架构下载（x86_64 用 amd64；ARM64 用 arm64）
curl -fL --retry 3 -o glassdock-1.0.0-amd64.tar.gz \
  https://github.com/YTHJ/Glass-dock/releases/download/v1.0.0/glassdock-1.0.0-amd64.tar.gz

# 2) 导入镜像（导入后同时带有 glassdock:1.0.0 与 glassdock:latest 两个标签）
docker load -i glassdock-1.0.0-amd64.tar.gz
docker images | grep glassdock

# 3) 创建数据卷并启动
docker volume create glassdock-data
docker run -d \
  --name glassdock \
  --restart unless-stopped \
  -p 4004:4004 \
  -v glassdock-data:/data \
  -e TZ=Asia/Shanghai \
  glassdock:latest
```

- 镜像已包含 Node.js 运行时与应用代码，导入和启动都不需要访问 Docker Hub，适合无法直连外网的 NAS。
- 下载后可校验完整性（`sha256sum`）：
  - `glassdock-1.0.0-amd64.tar.gz`：`796582828d49cffa69ecae5b83e7e3649d253eb7962a5003ea4397ba8d5940e8`
  - `glassdock-1.0.0-arm64.tar.gz`：`c5a43aaf3f1212a779cb4c8a1df3b96e3193208145718317bd0572f1020a650f`
- 未提供 ARMv7（32 位 ARM）预构建镜像；这类设备可由一键脚本自动回退为本地源码构建，或按下方「Docker CLI」方式自行构建。

### 方式一：Docker CLI

```bash
git clone https://github.com/YTHJ/Glass-dock.git
cd Glass-dock

# 构建镜像（无第三方依赖，仅复制代码并安装 su-exec）
docker build -t glassdock:latest .

# 创建数据卷并启动
docker volume create glassdock-data
docker run -d \
  --name glassdock \
  --restart unless-stopped \
  -p 4004:4004 \
  -v glassdock-data:/data \
  -e TZ=Asia/Shanghai \
  glassdock:latest
```

浏览器打开 `http://<主机IP>:4004`。

### 方式二：Docker Compose

在项目源码目录中执行：

```bash
docker volume create glassdock-data
docker compose up -d --build
```

默认映射 `4004:4004`，数据保存在 Docker 命名卷 `glassdock-data`（挂载到容器 `/data`，`docker-compose.yml` 中已声明为 external 卷）。可以复制 `docker-compose.yml` 到其他目录，把 `build: .` 改为 `image: glassdock:latest`（需先完成一次镜像构建），并按需修改端口与卷名（同时修改挂载处与文件末尾的 `volumes`）。

### 安装后的目录与挂载关系

| 平台 | 管理目录（存放 `docker-compose.yml`） | 数据卷（命名卷） | 容器内挂载点 |
| --- | --- | --- | --- |
| Linux（脚本默认） | `/opt/glassdock` | `glassdock-data` | `/data` |
| 飞牛 fnOS（脚本默认） | `/vol1/1000/docker/glassdock` 或 `/vol1/docker/glassdock` | `glassdock-data` | `/data` |
| 群晖 DSM（脚本默认） | `/volume1/docker/glassdock` | `glassdock-data` | `/data` |
| Docker CLI 示例 | 源码目录 | `glassdock-data` | `/data` |
| Docker Compose（源码目录） | 源码目录 | `glassdock-data` | `/data` |

容器内 `/data` 的持久化内容：

- `data.json`：全部设置（链接与 PIN 为 AES-256-GCM 密文）、管理密码哈希、锁定/失败记录等；
- `secret.key`：32 字节随机主密钥（64 位十六进制，权限 600），用于加解密 `data.json` 中的敏感字段；
- `wallpaper-bing-YYYYMMDD.jpg`：Bing 每日壁纸本地缓存；
- `wallpaper-custom-*.{jpg,png,webp}`：上传的自定义壁纸。

### 更新

- 使用一键脚本的：直接再次执行一键命令（脚本会优先 `docker pull` 对应版本镜像，失败时依次回退 Release 镜像包与最新 `main` 源码本地构建，数据卷 `glassdock-data` 保持不变）；或在源码目录 `git pull` 后重新运行对应脚本。
- 手动部署的：`docker pull ghcr.io/ythj/glass-dock:latest`（或新版本标签）后 `docker rm -f glassdock` 并用原来的 `docker run ...` 命令重新启动；也可从 [Releases](https://github.com/YTHJ/Glass-dock/releases) 下载新版本镜像包 `docker load -i`，或 `git pull` 后重新 `docker build -t glassdock:latest .` 再重启（数据卷不变）。
- 更新前建议先执行 `sh deploy/backup.sh` 生成一个几 KB 的最小备份包（见下方「数据卷、备份与迁移」）。

## 使用说明

### 首次访问

1. 第一次打开 `http://<IP>:4004/` 会自动跳转到 `/setup`（首次设置页），设置**管理密码**（至少 6 位，建议字母 + 数字组合）。
2. 保存后自动进入管理后台 `/admin`。
3. 管理后台默认预置 4 个空按钮行，按需填写后点击页面底部「保存设置」。

> 管理后台入口为 `/admin`，首页不显示任何管理入口。之后管理会话 7 天内有效；修改管理密码后其他已登录会话立即失效。

### 首页

- 全屏壁纸 + 仅壁纸层毛玻璃；居中显示按钮网格，按钮名称直接显示在按钮上。
- 设置了 PIN 的按钮右上角带小锁角标。
- **无 PIN 按钮**：点击直接跳转（为当前标签页），无确认框、无提示。
- **有 PIN 按钮**：弹出居中 4 位密码弹窗，输入 4 位数字后自动验证：
  - 输错：提示「还可尝试 N 次」；
  - 输对：立即跳转到目标地址；
  - 取消按钮或 `Esc` 可关闭弹窗。
- 若开启「记住验证」，在有效期内（7 天 / 30 天 / 永久 / 自定义天数）点击该按钮不再弹窗，直接跳转。
- 若管理员开启了「首页访问密码」，打开首页时先显示整页 4 位访问密码验证，验证通过后显示按钮并记住当前浏览器。

### 管理设置（`/admin`）

| 区域 | 说明 |
| --- | --- |
| 按钮设置 | 按钮数量 1–10；每行可填「名称」「链接（http/https）」和「4 位密码」；点「显示」查看已保存的 PIN，点「清除」清空 PIN（清空后该按钮变为免密） |
| 按钮风格 | 透明清玻璃（默认）/ 实木胡桃木板，实时预览效果，保存后首页生效 |
| 壁纸 | Bing 每日壁纸 / 自定义图片；选择图片后点击「上传并启用」，支持 jpg / png / webp，最大 15MB；页面带当前壁纸缩略图预览 |
| 壁纸毛玻璃 | 模糊强度 0–40px、遮罩浓度 0–80%；仅覆盖壁纸，不影响按钮外观 |
| 首页访问密码 | 开关（默认关闭）+ 4 位访问密码，可显示/隐藏/清除；开启后「首页、跳转」都要先通过门禁 |
| 访问密码 | 「启用 4 位密码保护」总开关、错误次数上限（1–50，默认 5）、锁定时长（1–1440 分钟，默认 30）、记住验证开关、免密有效期（7 天 / 30 天 / 永久 / 自定义 1–3650 天）、清除所有免密记录、已锁定/失败记录（单独解除 / 全部解除） |
| 管理密码 | 输入新密码后「修改密码」立即生效（旧会话失效） |
| 顶部按钮 | 「打开首页」「退出登录」 |
| 底部 | 「保存设置」：所有修改都需要点击保存才会写入并生效 |

说明：

- 关闭「启用 4 位密码保护」后所有按钮点击直接跳转，已保存的 PIN 仍保留（重新开启后恢复生效）。
- 修改或清除某个按钮的 PIN、关闭再开启总开关、点击「清除所有免密记录」、关闭再开启「记住验证」都会让相关免密记录立即失效。
- 锁定记录按 IP 统计（PIN 验证与首页访问密码各自独立计数，但同一类内跨按钮共享），可在设置页「已锁定 / 失败记录」里单独或全部解除。
- 管理员登录单独限流：连续输错 10 次锁定 10 分钟。

## 环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `4004` | 服务监听端口（容器内固定为 4004；对外端口通过 `-p 宿主机端口:4004` 映射） |
| `HOST` | `0.0.0.0` | 监听地址 |
| `DATA_DIR` | 镜像内 `/data`；本地直接运行为 `./data` | 数据目录 |
| `TZ` | `Asia/Shanghai` | 时区（影响 Bing 每日壁纸日期与时间显示） |
| `TRUST_PROXY` | `true` | 是否信任反向代理传递的 `X-Forwarded-For`（用于按真实客户端 IP 计数与锁定）。直接暴露且前面无代理时可设为 `false` |
| `BING_ENABLED` | `true` | 是否自动抓取 Bing 每日壁纸；纯内网环境可设为 `false` |
| `BING_MKT` | `zh-CN` | Bing 壁纸市场（如 `zh-CN`、`en-US`、`ja-JP`） |
| `BING_BASE` | `https://www.bing.com` | Bing 接口地址（一般无需修改） |
| `TOKEN_TTL_MS` | `20000` | 带 PIN 按钮验证后的一次性跳转令牌有效期（毫秒），仅用于测试/调试 |

在 `docker run` 中用 `-e KEY=VALUE` 传入，或在 `docker-compose.yml` 的 `environment` 中配置。

## 数据卷、备份与迁移

所有状态都保存在 Docker 命名卷 **`glassdock-data`**（挂载到容器 `/data`）中，不占用宿主目录，只要不执行 `docker volume rm glassdock-data`，重建 / 更新容器都不会丢失数据。一键脚本、`docker-compose.yml` 与手动部署示例统一使用该卷名，可通过 `GLASSDOCK_VOLUME` 或 `-v <卷名>:/data` 自定义。

卷内持久化内容：

- `data.json`：全部设置（链接与 PIN 为 AES-256-GCM 密文）、管理密码哈希、锁定/失败记录等；
- `secret.key`：32 字节随机主密钥（64 位十六进制，权限 600），用于加解密 `data.json` 中的敏感字段；
- `wallpaper-bing-YYYYMMDD.jpg` / `wallpaper-custom-*.{jpg,png,webp}`：壁纸缓存（**不纳入最小备份**）。

### 备份（单个最小压缩包，几 KB）

```bash
# 在仓库 / deploy 目录所在主机执行；默认生成 glassdock-backup-YYYYmmdd-HHMMSS.tar.gz
sh deploy/backup.sh

# 或指定输出路径
sh deploy/backup.sh /path/to/glassdock-backup.tar.gz
```

备份包**只包含 `data.json` 与 `secret.key` 两个文件**，通常只有几 KB、耗时不到 1 秒。壁纸不打包：

- Bing 每日壁纸在恢复后会自动重新下载；
- 自定义壁纸恢复后请在管理后台重新上传（原图片仍在你自己的电脑 / 相册中）。

不使用脚本时，也可以直接用一条 Docker 命令打包（自定义过卷名请替换 `glassdock-data`）：

```bash
docker run --rm --entrypoint tar -v glassdock-data:/data:ro glassdock:latest \
  -C /data -czf - data.json secret.key > glassdock-backup.tar.gz
```

也可以直接在运行中的容器里打包：

```bash
docker exec glassdock tar -C /data -czf - data.json secret.key > glassdock-backup.tar.gz
```

### 恢复 / 迁移

```bash
# 在部署机器执行；数据卷不存在会自动创建，容器若在运行会自动停止并在恢复后重启
sh deploy/restore.sh glassdock-backup.tar.gz
```

迁移到新设备：先在新设备执行一键部署（自动创建 `glassdock-data` 卷与容器），再运行 `sh deploy/restore.sh <备份包>`，最后刷新页面即可。

不使用脚本时手动恢复：

```bash
docker stop glassdock
docker run --rm -i --entrypoint tar -v glassdock-data:/data glassdock:latest \
  -C /data -xzf - < glassdock-backup.tar.gz
docker start glassdock
```

> **`data.json` 与 `secret.key` 必须成对备份和恢复**：若更换或丢失 `secret.key`，已保存的链接和 PIN 将无法解密，只能重新填写。

### 忘记管理密码（重置）

停止容器后，用一次性容器执行 `--reset-admin` 清除管理密码，再启动容器重新进入 `/setup` 首次设置流程（按钮、链接、PIN、壁纸等设置都会保留）：

```bash
docker stop glassdock
docker run --rm -v glassdock-data:/data glassdock:latest node server.js --reset-admin
docker start glassdock
```

飞牛 / 群晖同样使用命名卷 `glassdock-data`（若自定义过卷名 / 容器名请替换）。也可以在运行中的容器内执行 `docker exec -u node glassdock node server.js --reset-admin` 后立即 `docker restart glassdock`（推荐使用上面的停止方式更稳妥）。

## 反向代理（HTTPS / 域名）

GlassDock 容器只监听 HTTP `4004` 端口，请用你自己的反向代理（Nginx / Caddy / Lucky / 飞牛或群晖自带反代）提供 HTTPS。要点：

- 转发到 `http://<NAS-IP>:4004`；
- 传递真实客户端 IP（`X-Forwarded-For`），服务默认 `TRUST_PROXY=true` 会读取它用于输错次数与锁定；如果你的代理不传递 XFF，请把 `TRUST_PROXY` 设为 `false`；
- **上传限制请调到 ≥ 16MB**，否则 15MB 的自定义壁纸上传会被代理拦截（Nginx 默认仅 1MB）。

Nginx 示例：

```nginx
server {
    listen 443 ssl http2;
    server_name dock.example.com;

    ssl_certificate     /etc/nginx/certs/dock.example.com.pem;
    ssl_certificate_key /etc/nginx/certs/dock.example.com.key;

    location / {
        proxy_pass http://127.0.0.1:4004;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        client_max_body_size 16m;
    }
}
```

Caddy 示例（自动 HTTPS，自动传递 X-Forwarded-For）：

```caddyfile
dock.example.com {
    reverse_proxy 127.0.0.1:4004
}
```

## 安全说明

- **链接与 PIN 加密存储**：使用 AES-256-GCM（密钥由 `/data/secret.key` 经 HKDF 派生）加密后写入 `data.json`；PIN 可逆加密仅用于管理员在设置页查看；公开页面、`/api/state` 与日志中均不包含链接或 PIN 明文。
- **管理密码**：scrypt（N=32768, r=8, p=1）哈希 + 随机盐保存；登录会话为签名 HttpOnly Cookie，修改密码后旧会话失效。
- **免密与门禁 Cookie**：签名 HttpOnly + SameSite=Lax；Cookie 内不含链接或 PIN，仅包含按钮/门禁指纹；修改对应 PIN、切换总开关、清除记录会轮换指纹使旧 Cookie 立即失效。
- **跳转保护**：带 PIN 的按钮点击流程为「验证 PIN 或已记住 → 签发一次性令牌（默认 20 秒，绑定按钮 + IP）→ `/go/<id>?t=...` → 302 跳转」；直接访问 `/go/<id>`（没有有效令牌）返回 403；302 响应带 `Cache-Control: no-store`、`Referrer-Policy: no-referrer`、`X-Robots-Tag: noindex, nofollow`，目标地址不暴露给当前页面的 Referer。
- **暴力破解防护**：PIN 按 IP 全局累计错误次数（默认 5 次锁定 30 分钟，可配置）；首页访问密码同样按 IP 计数与锁定；管理员登录 10 次错误锁定 10 分钟。锁定期内即使输入正确密码也会被拒绝。
- **请求防护**：服务端对全部输入做类型/长度/范围校验；写操作要求自定义请求头 `X-GlassDock: 1` 且校验同源（Origin / Referer）与 `Content-Type`；CSP 使用随机 nonce，前端全部使用 `textContent` 防 XSS；静态资源白名单校验并防目录穿越；比较敏感值使用常量时间比较。
- **运行安全**：容器默认以非 root 用户 `node` 运行；容器入口只负责准备 `/data` 权限后即降权。
- **上报与遥测**：无任何统计、遥测或外连（仅在你启用 Bing 每日壁纸时请求 `www.bing.com` 获取壁纸）。

## 本地开发与测试

环境：Node.js ≥ 20（已用 Node 22 验证），无需 `npm install` 即可运行。

```bash
# 启动（默认数据目录 ./data，端口 4004）
node server.js

# 集成测试：43 项接口 / 安全 / 流程测试（自动使用临时目录和随机端口）
node tests/run-tests.mjs
```

浏览器端到端测试（Playwright + Chromium，另需 `openssl` 生成临时自签名证书，用于本地 HTTPS 占位站点验证 302 跳转后的真实地址栏地址）：

```bash
npm i --no-save playwright
npx playwright install chromium

# 仅跑 E2E（28 项检查，零 console error / 零 CSP 违规检查）
node tests/e2e.cjs

# 跑 E2E 并通过真实运行的服务重新生成 docs/screenshots/ 下全部截图
node tests/e2e.cjs --screenshots
```

- E2E 使用临时数据目录与随机端口，不依赖外部网络（`E2E_BING=0` 可关闭 Bing 抓取）；`E2E_WALLPAPER=/path/to.jpg` 可替换测试上传的自定义壁纸（默认使用 `public/assets/wallpaper-demo.jpg`）。
- 脚本会通过 Chromium 的 `--host-resolver-rules` 把 `*.example.com` 解析到 `127.0.0.1` 的本地 HTTP/HTTPS 占位服务，因此无需真实外网即可验证跳转全流程。
- 当前验证结果：`tests/run-tests.mjs` 43 项全部通过；`tests/e2e.cjs` 28 项全部通过，`docs/screenshots/` 12 张截图全部由真实运行的服务生成。

## 常见问题（FAQ）

**Q1：第一次打开页面看到的是设置页而不是首页？**
首次使用时还没有管理密码，系统会自动跳转 `/setup` 让你设置管理密码（至少 6 位），保存后进入 `/admin`。

**Q2：忘记管理密码怎么办？**
按[数据卷、备份与迁移](#数据卷备份与迁移)中的「忘记管理密码（重置）」步骤执行 `--reset-admin`，会清除管理密码并重新进入首次设置流程，其他设置不受影响。

**Q3：忘记某个按钮的 PIN 怎么办？**
登录管理后台，在「按钮设置」对应行点击 PIN 输入框旁的「显示」即可查看已保存的 PIN，也可直接清除或修改。

**Q4：PIN 输错被锁定了怎么办？**
等待锁定时长结束（页面会显示剩余时间），或由管理员在「访问密码 → 已锁定 / 失败记录」中点击「解除」/「全部解除」。注意错误次数按 IP 全局累计，跨按钮共享；锁定期内即使输入正确 PIN 也会被拒绝。

**Q5：为什么点击按钮后地址栏显示的是目标网址？**
跳转采用 302 重定向，地址栏显示真实的目标地址，不嵌入 iframe、不改写页面；302 响应禁止缓存且不携带 Referer。

**Q6：免密记住为什么会失效？**
以下操作会让免密记录立即失效：修改或清除该按钮的 PIN；关闭再开启「启用 4 位密码保护」；点击「清除所有免密记录」；关闭再开启「记住验证」；管理员在设置里切换了相关开关。另外，更换浏览器 / 清除 Cookie / 无痕模式也会被视为新浏览器。免密有效期若设为 7 天 / 30 天 / 自定义天数，到期后需重新输入 PIN。

**Q7：开启「首页访问密码」后，为什么换浏览器又要输入？**
访问密码验证通过后通过签名 HttpOnly Cookie 记住当前浏览器，换浏览器或清除 Cookie 需要重新输入；修改访问密码或关闭再开启后所有旧记录都会失效。

**Q8：Bing 每日壁纸不显示 / 一直显示默认渐变背景？**
服务器无法访问 `www.bing.com`（内网、代理、DNS 等原因）时会使用上次缓存的壁纸；若从未成功获取过则显示内置渐变背景。可在管理后台上传自定义图片（上传并启用），或设置 `BING_ENABLED=false` 关闭抓取、`BING_MKT` 更换市场。

**Q9：上传自定义壁纸失败？**
仅支持 jpg / png / webp（按文件内容识别），文件大小不能超过 15MB。若使用反向代理，请确认代理的上传大小限制 ≥ 16MB（Nginx 的 `client_max_body_size`）。

**Q10：端口 4004 被占用 / 想换端口？**
容器内始终监听 4004，只需修改宿主机端口映射：脚本用 `GLASSDOCK_PORT=4005 sudo sh ...`；`docker run` 用 `-p 4005:4004`；Compose 修改 `ports` 为 `"4005:4004"`。

**Q11：反向代理后，某台设备输错 PIN 导致其他设备也被锁定？**
默认 `TRUST_PROXY=true`，服务会读取 `X-Forwarded-For` 的第一个地址作为客户端 IP。请确保反向代理正确传递 `X-Forwarded-For`（Nginx 用 `$proxy_add_x_forwarded_for`，Caddy 自动处理）；如果代理没有传递，所有请求会被识别为代理 IP 而共享锁定计数，此时请配置代理传递真实 IP，或确认直连场景下将 `TRUST_PROXY=false`。

**Q12：为什么设置页提示「已锁定 / 失败记录」？**
这是 PIN 或首页访问密码连续输错达到上限的 IP 记录（显示剩余锁定时间）。管理员可以在此单独解除或全部解除，也可以等待自动过期。

**Q13：群晖 / 飞牛上提示找不到 docker 或权限不足？**
请使用 root / `sudo` 运行脚本；群晖需先在套件中心安装并启动 Container Manager（或 Docker）；飞牛需先安装 Docker 应用（脚本也会尝试自动安装）。数据保存在 Docker 命名卷 `glassdock-data` 中，脚本会自动创建；容器入口会自动修正卷内权限。

**Q14：支持 ARM 设备吗？**
支持。GHCR 多架构镜像与 GitHub Releases 预构建包均提供 `linux/amd64` 与 `linux/arm64` 两种架构，一键脚本会自动识别架构并按需拉取/下载；ARMv7（32 位 ARM）暂无预构建镜像，但 Dockerfile 基于官方多架构镜像 `node:22-alpine`（linux/amd64、linux/arm64、linux/arm/v7），群晖 / 飞牛 ARM 机型可自动回退本地构建。

**Q15：容器为什么以非 root 运行？数据卷权限如何处理？**
容器入口以 root 启动，仅用于创建数据卷挂载点 `/data` 并修正其属主为 `node`，随后通过 `su-exec` 降权为 `node` 用户运行服务。你也可以用 `docker run --user 1000:1000` 直接以非 root 启动已就绪的数据卷。

**Q16：如何更新 GlassDock？**
再次运行一键脚本（优先拉取新版 GHCR 镜像，失败时回退 Release 镜像包或本地重建镜像并重建容器，数据卷 `glassdock-data` 不变）；或手动执行 `docker pull ghcr.io/ythj/glass-dock:latest` 后重启容器；也可从 [Releases](https://github.com/YTHJ/Glass-dock/releases) 下载新版镜像包 `docker load -i`，或克隆仓库后 `git pull` 再执行对应脚本。更新前建议先执行 `sh deploy/backup.sh` 生成最小备份包。

**Q17：这个项目会上传我的数据吗？**
不会。除启用 Bing 每日壁纸时的 `www.bing.com` 请求外，没有任何外部上报、统计或遥测；所有链接、PIN、设置都保存在你自己的 Docker 命名卷 `glassdock-data`（容器内 `/data`）中。

**Q18：浏览器要求 / 兼容性？**
支持现代浏览器（Chrome / Edge / Firefox / Safari，含手机端）。页面使用 `backdrop-filter` 实现毛玻璃，过旧的浏览器可能只显示半透明遮罩而无模糊效果。

**Q19：怎么直接 `docker pull`？需要能访问 Docker Hub 吗？**
执行 `docker pull ghcr.io/ythj/glass-dock:latest` 即可（多架构，amd64 / arm64 自动匹配），不依赖 Docker Hub。若 `ghcr.io` 无法访问，可由一键脚本或手动下载 [GitHub Releases](https://github.com/YTHJ/Glass-dock/releases) 中对应架构的 `glassdock-<版本>-<架构>.tar.gz`，再 `docker load -i` 导入（也可用 `GLASSDOCK_IMAGE_URL` 指向自建镜像包地址）。目前未在 Docker Hub 发布镜像。

**Q20：备份为什么这么小？壁纸会丢吗？**
备份包只包含 `data.json` 与 `secret.key`（通常几 KB，单个 `.tar.gz`），不包含壁纸：Bing 每日壁纸恢复后会自动重新下载，自定义壁纸需要重新上传。恢复时请使用 `sh deploy/restore.sh <备份包>`，两个文件必须成对恢复。

## 目录结构

```text
Glass-dock/
├── Dockerfile                  # Node 22 Alpine 镜像（非 root 运行）
├── docker-entrypoint.sh        # 容器入口：准备 /data 权限并降权为 node
├── docker-compose.yml          # Compose 配置（命名卷 glassdock-data，执行前先 docker volume create）
├── server.js                   # HTTP 服务入口（环境变量、--reset-admin）
├── package.json                # 零第三方依赖，仅脚本与引擎声明
├── lib/
│   ├── app.js                  # 路由、页面渲染、校验、会话/记住/门禁/令牌、管理 API
│   ├── bing.js                 # Bing 每日壁纸抓取与本地缓存
│   ├── crypto.js               # AES-256-GCM / HKDF / scrypt / 签名与指纹
│   ├── net.js                  # 安全响应头、CSP、Cookie、IP、请求体与 CSRF 校验
│   └── store.js                # data.json 读写与默认设置
├── public/
│   ├── index.html              # 首页模板（壁纸、按钮网格、PIN 弹窗、门禁）
│   ├── setup.html / login.html / admin.html
│   └── assets/                 # CSS/JS 与按钮、Logo、图标、演示壁纸等静态资源
├── deploy/
│   ├── install-linux.sh        # Linux 一键部署脚本
│   ├── install-fnos.sh         # 飞牛 fnOS 一键部署脚本
│   ├── install-synology.sh     # 群晖 Synology 一键部署脚本
│   ├── backup.sh               # 最小化备份：仅 data.json + secret.key，单个 tar.gz
│   └── restore.sh              # 从备份包恢复到命名卷（自动停/启容器）
├── docs/screenshots/           # 真实运行截图（由 E2E 脚本生成）
├── tests/
│   ├── run-tests.mjs           # 43 项接口 / 安全集成测试
│   └── e2e.cjs                 # Playwright 浏览器端到端测试 + 截图生成
└── LICENSE                     # MIT
```

## 许可证

[MIT](LICENSE)
