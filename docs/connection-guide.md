# 首次連線指南

> `herdr-pane --add-remote` 已實作。程式收集 SSH 位置與 session，再交給 Herdr 原生互動流程。

![新增遠端：提供位置、完成 SSH 與原生 Herdr 設定、儲存後返回選單](diagrams/svg/02-add-remote.svg)

## 準備什麼

- 本機具備 Python 3.9 以上、相容的 Herdr 與 OpenSSH client；使用 macOS 或 Linux。
- 能透過既有內網、VPN 或其他已核准的網路路徑到達遠端。
- 已取得遠端主機的合法 SSH 存取；使用自己的金鑰或該環境要求的驗證方式。
- 知道 SSH 別名或 SSH 位置，例如 `build-box`、`developer@build.example.invalid`。

所有範例都是虛構的；`.invalid` 網域不能作為實際連線目標。

## 引導的使用方式

```sh
# 尚未知道參數格式時，由工具逐步詢問
herdr-pane --add-remote

# 已有 SSH 別名
herdr-pane --add-remote build-box

# 直接提供帳號與主機
herdr-pane --add-remote developer@build.example.invalid
```

引導階段如下；原生驗證／安裝畫面的出現順序依 Herdr 版本而定：

1. **輸入位置**：取得 SSH 別名或目標；已有參數時沿用，不重複詢問。
2. **檢查輸入**：拒絕空白值、控制字元與不支援格式；不把輸入當 shell 程式執行。
3. **確認 session**：詢問 session 名稱，按 Enter 選 default；也可帶入 `--remote-session <name>`。一筆 profile 對應一個 session。
4. **交由 Herdr 原生流程處理**：呼叫 `herdr machine add <ssh_target> --remote-session <name>`，保留互動式 SSH 驗證與主機金鑰確認。明確傳入 session，避免各版本預設選擇不同。
5. **檢查遠端 Herdr**：必要的安裝、更新或替換詢問，必須由使用者自行決定，工具不可自動回答。原生新增流程會確認並啟動所選的遠端背景 server；若名稱不存在，會建立新的 session。請先確認名稱，這一步會改變遠端執行狀態。
6. **確認結果**：成功才重新讀取儲存的 profile；不從顯示名稱推算 profile ID。
7. **回到選單**：列出新增遠端中的 agent，和本機 agent 一起編號。

輸入空白位置可取消；Ctrl+C 退出。格式錯誤會說明並退出，修正參數後重新執行。原生設定失敗時回到既有清單。原生新增若失敗，不自行寫入一筆看似完成的設定。

## 常見結果

| 畫面或結果 | 使用者下一步 | 工具應如何處理 |
| --- | --- | --- |
| 尚未設定遠端 | 執行 `--add-remote`，也可先用本機 | 正常列出本機 |
| SSH 主機名稱無法解析 | 檢查別名、DNS 與網路 | 顯示可讀錯誤，不修改設定 |
| 密碼、金鑰密語或 MFA | 在原生 SSH 畫面完成 | 不記錄、不代填、不寫進文件 |
| 未知／變更的主機金鑰 | 依組織流程核對主機身分 | 不關閉 host-key checking |
| 沒有相容的遠端 Herdr | 在原生詢問中決定是否安裝 | 不做無人確認的安裝或升級 |
| 要求停止／替換執行中的 server | 未安排維護時取消，保留工作 | 不自動答應、不重啟 session |
| profile 名稱重複 | 依原生流程提供不同標籤 | 不覆蓋既有連線 |
| 設定成功但沒有 agent | 先在該 session 啟動 agent，再刷新 | 顯示空清單，不宣告連線失敗 |
| 非互動 shell 找不到 Herdr | 修正安裝位置或指定受支援位置 | 探索已知安裝路徑，失敗時明確報錯 |

## 連線設定與憑證各自存放

- Herdr profile 保存連線名稱、SSH 目標與 session 等連線資訊。
- SSH 金鑰、密碼管理與主機信任交由原生 SSH／系統機制管理。
- `herdr-pane` 不建立第二套密碼儲存格式，也不要求將現有 SSH 設定上傳到 repository。
- 分享工具本身不會授予存取權。能否看見 agent，仍取決於連線者已有的權限。

## 已有 SSH 別名的使用者

