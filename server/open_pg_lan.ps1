param(
  [string]$PgBin = "",
  [string]$DataDir = "",
  [string]$Port = "5433",
  [string]$Role = "xiaobing",
  [string]$Password = "000831",
  [string]$DbName = "xiaobing",
  [switch]$SkipFirewall,
  [switch]$SkipRestart
)

# XiaoBing - open PostgreSQL to LAN and create the admin role.
# 设计要点（都是踩过的坑）：
#  1) 纯 ASCII 输出：cmd/PowerShell 代码页不一致会把中文变成乱码，用户只看英文。
#  2) 不用 pg_ctl start：在 PowerShell 里它会一直占着控制台不返回，脚本看起来卡死。
#     改用 Start-Process postgres.exe -WindowStyle Hidden 后台起，再轮询就绪。
#  3) 先判断 PG 是不是 Windows 服务：服务托管时再调 pg_ctl restart 会和服务拉起的进程打架，
#     直接弹出 PostgreSQL Server 已停止工作。服务托管就只用 Restart-Service。
#  4) 每一步都有超时，任何一步失败都打印原因并退出，不会无声 hang 住。

$ErrorActionPreference = "Continue"
function Say($m) { Write-Host $m }
function Fail($m) { Write-Host ("X " + $m); exit 1 }
function Info($m) { Write-Host ("  " + $m) }

Say "======================================================"
Say " XiaoBing - open PostgreSQL to LAN"
Say "======================================================"
Say ("time: " + (Get-Date -Format "yyyy-MM-dd HH:mm:ss") + "   ps: " + $PSVersionTable.PSVersion.ToString())

# ---------- 1. locate bin ----------
$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
if (-not $PgBin) { $PgBin = $env:PG_BIN }
if (-not $PgBin) {
  $cands = @(
    (Join-Path $root "pg\pgsql\bin"),
    (Join-Path $root "pg\bin"),
    (Join-Path $root "pgsql\bin"),
    "D:\B1ceee\pg\pgsql\bin",
    "D:\Program Files\B1Cee\pgsql\bin",
    "D:\Program Files\B1Cee\pg\bin",
    "C:\Program Files\PostgreSQL\17\bin",
    "C:\Program Files\PostgreSQL\16\bin"
  )
  foreach ($c in $cands) { if (Test-Path (Join-Path $c "psql.exe")) { $PgBin = $c; break } }
}
if (-not $PgBin -or -not (Test-Path (Join-Path $PgBin "psql.exe"))) {
  Fail "psql.exe not found. Set PG_BIN then rerun. Example:  $env:PG_BIN='D:\Program Files\B1Cee\pgsql\bin'"
}
$psql = Join-Path $PgBin "psql.exe"
$pgctl = Join-Path $PgBin "pg_ctl.exe"
$pgserver = Join-Path $PgBin "postgres.exe"
Say ("bin : " + $PgBin)

function Invoke-Psql([string]$sql, [string]$db = "postgres", [string]$user = "postgres", [string]$p = "", [string]$h = "127.0.0.1", [string]$pw = "") {
  if (-not $p) { $p = $Port }
  # -w = 绝不停下来问密码；否则密码为空时 psql 会交互式等待输入，脚本看起来像卡死。
  $env:PGPASSWORD = $pw
  $o = & $psql -w -h $h -p $p -U $user -d $db -t -A -v ON_ERROR_STOP=1 -c $sql 2>&1
  $rc = $LASTEXITCODE
  $env:PGPASSWORD = ""
  return @{ code = $rc; out = ($o -join "`n") }
}

# ---------- 2. 确认端口与数据目录 ----------
# 端口以参数/约定为准（这台机的网页服务就是按 5433 连库的），
# 只用探测做"诊断提示"：如果发现库跑在别的端口，说明端口对不上，重启时纠正回 5433。
$running = ((Invoke-Psql "select 1;").code -eq 0)
if (-not $running) {
  foreach ($x in @("5433", "5432", "5434")) {
    if ($x -ne $Port -and (Invoke-Psql "select 1;" "postgres" "postgres" $x).code -eq 0) {
      Info ("note: database answers on port " + $x + " but this install expects " + $Port + "; it will be restarted on " + $Port)
      break
    }
  }
}

