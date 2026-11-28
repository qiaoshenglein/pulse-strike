# 《脉冲突击》联网服务器部署指南

目标：把联网服务器放到你的云服务器上，朋友用浏览器打开 `http://服务器公网IP:8080` 就能直接玩（不用装任何东西，不用自己开 `npm run dev`）。

一台服务器同时可以开多个房间（默认最多 4 个），每个房间是一个独立的进程。

---

## 0. 需要什么

| 项目 | 要求 |
|---|---|
| 系统 | Ubuntu 20.04+ / Debian 11+ / 阿里云 Alibaba Cloud Linux 3 / Rocky / AlmaLinux 8+ / Windows Server 2016+ 都行。**CentOS 7 不行**（系统太老，装不了 Node 20 以上），建议换系统镜像 |
| CPU | 1 核就够（每个房间每步模拟不到 1 毫秒） |
| 内存 | 每个房间约 150–250 MB，网关约 50 MB。**1 GB 内存开 2 个房间，2 GB 开 4 个，4 GB 开 8 个**（用 `--max-rooms` 改） |
| 带宽 | 见第 8 节。4 人一局大约 0.5–1 Mbps；首次打开页面要下载约 2–3 MB |
| Node.js | 20.19 以上，或 22.12 以上（推荐 22 LTS） |
| 端口 | 一个 TCP 端口（默认 8080），要在**云控制台的安全组**里放行 |

---

## 1. 在你自己的电脑上打包

在项目目录运行：

```bash
npm run pack:server
```

会先构建游戏页面和服务器，然后生成：

- `release/pulse-strike-server/`：服务器上需要的全部文件（`dist/` 游戏页面、`server/dist/` 联网服务器、精简的 `package.json`、pm2 配置、启动脚本、这份文档）
- `release/pulse-strike-server.tar.gz`：上面那个文件夹的压缩包（Windows 10 以上自带 `tar` 命令）

---

## 2. 云控制台：放行端口

在云服务商的控制台里找到这台服务器的**安全组**（阿里云 / 腾讯云 / 华为云都叫这个名字），添加一条**入方向**规则：

- 协议：TCP
- 端口：8080
- 来源：0.0.0.0/0（所有人）

只放行 8080 和 SSH 的 22 就行，别的端口不用开。

---

## 3. 安装 Node.js

先用 SSH 登录服务器（Windows 上可以用自带的 `ssh root@公网IP`，或者云控制台网页上的「远程连接」）。

### Ubuntu / Debian

```bash
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs
node -v      # 应该显示 v22.x
```

### Alibaba Cloud Linux 3 / Rocky / AlmaLinux / RHEL 8+

```bash
curl -fsSL https://rpm.nodesource.com/setup_22.x | sudo bash -
sudo dnf install -y nodejs
node -v
```

### 上面的地址下载很慢（国内服务器常见）

用 nvm + 国内镜像：

```bash
curl -o- https://gitee.com/mirrors/nvm/raw/master/install.sh | bash
source ~/.bashrc
export NVM_NODEJS_ORG_MIRROR=https://npmmirror.com/mirrors/node
nvm install 22
node -v
```

装好以后，把 npm 也换成国内镜像（后面 `npm install` 快很多）：

```bash
npm config set registry https://registry.npmmirror.com
```

### Windows Server

到 <https://nodejs.org/zh-cn/download> 下载 22 LTS 的 Windows 安装包（.msi），一路下一步。

---

## 4. 上传、解压、安装

在**你自己的电脑上**（项目目录里）：

```bash
scp release/pulse-strike-server.tar.gz root@公网IP:/opt/
```

不习惯命令行的话，用 WinSCP、FileZilla，或者云控制台 / 宝塔面板的文件上传，把压缩包传到服务器的 `/opt/` 下面也一样。

然后在**服务器上**：

```bash
cd /opt
tar -xzf pulse-strike-server.tar.gz
cd pulse-strike-server
npm install --omit=dev      # 只装 ws 一个库，几秒钟
```

Windows Server：把 `release/pulse-strike-server` 文件夹整个拷到服务器（例如 `C:\pulse-strike-server`），在里面打开命令行运行 `npm install --omit=dev`。

---

## 5. 先试运行

```bash
./start.sh            # Windows：start.bat
```

看到这样的输出就说明启动了：

```
[网关 12:00:00] 联网服务器已启动：ws://localhost:8080/ws（房间列表：http://localhost:8080/rooms ...）
[网关 12:00:00] 游戏页面：http://localhost:8080/
```

