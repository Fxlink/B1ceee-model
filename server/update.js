/**
 * 小冰第一步 · 一键更新脚本（GitHub 版）
 * 用法：node server/update.js
 *
 * 从 GitHub 仓库 Fxlink/B1ceee-model 拉取最新版本：
 *   1. 读取 GitHub 上最新 release 的版本号
 *   2. 与本地 VERSION 对比
 *   3. 有新版本则下载 zip → 备份当前 → 解压替换
 *
 * 也可指定其他仓库：
 *   node server/update.js Fxlink/其他仓库
 */

const fs = require('fs');
const path = require('path');
const https = require('https');
const { execSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const VERSION_FILE = path.join(ROOT, 'VERSION');
const BACKUP_DIR = path.join(ROOT, 'backup');
const UPDATE_ZIP = path.join(ROOT, 'update_tmp.zip');

const REPO = (process.argv[2] || 'Fxlink/B1ceee-model').replace(/^https:\/\/github\.com\//, '');
const GITHUB_API = `https://api.github.com/repos/${REPO}/releases/latest`;

function log(...args) { console.log('[更新]', ...args); }
function err(...args) { console.error('[错误]', ...args); }

// 读取本地版本
function getLocalVersion() {
  try { return fs.readFileSync(VERSION_FILE, 'utf8').trim(); }
  catch (e) { return '0.0.0'; }
}

// 版本号比较
function compareVersion(a, b) {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const na = pa[i] || 0, nb = pb[i] || 0;
    if (na > nb) return 1;
    if (na < nb) return -1;
  }
  return 0;
}

// HTTP GET JSON
function fetchJSON(url) {
  return new Promise((resolve, reject) => {
    https.get(url, { headers: { 'User-Agent': 'xiaobing-update/1.0' } }, (res) => {
      if (res.statusCode === 301 || res.statusCode === 302) {
        return fetchJSON(res.headers.location).then(resolve).catch(reject);
      }
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        try { resolve(JSON.parse(data)); }
        catch (e) { reject(new Error('JSON parse error: ' + data.slice(0, 200))); }
      });
    }).on('error', reject);
  });
}

// 下载文件
function download(url, dest) {
  return new Promise((resolve, reject) => {
    const file = fs.createWriteStream(dest);
    https.get(url, { headers: { 'User-Agent': 'xiaobing-update/1.0' } }, (res) => {
      if (res.statusCode === 301 || res.statusCode === 302) {
        return download(res.headers.location, dest).then(resolve).catch(reject);
      }
      if (res.statusCode !== 200) return reject(new Error(`HTTP ${res.statusCode}`));
      res.pipe(file);
      file.on('finish', () => { file.close(); resolve(); });
    }).on('error', reject);
  });
}