if (-not $DataDir) {
  if ($running) {
    $r0 = Invoke-Psql "show data_directory;"
    if ($r0.code -eq 0 -and $r0.out.Trim()) { $DataDir = $r0.out.Trim() }
  }
}
if (-not $DataDir -or -not (Test-Path (Join-Path $DataDir "postgresql.conf"))) {
  # 服务没起来时，按 bin 的上级目录推断 data 目录
  $par = Split-Path -Parent $PgBin
  $guess = @(
    (Join-Path $par "data"),
    (Join-Path (Split-Path -Parent $par) "data"),
    (Join-Path (Split-Path -Parent $par) "pg\data"),
    $env:PGDATA
  )
  foreach ($g in $guess) {
    if ($g -and (Test-Path (Join-Path $g "postgresql.conf"))) { $DataDir = $g; break }
  }
}
if (-not $DataDir -or -not (Test-Path (Join-Path $DataDir "postgresql.conf"))) {
  Fail "cannot find the data directory (postgresql.conf). Start PostgreSQL once, or pass -DataDir <path>."
}
$DataDir = (Resolve-Path $DataDir).Path
Say ("data: " + $DataDir)

if (-not $running) { Info "server not reachable now; it will be started after the config change" }
Say ("port: " + $Port)

# ---------- 3. backup + edit config ----------
$stamp = Get-Date -Format "yyyyMMdd_HHmmss"
$conf = Join-Path $DataDir "postgresql.conf"
$hba = Join-Path $DataDir "pg_hba.conf"
foreach ($f in @($conf, $hba)) {
  Copy-Item $f ($f + ".bak_" + $stamp) -Force
  Info ("backup: " + (Split-Path -Leaf $f) + ".bak_" + $stamp)
}

$lines = [IO.File]::ReadAllLines($conf)
$out = New-Object System.Collections.Generic.List[string]
$hit = $false
foreach ($ln in $lines) {
  if ($ln -match "^\s*listen_addresses\s*=") {
    if (-not $hit) { $out.Add("listen_addresses = '*'"); $hit = $true }
    continue
  }
  $out.Add($ln)
}
if (-not $hit) { $out.Add(""); $out.Add("# xiaobing: allow LAN"); $out.Add("listen_addresses = '*'") }
[IO.File]::WriteAllLines($conf, $out, (New-Object Text.UTF8Encoding($false)))
Say "OK  postgresql.conf: listen_addresses = '*'"

$hbaText = [IO.File]::ReadAllText($hba)
if ($hbaText -notmatch "xiaobing: LAN") {
  [IO.File]::AppendAllText($hba, "`r`n# xiaobing: LAN`r`nhost    all             all             0.0.0.0/0               scram-sha-256`r`n", (New-Object Text.UTF8Encoding($false)))
  Say "OK  pg_hba.conf: LAN rule appended"
} else {
  Say "OK  pg_hba.conf: LAN rule already present"
}

function Wait-Db([int]$seconds) {
  $deadline = (Get-Date).AddSeconds($seconds)
  while ((Get-Date) -lt $deadline) {
    if ((Invoke-Psql "select 1;").code -eq 0) { return $true }
    Start-Sleep -Seconds 2
  }
  return $false
}