在你自己的电脑上用浏览器打开 `http://公网IP:8080`：

1. 主菜单 →「联机」（服务器地址会自动填好，不用改）
2. 一个人点「创建房间」，把 4 位房间号发给朋友
3. 朋友打开同一个地址，填房间号点「加入」

打不开的话，先看第 10 节。确认能玩以后按 `Ctrl+C` 停掉，进行下一步。

---

## 6. 长期运行（关掉 SSH 也不停、服务器重启后自动启动）

用 pm2（Node 程序的进程管理工具）：

```bash
sudo npm install -g pm2
cd /opt/pulse-strike-server
pm2 start ecosystem.config.cjs
pm2 save
pm2 startup           # 它会打印一行命令，复制下来运行一次，以后开机自动启动
```

常用命令：

| 做什么 | 命令 |
|---|---|
| 看状态 | `pm2 status` |
| 看日志（实时） | `pm2 logs pulse-strike` |
| 重启 | `pm2 restart pulse-strike` |
| 停止 | `pm2 stop pulse-strike` |

**改房间数或端口**：编辑 `ecosystem.config.cjs` 里的 `args`（例如 `'--serve --port 8080 --max-rooms 2'`），然后运行 `pm2 restart pulse-strike`。改了端口记得同时改安全组。

**Windows Server**：用 `npm install -g pm2 pm2-windows-startup` 安装，`pm2-startup install` 设置开机启动，其余命令一样。另外还要在 Windows 防火墙里放行端口（用管理员 PowerShell）：

```powershell
New-NetFirewallRule -DisplayName "PulseStrike" -Direction Inbound -Protocol TCP -LocalPort 8080 -Action Allow
```

---

## 7. 更新到新版本

1. 在你的电脑上重新 `npm run pack:server`
2. 把新的压缩包传上去，解压覆盖：

   ```bash
   cd /opt && tar -xzf pulse-strike-server.tar.gz
   ```

3. 重启服务：

   ```bash
   cd pulse-strike-server && npm install --omit=dev && pm2 restart pulse-strike
   ```

注意：重启会关掉所有正在进行的房间，最好挑没人玩的时候。玩家那边要刷新页面（版本不一致时页面会提示）。

---

## 8. 看运行情况

| 地址 | 内容 |
|---|---|
| `http://公网IP:8080/rooms` | 现在有哪些房间、几个人、在第几章、每个房间的进程号 |
| `http://公网IP:8080/stats` | 正在进行的那一局的详细数据：每步模拟耗时、内存、每个玩家的延迟和流量 |

**带宽估算**：快照开了压缩，每个玩家每秒约 10–25 KB（敌人越多越高，第 4 章最高），以 `npm run nettest` 报告里「网线上实际发出」那一列为准。4 人一局约 40–100 KB/s，也就是 0.3–0.8 Mbps，4 局同时进行约 3 Mbps。

**首次打开页面**：要下载约 2–3 MB。服务器带宽是 1 Mbps 的话，第一次加载要 20 秒左右，之后浏览器有缓存就快了。

---

## 9. 用域名和 HTTPS（可选）

只和朋友玩，用 `http://IP:8080` 就够了。

想用域名的话需要注意：

- **中国大陆的服务器**：域名要先做 **ICP 备案**，否则云服务商会拦截 80 / 443 端口上的域名访问。
- **HTTPS**：页面是 `https://` 时，联机会自动改用 `wss://`。这时要在前面放一个 nginx 来处理证书和 WebSocket。

nginx 配置示例（证书可以用 certbot 免费申请）：

```nginx
server {
    listen 443 ssl;
    server_name game.example.com;
    ssl_certificate     /etc/letsencrypt/live/game.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/game.example.com/privkey.pem;

    location / {
        proxy_pass http://127.0.0.1:8080;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;      # WebSocket 必须有这两行
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_read_timeout 3600s;                    # 一局可能很长，别让 nginx 中途断开
    }
}
```

用了 nginx 以后，安全组里放行 443（以及 80，用来申请证书），8080 就可以不对外开放了。

---

## 10. 常见问题

**浏览器打不开 `http://IP:8080`**

1. 服务器上运行 `curl http://127.0.0.1:8080/rooms`：
   - 有输出：服务在运行，问题出在网络上，继续看第 2、3 条。
   - 没有输出：服务没起来，看 `pm2 logs pulse-strike` 里的报错。