以下僅為自行設定的範例，不能直接拿來連線：

```sshconfig
Host build-box
    HostName build.example.invalid
    User developer
```

有自訂埠號、代理、金鑰或驗證政策時，沿用自己的 SSH 設定，不在啟動器內寫死環境專屬值。

## 透過 Rex 轉送連入遠端

假設你坐在 A，要用 Herdr 操作 B。若 A 已能用 SSH 直連 B，可直接在 Herdr 加入既有的 SSH 別名。以下流程適用於 B 能連到 A 的 Rex、A 需要透過這條連線回到 B 的情況。

1. **在 B 建立轉送。** 確認 B 的 SSH 服務已啟用，你的帳號有登入權限。在 B 的 Rex 開啟本機終端，將下方的示範網址換成 A 的 Rex 網址，再執行指令。挑選 A 上未使用的連接埠，以下以 `22022` 為例。

   ```sh
   rex -S https://receiver.example.invalid forward share --bind 127.0.0.1 --port 22022 127.0.0.1:22
   ```

   左側的監聽位址在 A，右側的 SSH 服務在 B。等 Rex 顯示 `127.0.0.1:22022` 後，讓指令保持執行。綁定 loopback 可讓入口只在 A 本機接聽。

2. **在 A 設定 SSH 別名。** 將下例加入 A 的 `~/.ssh/config`。帳號與金鑰路徑均為示意，請改用平常登入 B 的設定，埠號須與第一步相同。

   ```sshconfig
   Host lab-via-rex
       HostName 127.0.0.1
       Port 22022
       User developer
       IdentityFile ~/.ssh/example_lab_key
       IdentitiesOnly yes
   ```

3. **在 A 驗證並加入 Herdr。** 先執行 `ssh lab-via-rex`，首次連線時核對 B 的 SSH 主機金鑰。成功登入後輸入 `exit` 回到 A，再執行：

   ```sh
   herdr machine add lab-via-rex
   herdr-pane --list
   ```

   若 A 的 Rex 也要連到 B，可在 **Add Remote Host** 使用 `ssh://lab-via-rex`，讓兩個工具沿用同一組 SSH 設定。此連線的 **Forwards** 欄可留空。

### 清單只有部分來源成功時

| 現象 | 如何判讀與處理 |
| --- | --- |
| SSH 顯示 `Connection refused` | 確認 B 的轉送仍在執行、A 使用的埠號與 Rex 輸出一致，且 B 的 SSH 服務正在接聽。 |
| Herdr 能列出 agent，但 Rex 查詢顯示 `Permission denied` | 對照兩邊儲存的 SSH 目標。直接使用 loopback 網址時，OpenSSH 不會套用只寫在別名底下的專用金鑰。可讓兩邊都使用同一別名。 |
| 新 profile 成功，舊區網 profile 逾時 | 用 `herdr machine list --json` 核對來源。暫時用不到的舊連線可用 `herdr machine disable PROFILE_ID` 停用，日後用 `herdr machine enable PROFILE_ID` 恢復。 |
| 只有 local 回報 `server_not_running` | 本機 Herdr server 未執行。遠端已列出的 agent 仍可選取。 |

## 原生功能依據

Herdr 0.9.5 的 `machine add` 文件描述互動式 session 選擇；0.9.1 文件則描述 default 與明確的 `--remote-session` 參數。兩者都可能在設定時啟動遠端背景 server，並在需要替換執行中 server 時詢問使用者。參考 [0.9.5 文件](https://raw.githubusercontent.com/herdrdev/herdr/v0.9.5/docs/next/website/src/content/docs/connecting-machines.mdx) 與 [0.9.1 文件](https://raw.githubusercontent.com/herdrdev/herdr/v0.9.1/docs/next/website/src/content/docs/connecting-machines.mdx)。本工具固定明確指定 session，不依賴版本判斷。不同版本字串本身不代表一定需要替換 server；應檢查實際相容能力。

SSH 位置支援英數別名、`user@host`、`ssh://user@[IPv6]`，以及 `ssh://user@host:port`。Session 使用英數字、點、底線或連字號，長度 1–64，並以英數字開頭。複雜代理、金鑰與自訂埠號建議放在自己的 SSH config，以別名連線。
