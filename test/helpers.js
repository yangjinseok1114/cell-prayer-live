import fs from "node:fs"; import nc from "node:crypto"; import vm from "node:vm";
import { createApp } from "../src/app.js";
export const O = "https://t.example", KST = s => Date.parse(s + "+09:00");
export const T = { clock: 0, sent: [], app: null, env: null, n: 0 };
const TABLES = ["cells", "settings", "sessions", "posts", "prayers", "saves", "reads", "subs", "fails"];
export async function reset(mf) {
  const DB = await mf.getD1Database("DB"); T.env = { DB };
  for (const x of TABLES) await DB.prepare("DROP TABLE IF EXISTS " + x).run();
  T.clock = KST("2027-01-05T12:00:00"); T.sent = [];
  T.app = createApp({ now: () => T.clock, pushFetch: async (u, o) => { T.sent.push({ u, o }); return new Response("", { status: 201 }); } });
}
export function browser() {
  const jar = {};
  const b = async (action, payload, origin = O) => {
    const w = [];
    const r = await T.app.fetch(new Request(O + "/api", { method: "POST", headers: { Origin: origin, Cookie: Object.entries(jar).map(e => e.join("=")).join("; ") }, body: JSON.stringify({ action, payload }) }), T.env, { waitUntil: x => w.push(x) });
    for (const c of r.headers.getSetCookie()) { const [kv] = c.split(";"), i = kv.indexOf("="); jar[kv.slice(0, i)] = kv.slice(i + 1); }
    await Promise.all(w); T.clock++; const text = await r.text(); return { ...JSON.parse(text), text };
  };
  b.write = async (name, vis = 1, anon = false, x = {}) => { const r = await b("createPost", { name, pin: "482913", vis, anon, text: `본문-${vis}-${anon}`, requestId: "request-id-" + String(++T.n).padStart(8, "0"), ...x }); if (!r.ok) throw Error(r.error); return r.data.id; };
  b.push = (tag, personal = false) => {
    const e = nc.createECDH("prime256v1"); e.generateKeys(); const auth = nc.randomBytes(16); b.keys = { e, auth };
    return b("pushOn", { newPosts: true, personal, subscription: { endpoint: "https://fcm.googleapis.com/fcm/send/" + encodeURIComponent(tag), keys: { p256dh: e.getPublicKey("base64url"), auth: auth.toString("base64url") } } });
  };
  b.verify = (name = "홍길동", pin = "482913") => b("myPosts", { name, pin });
  return b;
}
export async function seed(mf) {
  await reset(mf); const p = browser(); const r = await p("setup", { password: "pastor-pass", leaders: ["가상하나", "가상둘"] }); if (!r.ok) throw Error(r.error);
  for (const [i, n] of [[1, "가상하나"], [2, "가상둘"]]) { const x = await p("saveCell", { id: "c" + i, name: n, memberPw: "member-" + i, leaderPw: "leader-" + i }); if (!x.ok) throw Error(x.error); }
  return p;
}
export async function enter(kind, cell = 1) {
  const b = browser(), r = kind === "pastor" ? await b("loginPastor", { password: "pastor-pass" }) : await b("loginCell", { cellId: "c" + cell, password: kind + "-" + cell });
  if (!r.ok) throw Error(r.error); return b;
}
export const to = () => T.sent.map(x => decodeURIComponent(x.u.split("/").pop())).sort();
// 원본 Code.gs를 가짜 구글 환경에서 실행한다
export function gas(file) {
  const props = new Map(), cache = new Map(); let rows = [];
  const sh = { getLastRow: () => rows.length, appendRow: r => rows.push(r), setFrozenRows() {}, getMaxRows: () => 1000, deleteRow: n => rows.splice(n - 1, 1),
    getRange: (r, c, n = 1, m = 1) => ({ getValues: () => rows.slice(r - 1, r - 1 + n).map(x => x.slice(c - 1, c - 1 + m)), setValues: v => v.forEach((x, i) => { rows[r - 1 + i] ||= []; x.forEach((y, j) => rows[r - 1 + i][c - 1 + j] = y); }), setValue: v => { rows[r - 1][c - 1] = v; } }) };
  let made = false;
  const g = { console, Utilities: { getUuid: () => nc.randomUUID() }, CacheService: { getScriptCache: () => ({ get: k => cache.get(k) ?? null, put: (k, v) => cache.set(k, v), remove: k => cache.delete(k) }) }, LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: k => props.get(k) ?? null, setProperty: (k, v) => props.set(k, v), deleteProperty: k => props.delete(k), getProperties: () => Object.fromEntries(props) }) },
    SpreadsheetApp: { flush() {}, getActiveSpreadsheet: () => ({ getSheetByName: () => made ? sh : null, insertSheet: () => { made = true; return sh; } }) } };
  vm.createContext(g); vm.runInContext(fs.readFileSync(file, "utf8"), g); return g;
}
