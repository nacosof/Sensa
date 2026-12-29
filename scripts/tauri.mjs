import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const cargoBins = [
  process.env.CARGO_HOME ? path.join(process.env.CARGO_HOME, "bin") : "",
  path.join(os.homedir(), ".cargo", "bin"),
  "E:\\tools\\rust\\cargo\\bin",
].filter(Boolean);

function hasCargo(dir) {
  return fs.existsSync(path.join(dir, process.platform === "win32" ? "cargo.exe" : "cargo"));
}

const cargoBin = cargoBins.find(hasCargo);
if (cargoBin) {
  const cargoHome = path.dirname(cargoBin);
  process.env.CARGO_HOME = process.env.CARGO_HOME || cargoHome;
  const rustupHome = path.join(path.dirname(cargoHome), "rustup");
  if (!process.env.RUSTUP_HOME && fs.existsSync(rustupHome)) {
    process.env.RUSTUP_HOME = rustupHome;
  }
  const pathKey = process.platform === "win32" ? "Path" : "PATH";
  const current = process.env[pathKey] || process.env.PATH || "";
  if (!current.toLowerCase().split(path.delimiter).includes(cargoBin.toLowerCase())) {
    process.env[pathKey] = `${cargoBin}${path.delimiter}${current}`;
    process.env.PATH = process.env[pathKey];
  }
}

const tauriBin = path.join(
  root,
  "node_modules",
  ".bin",
  process.platform === "win32" ? "tauri.cmd" : "tauri",
);

const child = spawn(tauriBin, process.argv.slice(2), {
  cwd: root,
  stdio: "inherit",
  env: process.env,
  shell: process.platform === "win32",
});

child.on("exit", (code, signal) => {
  if (signal) process.exit(1);
  process.exit(code ?? 1);
});