# ---------- 4. restart ----------
if (-not $SkipRestart) {
  Say "... restarting PostgreSQL"

  # 关键：PG 若由 Windows 服务托管，就绝不能用 pg_ctl restart，否则和服务拉起的进程互踩，
  # 服务器上就是这么弹出 "PostgreSQL Server 已停止工作" 的。
  $svc = $null
  try {
    $all = Get-CimInstance Win32_Service -ErrorAction SilentlyContinue |
      Where-Object { $_.PathName -and ($_.PathName -match 'postgres|pgsql') }
    $hit = $all | Where-Object { $_.PathName -like ("*" + $DataDir + "*") } | Select-Object -First 1
    if (-not $hit -and $all) { $hit = @($all)[0] }
    $svc = $hit
  } catch { }
  if ($svc) { Say ("    service found: " + $svc.Name + "  state=" + $svc.State) }

  if ($svc) {
    $name = $svc.Name
    $job = Start-Job -ScriptBlock {
      param($n)
      $s = Get-Service -Name $n -ErrorAction Stop
      if ($s.Status -eq 'Stopped') { Start-Service -Name $n -ErrorAction Stop }
      else { Restart-Service -Name $n -Force -ErrorAction Stop }
    } -ArgumentList $name
    $msg = @()
    if (Wait-Job $job -Timeout 90) {
      $msg = @(Receive-Job $job 2>&1)
    } else {
      Stop-Job $job -ErrorAction SilentlyContinue
      Info "Restart-Service did not finish in 90s, keep waiting for the database"
    }
    Remove-Job $job -Force -ErrorAction SilentlyContinue
    if ($msg) { Info ("service restart says: " + (($msg | ForEach-Object { $_.ToString() }) -join " ")) }
  } else {
    Say "    no Windows service found, portable mode: pg_ctl stop, then pg_ctl start"
    # 无条件先停：端口可能对不上（库在 5432、网页连 5433），只按 5433 判断会漏掉
    # 还在占用数据目录的旧实例，接着 start 就会因为 postmaster.pid 起不来。
    $lock = Join-Path $DataDir "postmaster.pid"
    $needStop = $running -or (Test-Path $lock) -or (@(Get-Process postgres -ErrorAction SilentlyContinue).Count -gt 0)
    if ($needStop) {
      $p = Start-Process -FilePath $pgctl -ArgumentList ('-D "{0}" -m fast -w -t 45 stop' -f $DataDir) -WindowStyle Hidden -RedirectStandardOutput ($DataDir + "\_pgstop.txt") -RedirectStandardError ($DataDir + "\_pgstop_err.txt") -PassThru
      $null = $p.WaitForExit(60000)
      Info ("stop exit=" + $p.ExitCode)
      Start-Sleep -Seconds 2
      if (Test-Path $lock) { Remove-Item $lock -Force -ErrorAction SilentlyContinue }
    }
    # 关键：工程自带启库器 工具\数据库\pg_start.bat（计划任务 XiaobingPG_Boot 以 SYSTEM 跑），
    # 它已经处理好端口 5433、权限降级、端口被占/数据目录不符的保护。优先复用它，
    # 不要自己另造一套启动逻辑——两套管理者抢同一个数据目录才会出现"刚停又起"。
    $projStart = Join-Path (Join-Path (Join-Path $root "工具") "数据库") "pg_start.bat"
    $startLog = Join-Path $DataDir "pg_start.log"
    $launched = $false
    if (Test-Path $projStart) {
      Say ("    use project starter: " + $projStart)
      $outFile = Join-Path $DataDir "pg_start_out.txt"
      $cmd = 'cmd.exe /c ""' + $projStart + '" > "' + $outFile + '" 2>&1"'
      $res = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $cmd }
      if ($res.ReturnValue -eq 0) {
        Info ("pg_start.bat pid=" + $res.ProcessId + "  out: " + $outFile)
        if (Wait-Db 60) { $launched = $true; Say "OK  started by project starter" }
        else {
          Info "project starter did not bring the database up; trying pg_ctl directly"
          $ot = Join-Path $DataDir "pg_start_out.txt"
          if (Test-Path $ot) { Info ("starter output: " + ((Get-Content $ot -Tail 4 -Encoding Default) -join " | ")) }
        }
      } else { Info ("pg_start.bat failed to launch, code=" + $res.ReturnValue + ", fallback to pg_ctl") }
    }
    if (-not $launched) {
      # 关键 1：不能直接起 postgres.exe。
      # 本 bat 自带提权，进程是管理员令牌；postgres.exe 带特权会直接 FATAL 退出
      # （binaries 里就写着 "must be started under an unprivileged user ID"），
      # 而且它死得太早，连 data\log 都不会生成，只能看到空的 last log。
      # pg_ctl 会用受限令牌降低权限来拉起 server，所以必须让 pg_ctl 来起。
      # 关键 2：pg_ctl 不会继承命令行端口，conf 里没显式 port 时会退回 5432，
      # 和网页服务用的 5433 对不上，表现为"库起了但网页说没库"。所以显式 -o "-p 端口"。
      # 关键 3：pg_ctl 会占住控制台，所以交给 WMI 起（不继承句柄、立即返回）。
      $ctlCmd = '"' + $pgctl + '" -D "' + $DataDir + '" -o "-p ' + $Port + '" -l "' + $startLog + '" -w -t 60 start'
      Info ("start cmd: " + $ctlCmd)
      $res = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $ctlCmd }
      if ($res.ReturnValue -ne 0) { Fail ("launch pg_ctl failed, code=" + $res.ReturnValue) }
      Info ("pg_ctl pid=" + $res.ProcessId + "  start log: " + $startLog)
    }
  }
  if (Wait-Db 90) { Say "OK  server is accepting connections" }
  else {
    $tail = ""
    $lgDir = Join-Path $DataDir "log"
    if (Test-Path $lgDir) {
      $lg = Get-ChildItem $lgDir -Filter *.log | Sort-Object LastWriteTime -Descending | Select-Object -First 1
      if ($lg) { $tail = ((Get-Content $lg.FullName -Tail 8) -join " | ") }
    }
    $slog = Join-Path $DataDir "pg_start.log"
    $tail2 = ""
    if (Test-Path $slog) { $tail2 = ((Get-Content $slog -Tail 8) -join " | ") }
    if ($tail2) { $tail = $tail2 }
    if (-not $tail) {
      $tail = "no log at all. If the server was started as an administrator, run it via pg_ctl (this script already does). Check " + $DataDir + "\log and pg_start.log by hand."
    }
    Fail ("server did not come up in 90s. last log: " + $tail)
  }
} else {
  Say "OK  restart skipped by flag"
}

