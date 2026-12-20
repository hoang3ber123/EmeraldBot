import { execFileSync, execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const NODE_DOWNLOAD_VERSION = "v22.14.0";

function parseArgs() {
  let target = `${process.platform}-${process.arch}`;
  let outDir = "release";
  let downloadNode = false;
  let nodeBin = "";

  for (const arg of process.argv.slice(2)) {
    if (arg.startsWith("--target=")) target = arg.slice("--target=".length);
    else if (arg.startsWith("--out=")) outDir = arg.slice("--out=".length);
    else if (arg === "--download-node") downloadNode = true;
    else if (arg.startsWith("--node-bin=")) nodeBin = arg.slice("--node-bin=".length);
  }
  return { target, outDir, downloadNode, nodeBin };
}

function targetLabel(target) {
  if (target === "win32-x64") return "Windows-x64";
  if (target === "darwin-arm64") return "macOS-arm64";
  if (target === "darwin-x64") return "macOS-x64";
  return target;
}

function dirSizeBytes(dirPath) {
  let total = 0;
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name);
    if (entry.isSymbolicLink()) {
      const st = fs.lstatSync(full);
      total += st.size;
    } else if (entry.isDirectory()) {
      total += dirSizeBytes(full);
    } else {
      total += fs.statSync(full).size;
    }
  }
  return total;
}

function formatMB(bytes) {
  return (bytes / (1024 * 1024)).toFixed(2) + " MB";
}

function copyFileSafe(src, dst) {
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);
}

async function downloadFile(url, dest) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Failed to download ${url}: ${res.status} ${res.statusText}`);
  const buf = Buffer.from(await res.arrayBuffer());
  fs.writeFileSync(dest, buf);
}

async function installRuntimeBinary(stageDir, target, downloadNode, customNodeBin) {
  const runtimeDir = path.join(stageDir, "runtime");
  fs.mkdirSync(runtimeDir, { recursive: true });
  const isWin = target.startsWith("win32-");
  const outBin = path.join(runtimeDir, isWin ? "node.exe" : "node");

  if (customNodeBin) {
    fs.copyFileSync(customNodeBin, outBin);
    if (!isWin) fs.chmodSync(outBin, 0o755);
    return;
  }

  const hostTarget = `${process.platform}-${process.arch}`;
  if (!downloadNode && target === hostTarget) {
    fs.copyFileSync(process.execPath, outBin);
    if (!isWin) fs.chmodSync(outBin, 0o755);
    return;
  }

  const tmpDir = path.join(path.dirname(stageDir), `.tmp-node-${target}`);
  fs.rmSync(tmpDir, { recursive: true, force: true });
  fs.mkdirSync(tmpDir, { recursive: true });

  if (target === "win32-x64") {
    const base = `node-${NODE_DOWNLOAD_VERSION}-win-x64`;
    const zipPath = path.join(tmpDir, `${base}.zip`);
    await downloadFile(`https://nodejs.org/dist/${NODE_DOWNLOAD_VERSION}/${base}.zip`, zipPath);
    if (process.platform === "win32") {
      execFileSync("powershell", ["-NoProfile", "-Command", `Expand-Archive -Path '${zipPath}' -DestinationPath '${tmpDir}' -Force`], { stdio: "inherit" });
    } else {
      execFileSync("unzip", ["-q", zipPath, "-d", tmpDir], { stdio: "inherit" });
    }
    fs.copyFileSync(path.join(tmpDir, base, "node.exe"), outBin);
  } else if (target === "darwin-arm64" || target === "darwin-x64") {
    const arch = target === "darwin-arm64" ? "arm64" : "x64";
    const base = `node-${NODE_DOWNLOAD_VERSION}-darwin-${arch}`;
    const tgzPath = path.join(tmpDir, `${base}.tar.gz`);
    await downloadFile(`https://nodejs.org/dist/${NODE_DOWNLOAD_VERSION}/${base}.tar.gz`, tgzPath);
    execFileSync("tar", ["-xzf", tgzPath, "-C", tmpDir], { stdio: "inherit" });
    fs.copyFileSync(path.join(tmpDir, base, "bin", "node"), outBin);
    fs.chmodSync(outBin, 0o755);
  } else {
    throw new Error(`Unsupported target for Node download: ${target}`);
  }

  fs.rmSync(tmpDir, { recursive: true, force: true });
}