2. 检查云控制台的**安全组**有没有放行 TCP 8080（入方向）。这是最常见的原因。
3. 检查系统防火墙：
   - Ubuntu：`sudo ufw status`，如果是 active，运行 `sudo ufw allow 8080/tcp`
   - Rocky / Alibaba Cloud Linux：`sudo firewall-cmd --add-port=8080/tcp --permanent && sudo firewall-cmd --reload`
   - Windows：见第 6 节的 PowerShell 命令

**页面能打开，但联机提示「连不上服务器」**

联机页里的服务器地址应该是 `ws://公网IP:8080/ws`（用服务器上的页面时会自动填好）。如果你是在自己电脑上用 `npm run dev` 打开的页面，要手动把地址改成服务器的。

**「游戏版本和服务器不一致，请刷新页面」**（v9.9 起联机协议升级了，旧页面连新服务器也会这样提示）

页面和服务器不是同一次打包的版本。按第 7 节更新服务器，然后刷新页面。

**「服务器上的房间满了」**

同时开着的房间数到了上限。等别的房间结束，或者加内存后调大 `--max-rooms`。没人的房间会自动关掉：大厅里没人 1 分钟、游戏中所有人都掉线 5 分钟。

**玩着玩着有人掉线**

他的英雄会由 AI 接着打（白鹭没有 AI，先进入观战，到下一个存档点复活）。用**同一个浏览器标签页**刷新、重新输入房间号加入，就能接回自己的英雄。掉线超过 5 分钟，他的座位会被让出来。

**卡顿、延迟高**

- 看 `/stats` 里的 `tick.p95`（每步模拟耗时）：远小于 33 才正常。如果接近 33，说明服务器 CPU 不够，减少同时进行的房间数。
- 联机页右上角显示的「延迟」就是网络往返时间：国内同省一般 20–50 毫秒，跨省 50–100 毫秒，超过 150 毫秒手感会明显变差。

**内存不够（日志里有 `JavaScript heap out of memory` 或进程被系统杀掉）**

减小 `--max-rooms`，或者给服务器加内存 / 加 1–2 GB 的 swap。

---

## 11. 后台管理和玩家账号（v9.9）

后台地址是 `http://公网IP:8080/admin`。能看负载、管理房间（踢人、关闭、发公告）、管理玩家账号（封禁、解封、重置密码、删除），以及修改服务器设置。

**管理员密码**

- 第一次启动时，如果没有指定密码，会随机生成一个，打印在日志里：`pm2 logs pulse-strike`，找「已随机生成后台管理员密码」那一行。登录后台后，在「设置」里改成你自己的。
- 也可以启动时直接指定：在 `ecosystem.config.cjs` 的 `args` 里加 `--admin-pass 你的密码`，或者设置环境变量 `PULSE_ADMIN_PASS`。

**数据存在哪**

账号、登录状态、服务器设置、操作记录都在 `/opt/pulse-strike-server/data/` 下面：

| 文件 | 内容 |
|---|---|
| `accounts.json` | 账号 |
| `config.json` | 设置和管理员密码哈希 |
| `events.log` | 操作记录 |
| `chat.log` | 聊天记录（v9.10，每行一条；超过 10 MB 自动改名成 `chat-日期.log` 再新开一个） |

注意：

- **更新版本时不要删这个目录**。按第 7 节解压覆盖不会动它。
- 建议定期备份：`tar -czf data-$(date +%F).tar.gz data/`
- 想换数据目录，启动时加 `--data /路径`。

**聊天管理**（v9.10）

- 后台「房间」卡片里能看到最近的聊天，玩家旁边有「禁言」；「聊天记录」页能按房间、内容、玩家名搜索。
- 「设置」里能关掉聊天、编辑屏蔽词（用逗号或换行分隔），保存后马上对所有房间生效。
- 注意：网页和服务器的联机协议升到了 4，更新时两边要一起换。

**安全**

- 后台没有 HTTPS 时，密码是明文传的。正式对外开放的话，建议按第 9 节配好 nginx + HTTPS，再用 `https://域名/admin` 登录。
- 后台登录连续失败 5 次会锁 10 分钟。

**常用操作**

| 想做什么 | 在后台哪里 |
|---|---|
| 更新服务器前不让人开新房间 | 设置 → 维护模式 |
| 通知所有人「10 分钟后重启」 | 房间 → 顶部输入框 → 发送公告 |
| 有人捣乱 | 房间 → 踢出；或者 玩家账号 → 封禁（在线的马上被踢出） |
| 玩家忘了密码 | 玩家账号 → 详情 → 重置密码，把新密码告诉他 |
| 只让有账号的人联机 | 设置 → 关掉「游客可以联机」 |
