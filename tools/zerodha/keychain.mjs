// macOS Keychain storage for the Zerodha API key, API secret and the daily
// session. Values are passed to `security` on standard input or typed into its
// own hidden prompt, never on a command line, and are never printed.
import { execFile, spawn } from "node:child_process";

const ACCOUNT = "moneyspace";
export const ITEMS = { key: "moneyspace.zerodha.api_key", secret: "moneyspace.zerodha.api_secret", session: "moneyspace.zerodha.session" };

export function read(service) {
  return new Promise((resolve) => {
    execFile("/usr/bin/security", ["find-generic-password", "-a", ACCOUNT, "-s", service, "-w"], (error, stdout) => resolve(error ? null : stdout.replace(/\n$/, "")));
  });
}

// Only characters that need no quoting are accepted, so a stored value can
// never change the command it is part of.
const SAFE = /^[A-Za-z0-9+/=_.:,{}"-]+$/;

export function write(service, value) {
  if (!SAFE.test(value)) return Promise.reject(new Error("Value has characters that cannot be stored safely."));
  return new Promise((resolve, reject) => {
    const child = spawn("/usr/bin/security", ["-i"], { stdio: ["pipe", "ignore", "ignore"] });
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve() : reject(new Error("Keychain did not accept the value."))));
    child.stdin.end(`add-generic-password -U -a ${ACCOUNT} -s ${service} -w '${value}'\n`);
  });
}

// Lets Keychain's own tool ask for the value, with hidden input, typed twice.
export function promptAndStore(service) {
  return new Promise((resolve, reject) => {
    const child = spawn("/usr/bin/security", ["add-generic-password", "-U", "-a", ACCOUNT, "-s", service, "-w"], { stdio: "inherit" });
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve() : reject(new Error("Nothing was stored."))));
  });
}

export function remove(service) {
  return new Promise((resolve) => execFile("/usr/bin/security", ["delete-generic-password", "-a", ACCOUNT, "-s", service], () => resolve()));
}