// 主流程
async function main() {
  log('========================================');
  log('小冰第一步 · 一键更新（GitHub 版）');
  log('========================================');

  const localVersion = getLocalVersion();
  log(`本地版本：v${localVersion}`);
  log(`仓库：${REPO}`);

  // 获取 GitHub 最新 release
  log(`检查 GitHub 最新 release：${GITHUB_API}`);
  let release;
  try {
    release = await fetchJSON(GITHUB_API);
  } catch (e) {
    err('获取 GitHub release 失败：', e.message);
    err('可能原因：1) 仓库没有 release 2) GitHub API 限流 3) 网络问题');
    err(`请确认 ${REPO} 已发布 release，且包含资产文件"小冰第一步.zip"`);
    process.exit(1);
  }

  if (!release.tag_name) {
    err('GitHub 返回数据异常，没有找到 release');
    process.exit(1);
  }

  const remoteVersion = release.tag_name.replace(/^v/, '');
  log(`远程版本：v${remoteVersion}`);

  if (compareVersion(remoteVersion, localVersion) <= 0) {
    log('✅ 本地版本已是最新，无需更新');
    return;
  }

  log(`发现新版本：v${remoteVersion} > v${localVersion}`);

  // 查找 zip 资产
  const asset = (release.assets || []).find(a =>
    a.name === '小冰第一步.zip' || a.name.endsWith('.zip')
  );
  if (!asset) {
    err('GitHub release 中没有找到 "小冰第一步.zip"');
    err('请在 release 中上传打包文件（dist/小冰第一步.zip）');
    process.exit(1);
  }

  const zipUrl = asset.browser_download_url;
  log(`更新包：${zipUrl}`);

  // 备份当前版本
  if (!fs.existsSync(BACKUP_DIR)) fs.mkdirSync(BACKUP_DIR, { recursive: true });
  const backupName = `backup_v${localVersion}_${new Date().toISOString().slice(0, 10)}`;
  const backupPath = path.join(BACKUP_DIR, backupName);

  log(`备份当前版本到：${backupPath}`);
  try {
    const exclude = ['backup', '.git', 'node_modules', 'update_tmp.zip', '__pycache__'];
    const items = fs.readdirSync(ROOT);
    if (!fs.existsSync(backupPath)) fs.mkdirSync(backupPath, { recursive: true });

    for (const item of items) {
      if (exclude.includes(item)) continue;
      const src = path.join(ROOT, item);
      const dst = path.join(backupPath, item);
      if (!fs.existsSync(src)) continue;
      const stat = fs.statSync(src);
      if (stat.isDirectory()) {
        execSync(`xcopy "${src}" "${dst}" /E /I /Q`, { cwd: ROOT });
      } else {
        fs.copyFileSync(src, dst);
      }
    }
    log('✅ 备份完成');
  } catch (e) {
    err('备份失败：', e.message);
    log('继续更新（风险自负）...');
  }

  // 下载更新包
  log('下载更新包...');
  try {
    await download(zipUrl, UPDATE_ZIP);
    log('✅ 下载完成');
  } catch (e) {
    err('下载失败：', e.message);
    process.exit(1);
  }

  // 解压更新
  log('解压更新包...');
  try {
    const updateDir = path.join(ROOT, 'update_tmp');
    const psCmd = `powershell -Command "Expand-Archive -Path '${UPDATE_ZIP}' -DestinationPath '${updateDir}' -Force"`;
    execSync(psCmd, { cwd: ROOT });

    // 找到解压后的目录
    const subDirs = fs.readdirSync(updateDir).filter(d => {
      const p = path.join(updateDir, d);
      return fs.statSync(p).isDirectory();
    });
    const sourceDir = subDirs.length === 1 ? path.join(updateDir, subDirs[0]) : updateDir;

    // 复制新文件覆盖（保护用户数据）
    const protect = ['data', 'backup', '.workbuddy', '.git', 'node_modules'];
    const newItems = fs.readdirSync(sourceDir);

    for (const item of newItems) {
      if (protect.includes(item)) {
        log(`  跳过保护目录：${item}`);
        continue;
      }
      const src = path.join(sourceDir, item);
      const dst = path.join(ROOT, item);

      if (fs.existsSync(dst)) {
        const stat = fs.statSync(src);
        if (stat.isDirectory()) {
          execSync(`xcopy "${src}" "${dst}" /E /I /Q /Y`, { cwd: ROOT });
        } else {
          fs.copyFileSync(src, dst);
        }
      } else {
        const stat = fs.statSync(src);
        if (stat.isDirectory()) {
          execSync(`xcopy "${src}" "${dst}" /E /I /Q`, { cwd: ROOT });
        } else {
          fs.copyFileSync(src, dst);
        }
      }
    }

    log('✅ 更新完成');

    // 清理临时文件
    fs.unlinkSync(UPDATE_ZIP);
    execSync(`rmdir /s /q "${updateDir}"`, { cwd: ROOT });

    // 显示新版本
    const newVersion = getLocalVersion();
    log(`========================================`);
    log(`✅ 更新成功：v${localVersion} → v${newVersion}`);
    log(`GitHub Release：${release.html_url}`);
    log(`备份位置：${backupPath}`);
    log(`========================================`);
    log('请刷新页面或重启服务以应用更新。');

  } catch (e) {
    err('解压/替换失败：', e.message);
    err('可以从备份恢复：', backupPath);
    process.exit(1);
  }
}

main().catch(e => { err(e); process.exit(1); });