async function main() {
  const { target, outDir, downloadNode, nodeBin } = parseArgs();
  const root = process.cwd();
  const label = targetLabel(target);
  const absOut = path.resolve(root, outDir);
  const folderName = `EmeraldBot-${label}`;
  const stageDir = path.join(absOut, folderName);
  const zipPath = path.join(absOut, `${folderName}.zip`);

  console.log(`[Package] Building dist/...`);
  execSync("npm run build:dist", { cwd: root, stdio: "inherit" });

  fs.rmSync(stageDir, { recursive: true, force: true });
  fs.rmSync(zipPath, { force: true });
  fs.mkdirSync(stageDir, { recursive: true });

  // Copy dist/, lua/, README.md, package*.json
  fs.cpSync(path.join(root, "dist"), path.join(stageDir, "dist"), { recursive: true });
  fs.cpSync(path.join(root, "lua"), path.join(stageDir, "lua"), { recursive: true });
  copyFileSafe(path.join(root, "README.md"), path.join(stageDir, "README.md"));
  copyFileSafe(path.join(root, "package.json"), path.join(stageDir, "package.json"));
  copyFileSafe(path.join(root, "package-lock.json"), path.join(stageDir, "package-lock.json"));

  // Copy only required runtime data files (omit huge training/sym files)
  const runtimeDataFiles = [
    "emerald_ram_offsets.json",
    "emerald_ram_offsets.retail.json",
    "emerald_ram_offsets.modern.json",
    "gen3_meta_priors.json",
    "emerald_ids.json",
    "emerald_trainers.json",
    "value_net_weights.json",
  ];
  for (const f of runtimeDataFiles) {
    const src = path.join(root, "data", f);
    if (fs.existsSync(src)) {
      copyFileSafe(src, path.join(stageDir, "data", f));
    }
  }

  // Copy launchers
  if (target.startsWith("win32-")) {
    copyFileSafe(path.join(root, "start_bot_windows.bat"), path.join(stageDir, "start_bot_windows.bat"));
  } else {
    const dstMac = path.join(stageDir, "start_bot_mac.command");
    copyFileSafe(path.join(root, "start_bot_mac.command"), dstMac);
    fs.chmodSync(dstMac, 0o755);
  }

  // Install production-only dependencies into staging dir
  console.log(`[Package] Installing production node_modules into ${folderName}...`);
  execSync("npm ci --omit=dev --ignore-scripts --silent", { cwd: stageDir, stdio: "inherit" });

  // Install portable Node.js binary into runtime/
  console.log(`[Package] Bundling Node.js runtime for ${target}...`);
  await installRuntimeBinary(stageDir, target, downloadNode, nodeBin);

  const rawBytes = dirSizeBytes(stageDir);

  // Create ZIP
  console.log(`[Package] Compressing ${folderName}.zip...`);
  if (process.platform === "win32") {
    execFileSync(
      "powershell",
      ["-NoProfile", "-Command", `Compress-Archive -Path '${stageDir}' -DestinationPath '${zipPath}' -Force`],
      { stdio: "inherit" }
    );
  } else {
    execFileSync("zip", ["-r", "-y", "-q", `${folderName}.zip`, folderName], { cwd: absOut, stdio: "inherit" });
  }

  const zipBytes = fs.statSync(zipPath).size;
  console.log(`[Package] Done!`);
  console.log(`  Folder : ${stageDir} (${formatMB(rawBytes)})`);
  console.log(`  Archive: ${zipPath} (${formatMB(zipBytes)})`);
}

main().catch((err) => {
  console.error("[Package] Failed:", err);
  process.exit(1);
});