# ---------- 5. role + grant ----------
# 必须先把 password_encryption 强制成 scram-sha-256 再设密码：
# 若服务端默认还是 md5，密码会存成 md5 摘要，而 hba 规则要求 scram，
# 结果就是"密码明明对，却报 password authentication failed"。
$sqlRole = "SET password_encryption='scram-sha-256'; DO `$`$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='" + $Role + "') THEN CREATE ROLE " + $Role + " LOGIN SUPERUSER PASSWORD '" + $Password + "'; ELSE ALTER ROLE " + $Role + " WITH LOGIN SUPERUSER PASSWORD '" + $Password + "'; END IF; END `$`$;"
$r = Invoke-Psql $sqlRole
if ($r.code -ne 0) { Fail ("create role failed: " + $r.out) }
Say ("OK  role " + $Role + " ready")
$r = Invoke-Psql ("select left(rolpassword,13) from pg_authid where rolname='" + $Role + "';")
if ($r.out.Trim()) { Info ("password verifier: " + $r.out.Trim()) }

$r = Invoke-Psql ("select 1 from pg_database where datname='" + $DbName + "';")
if ($r.out.Trim() -ne "1") {
  $r = Invoke-Psql ("CREATE DATABASE " + $DbName + " OWNER " + $Role + ";")
  if ($r.code -eq 0) { Say ("OK  database " + $DbName + " created") } else { Info ("create db note: " + $r.out) }
}
$r = Invoke-Psql ("GRANT ALL PRIVILEGES ON DATABASE " + $DbName + " TO " + $Role + ";")
if ($r.code -ne 0) { Info ("grant note: " + $r.out) }
$r = Invoke-Psql ("GRANT ALL ON SCHEMA public TO " + $Role + ";") $DbName $Role
if ($r.code -ne 0) { Info ("schema grant note: " + $r.out) }

# ---------- 6. firewall ----------
if (-not $SkipFirewall) {
  & netsh advfirewall firewall show rule name="xiaobing-pg-$Port" *> $null
  if ($LASTEXITCODE -ne 0) {
    & netsh advfirewall firewall add rule name="xiaobing-pg-$Port" dir=in action=allow protocol=TCP localport=$Port *> $null
    if ($LASTEXITCODE -eq 0) { Say ("OK  firewall: TCP " + $Port + " allowed") } else { Info "firewall rule failed; add it manually if needed" }
  } else {
    Say ("OK  firewall: rule xiaobing-pg-" + $Port + " already exists")
  }
}

# ---------- 7. verify ----------
# 关键：本机 127.0.0.1 走的是 initdb 默认的 trust 规则，密码对不对都放行，
# 用它自检等于没验。必须用本机真实网卡 IP 走 hba 的密码规则，才能验出真问题。
$lan = ""
try {
  $lan = (Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
    Where-Object { $_.IPAddress -notmatch '^(127\.|169\.254\.)' -and $_.PrefixOrigin -ne 'WellKnown' } |
    Select-Object -First 1).IPAddress
} catch { }
$checkHost = "127.0.0.1"
if ($lan) {
  $r = Invoke-Psql ("select current_user || '@' || current_database();") $DbName $Role $Port $lan $Password
  if ($r.code -eq 0) {
    $checkHost = $lan
    Say ("OK  password login over LAN works (" + $lan + "): " + $r.out.Trim())
  } else {
    Fail ("password login over LAN (" + $lan + ") failed: " + $r.out)
  }
} else {
  Info "no LAN adapter found, skip password login test"
}

$r = Invoke-Psql "select count(*) from pg_stat_activity;" $DbName $Role $Port $checkHost $Password
if ($r.code -eq 0) { Info ("connections now: " + $r.out.Trim()) }

Say "======================================================"
Say ("DONE  connect: host=192.168.60.98 port=" + $Port + " dbname=" + $DbName + " user=" + $Role + " password=" + $Password)
Say ("rollback: restore postgresql.conf.bak_" + $stamp + " and pg_hba.conf.bak_" + $stamp + ", then restart")
exit 0
