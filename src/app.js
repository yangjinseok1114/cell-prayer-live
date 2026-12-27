import { b64u, sendPush, validEndpoint } from "./push.js";
import { SCHEMA } from "./schema.js";
const MIN = 60000, DAY = 86400000;
const SESSION = 6 * 60 * MIN;       // 원본과 같은 6시간
const PUSH_LIFE = 30 * DAY, INBOX = 14 * DAY, LOCK = 10 * MIN;
const LIMIT = { cell: 8, pastor: 5, pinName: 5, pinCell: 30 };
const te = new TextEncoder();
const kst = ms => new Date(ms + 9 * 3600000).toISOString().slice(0, 10);
const rand = n => b64u(crypto.getRandomValues(new Uint8Array(n)));
const uuid = () => crypto.randomUUID();
async function hmac(key, text) {
  const k = await crypto.subtle.importKey("raw", typeof key === "string" ? te.encode(key) : key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, te.encode(text)));
}
const hex = b => [...b].map(x => x.toString(16).padStart(2, "0")).join("");
// 원본 Code.gs hash_()와 같은 결과. 옮겨 온 비밀번호와 PIN을 확인할 때만 쓴다.
export async function legacyHash(secret, salt, pepper) {
  const k = await crypto.subtle.importKey("raw", await hmac(pepper, secret.normalize("NFC")), "PBKDF2", false, ["deriveBits"]);
  return hex(new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: te.encode(salt), iterations: 50000 }, k, 256)));
}
class Err extends Error { constructor(msg, code = "") { super(msg); this.code = code; } }
const fail = (m, c) => { throw new Err(m, c); };
const same = (a, b) => { if (typeof a !== "string" || typeof b !== "string" || !a || a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0; };
const stage = n => n >= 10 ? "bouquet" : n >= 5 ? "bloom" : n >= 3 ? "bud" : n >= 1 ? "leaf" : "seed";

/* 입력값 확인: 문구와 기준은 원본 그대로 */
const str = (v, max) => typeof v === "string" && v.length <= max ? v : fail("입력한 내용을 확인해 주세요.");
const nameOf = v => { const s = str(v, 100).normalize("NFC").replace(/\s+/g, " ").trim(); if (!s) fail("이름을 입력해 주세요."); if (s.length > 20) fail("이름은 20자까지 쓸 수 있어요."); return s; };
const nameKey = n => n.replace(/\s+/g, "");
const textOf = v => { if (typeof v !== "string" || !v.trim()) fail("기도제목을 입력해 주세요."); v = v.trim(); if (v.length > 2000) fail("기도제목은 2000자까지 쓸 수 있어요."); return v; };
const visOf = v => [1, 2, 3].includes(v) ? v : fail("공개 범위를 골라 주세요.");
const easy = s => /^(.)\1*$/.test(s) || "01234567890".includes(s) || "09876543210".includes(s);
const pinOf = v => typeof v === "string" && /^\d{6}$/.test(v) ? v : fail("PIN은 숫자 6자리예요.");
const newPin = v => { if (typeof v !== "string" || !/^\d{6}$/.test(v)) fail("PIN은 숫자 6자리로 정해 주세요."); if (easy(v)) fail("너무 쉬운 PIN이에요. 다른 숫자로 정해 주세요."); return v; };
const newPw = (v, min) => { v = str(v, 100); if (v !== v.trim()) fail("비밀번호 앞뒤에는 빈칸을 넣을 수 없어요."); if (v.length < min) fail(`비밀번호는 ${min}자 이상으로 정해 주세요.`); if (easy(v)) fail("너무 쉬운 비밀번호예요. 다른 비밀번호로 정해 주세요."); return v; };
const randomPw = () => { const abc = "abcdefghjkmnpqrstuvwxyz346789"; let o = ""; while (o.length < 8) for (const b of crypto.getRandomValues(new Uint8Array(16))) if (o.length < 8 && b < 232) o += abc[b % 29]; return o; };
const randomPin = () => { for (;;) { const p = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1000000).padStart(6, "0"); if (!easy(p)) return p; } };

/* 열람 권한은 이 함수 하나로만 판정한다. 목록·검색·집계·저장·알림이 모두 공유한다.
   s = { role, cell:{id,since} }. 셀지기가 바뀌기 전 글은 새 셀지기에게 보이지 않는다(원본 규칙). */
function visible(s) {
  if (s.role === "pastor") return { sql: "1=1", args: [] };
  if (s.role === "leader") return { sql: "p.cell_id=? AND (p.vis=1 OR (p.vis=2 AND p.updated_at>=?))", args: [s.cell.id, s.cell.since] };
  return { sql: "p.cell_id=? AND p.vis=1", args: [s.cell.id] };
}
const NEW_TEXT = p => p.anon ? "익명의 셀원이 함께 기도할 기도제목을 등록했습니다." : `${p.name}님이 함께 기도할 기도제목을 등록했습니다.`;
const PRAY_TEXT = "누군가 당신을 위해 기도하고 있습니다.";
const TITLE = "청년부 셀 기도제목";
const CNT = "(SELECT COUNT(*) FROM prayers x WHERE x.post_id=p.id AND x.active=1)";

export function createApp({ now = () => Date.now(), pushFetch = (...a) => fetch(...a) } = {}) {
  let ready = null; // 이 인스턴스에서 한 번만 준비
  async function prepare(db) {
    await db.batch(SCHEMA.map(x => db.prepare(x)));
    const read = async () => Object.fromEntries((await db.prepare("SELECT key,value FROM settings WHERE key IN('secret','vapid_pub','vapid_priv')").all()).results.map(r => [r.key, r.value]));
    let k = await read();
    if (!k.secret || !k.vapid_pub || !k.vapid_priv) {
      const kp = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
      const pub = b64u(await crypto.subtle.exportKey("raw", kp.publicKey)), priv = (await crypto.subtle.exportKey("jwk", kp.privateKey)).d;
      // 동시에 두 번 만들어져도 한 쌍만 남도록 묶어서 저장
      await db.batch([["secret", rand(32)], ["vapid_pub", pub], ["vapid_priv", priv]].map(([a, b]) => db.prepare("INSERT OR IGNORE INTO settings(key,value) VALUES(?,?)").bind(a, b)));
      k = await read();
    }
    return k;
  }

  async function handle(req, env, ctx, set) {
    const db = env.DB, t = now(), url = new URL(req.url), today = kst(t);
    const q = (sql, ...a) => db.prepare(sql).bind(...a);
    const keys = await (ready ||= prepare(db).catch(e => { ready = null; throw e; }));
    const mac = async (...parts) => b64u(await hmac(keys.secret, JSON.stringify(parts)));
    const fast = async (scope, pw) => "f1:" + await mac("pw", scope, pw.normalize("NFC"));
    const setting = async k => (await q("SELECT value FROM settings WHERE key=?", k).first())?.value;
    const put = (k, v) => q("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", k, v);
    const cookie = (k, v, age) => set.push(`__Host-${k}=${v}; Path=/; Max-Age=${age}; HttpOnly; Secure; SameSite=Lax`);

    const raw = await req.text();
    if (raw.length > 2000000) fail("내용이 너무 길어요.");
    let action, p;
    try { ({ action, payload: p } = JSON.parse(raw)); } catch { fail("잘못된 요청이에요."); }
    p = p && typeof p === "object" ? p : {};
    if (action !== "importAll") {
      if (req.headers.get("Origin") !== url.origin) fail("잘못된 요청이에요.");
      if (raw.length > 20000) fail("내용이 너무 길어요.");
    }
    const jar = Object.fromEntries((req.headers.get("Cookie") || "").split(/;\s*/).filter(Boolean).map(c => [c.slice(0, c.indexOf("=")), c.slice(c.indexOf("=") + 1)]));
    let dev = jar["__Host-d"];
    if (!/^[\w-]{32}$/.test(dev || "")) { dev = rand(24); if (action !== "importAll") cookie("d", dev, 400 * 86400); }
    const device = await mac("device", dev);
    const sid = jar["__Host-s"] ? await mac("session", jar["__Host-s"]) : null;

    /* 여러 번 틀리면 잠시 제한. 먼저 자리를 차지하고 맞으면 돌려주므로 동시에 시도해도 넘길 수 없다. */
    async function attempt(bucket, limits, check, message) {
      const locked = until => fail(`여러 번 틀려서 잠시 막아 두었어요. ${Math.max(1, Math.ceil((until - t) / MIN))}분 뒤에 다시 시도해 주세요.`, "locked");
      const names = Object.keys(limits);
      const rows = await db.batch(names.map(k => q("INSERT INTO fails(bucket,key,n,until) VALUES(?,?,1,?) ON CONFLICT(bucket,key) DO UPDATE SET n=CASE WHEN until<=? THEN 1 ELSE n+1 END, until=CASE WHEN until<=? THEN excluded.until ELSE until END RETURNING n,until", bucket, k, t + LOCK, t, t)));
      const giveBack = () => db.batch(names.map(k => q("UPDATE fails SET n=MAX(0,n-1) WHERE bucket=? AND key=?", bucket, k)));
      const state = rows.map((r, i) => ({ ...r.results[0], max: limits[names[i]] }));
      const over = state.find(s => s.n > s.max);
      if (over) { await giveBack(); locked(over.until); }
      let ok; try { ok = await check(); } catch (e) { await giveBack(); throw e; }
      if (ok) { await giveBack(); return ok; }
      await db.batch(names.map(k => q("UPDATE fails SET until=? WHERE bucket=? AND key=?", t + LOCK, bucket, k)));
      const full = state.find(s => s.n >= s.max); if (full) locked(t + LOCK);
      fail(message);
    }
    // 저장된 잠금값과 비교. 옮겨 온 값이면 맞았을 때 새 방식으로 바꿔 저장한다.
    async function matches(stored, scope, pw, salt, memo) {
      if (!stored) return false;
      if (stored.startsWith("f1:")) return same(stored, await fast(scope, pw));
      memo.h ||= await legacyHash(pw, salt, await setting("legacy_pepper") || "");
      return same(stored, memo.h);
    }

    const listCells = async () => (await q("SELECT * FROM cells ORDER BY sort").all()).results;
    const findCell = async id => (typeof id === "string" && await q("SELECT * FROM cells WHERE id=?", id).first()) || fail("셀을 찾을 수 없어요. 새로고침해 주세요.");
    const adminCells = async () => (await listCells()).map(c => ({ id: c.id, name: c.name, hasMember: !!c.mh, hasLeader: !!c.lh }));
    const pastorRow = async () => { const r = await setting("pastor"); return r ? JSON.parse(r) : fail("아직 준비 중이에요. 처음 설정을 먼저 해 주세요."); };
    const dropSession = id => [q("DELETE FROM saves WHERE owner=?", "s:" + id), q("DELETE FROM reads WHERE owner=?", "s:" + id), q("DELETE FROM sessions WHERE id=?", id)];
    async function enter(role, cell, v) {
      const tok = rand(32), id = await mac("session", tok), cid = cell ? cell.id : null;
      await db.batch([
        ...(sid ? dropSession(sid) : []), q("DELETE FROM sessions WHERE expires_at<=?", t),
        // 같은 기기라도 역할이나 셀이 달라지면 이전 알림을 끊는다. 같으면 새 글 알림만 이어 가고 개인 알림은 본인 확인을 다시 받는다.
        q("DELETE FROM subs WHERE device=? AND NOT(role=? AND COALESCE(cell_id,'')=?)", device, role, cid || ""),
        q("INSERT INTO sessions(id,device,role,cell_id,v,identity,created_at,expires_at) VALUES(?,?,?,?,?,NULL,?,?)", id, device, role, cid, v, t, t + SESSION)]);
      cookie("s", tok, SESSION / 1000);
    }

    async function auth(roles) {
      const s = sid && await q("SELECT * FROM sessions WHERE id=?", sid).first();
      const expired = () => fail("입장 시간이 지났어요. 다시 입장해 주세요.", "auth");
      if (!s) expired();
      if (s.expires_at <= t) { await db.batch(dropSession(s.id)); expired(); }
      if (s.role === "pastor") { if (s.v !== (await pastorRow()).v) expired(); }
      else { s.cell = await q("SELECT * FROM cells WHERE id=?", s.cell_id).first(); if (!s.cell || s.v !== (s.role === "leader" ? s.cell.lv : s.cell.mv)) expired(); }
      if (roles && !roles.includes(s.role)) fail("볼 수 있는 권한이 없어요.", "denied");
      s.owner = s.identity ? "a:" + s.identity : "s:" + s.id;
      s.see = visible(s);
      return s;
    }
    const CELL = ["member", "leader"];
    const SEL = `SELECT p.*, ${CNT} n, EXISTS(SELECT 1 FROM prayers y WHERE y.post_id=p.id AND y.owner=? AND y.day=? AND y.active=1) prayed, EXISTS(SELECT 1 FROM saves z WHERE z.post_id=p.id AND z.owner=?) saved FROM posts p`;
    const selArgs = s => [s.owner, today, s.owner];
    const view = (s, x) => ({ id: x.id, name: x.anon ? "익명" : x.name, vis: x.vis, text: x.body, createdAt: x.created_at, edited: x.updated_at > x.created_at, answered: !!x.answered_at, count: x.n, stage: stage(x.n), prayed: !!x.prayed, saved: !!x.saved, ...(s.role === "pastor" ? { cellId: x.cell_id } : {}) });
    const readable = async (s, id) => (await q(`${SEL} WHERE p.id=? AND ((${s.see.sql}) OR (p.author_key IS NOT NULL AND p.author_key=?))`, ...selArgs(s), str(id, 64), ...s.see.args, s.identity).first()) || fail("글을 찾을 수 없어요.");
    const mine = async s => (await q(`${SEL} WHERE p.author_key=? ORDER BY p.created_at DESC`, ...selArgs(s), s.identity).all()).results.map(x => ({ ...view(s, x), name: x.name, anon: !!x.anon }));
    const own = async (s, id) => { if (!s.identity) fail("이름과 PIN을 먼저 확인해 주세요."); return (await q("SELECT * FROM posts WHERE id=? AND author_key=?", str(id, 64), s.identity).first()) || fail("글을 찾을 수 없어요."); };
    const authorKey = (cell, name, pin) => mac("author", cell, nameKey(name), pin);
    // 이름+PIN이 확인된 순간에만 부른다. 다른 사람으로 바뀌면 개인 알림 동의를 초기화한다.
    async function become(s, key) {
      if (s.identity === key) return;
      const ops = [q("UPDATE sessions SET identity=? WHERE id=?", key, s.id), q("UPDATE subs SET personal=0,identity=NULL WHERE device=? AND COALESCE(identity,'')<>?", device, key)];
      if (!s.identity) {
        const a = "a:" + key, b = "s:" + s.id;
        ops.push(q("UPDATE prayers SET owner=? WHERE owner=?", a, b));
        for (const tb of ["saves", "reads"]) ops.push(q(`UPDATE OR IGNORE ${tb} SET owner=? WHERE owner=?`, a, b), q(`DELETE FROM ${tb} WHERE owner=?`, b));
      }
      await db.batch(ops); s.identity = key; s.owner = "a:" + key;
    }
    // 보내기 직전에 비밀번호 버전과 만료를 다시 확인한다
    const SUBS = "SELECT b.* FROM subs b LEFT JOIN cells c ON c.id=b.cell_id WHERE b.expires_at>? AND b.v=CASE b.role WHEN 'pastor' THEN ? WHEN 'leader' THEN c.lv ELSE c.mv END";
    const deliver = (rows, m) => ctx.waitUntil(Promise.all(rows.map(async r => {
      try { const st = await sendPush(r, m, { VAPID_PUBLIC_KEY: keys.vapid_pub, VAPID_PRIVATE_KEY: keys.vapid_priv, VAPID_SUBJECT: url.origin }, t, pushFetch); if (st === 404 || st === 410) await q("DELETE FROM subs WHERE id=?", r.id).run(); else if (st >= 400) console.log("push status", st); } catch { console.log("push failed"); }
    })));
    async function inboxOf(s) {
      const a = await q(`SELECT p.id,p.name,p.anon,p.created_at at,COALESCE(r.at,0) seen FROM posts p LEFT JOIN reads r ON r.owner=? AND r.key='new:'||p.id WHERE (${s.see.sql}) AND p.imported=0 AND p.created_at>? AND COALESCE(p.creator_session,'')<>? AND (p.author_key IS NULL OR p.author_key<>?) ORDER BY p.created_at DESC LIMIT 50`, "d:" + device, ...s.see.args, t - INBOX, s.id, s.identity || "").all();
      const items = a.results.map(x => ({ key: "new:" + x.id, post: x.id, kind: "new", text: NEW_TEXT(x), at: x.at, unread: !x.seen && x.at > t - 7 * DAY }));
      if (s.identity) {
        const b = await q("SELECT p.id,COUNT(*) n,MAX(x.created_at) at,COALESCE((SELECT r.at FROM reads r WHERE r.owner=? AND r.key='pray:'||p.id),0) seen FROM posts p JOIN prayers x ON x.post_id=p.id AND x.active=1 AND x.owner<>? WHERE p.author_key=? GROUP BY p.id", s.owner, s.owner, s.identity).all();
        items.push(...b.results.map(x => ({ key: "pray:" + x.id, post: x.id, kind: "pray", text: PRAY_TEXT, count: x.n, at: x.at, unread: x.at > x.seen })));
      }
      return items.sort((x, y) => y.at - x.at);
    }

    const A = {
      init: async () => {
        const pastor = !!await setting("pastor");
        let session = null; try { const s = await auth(); session = { role: s.role, verified: !!s.identity, cell: s.cell ? { id: s.cell.id, name: s.cell.name } : null }; } catch (e) { if (!(e instanceof Err)) throw e; }
        return { ready: pastor, cells: (await listCells()).map(c => ({ id: c.id, name: c.name })), features: true, pushKey: keys.vapid_pub, session };
      },
      loginCell: async () => {
        const c = await findCell(p.cellId), pw = str(p.password, 100), memo = {};
        if (!c.mh && !c.lh) fail("아직 비밀번호가 정해지지 않은 셀이에요. 목사님께 문의해 주세요.");
        const role = await attempt(c.id, { pw: LIMIT.cell }, async () => await matches(c.lh, c.id, pw, c.salt, memo) ? "leader" : await matches(c.mh, c.id, pw, c.salt, memo) ? "member" : "", "비밀번호가 맞지 않아요.");
        const col = role === "leader" ? "lh" : "mh";
        if (!c[col].startsWith("f1:")) await q(`UPDATE cells SET ${col}=? WHERE id=? AND ${col}=?`, await fast(c.id, pw), c.id, c[col]).run();
        await enter(role, c, role === "leader" ? c.lv : c.mv);
        return { token: "", role, cell: { id: c.id, name: c.name } };
      },
      loginPastor: async () => {
        const w = await pastorRow(), pw = str(p.password, 100);
        await attempt("pastor", { pw: LIMIT.pastor }, () => matches(w.h, "pastor", pw, w.salt, {}), "비밀번호가 맞지 않아요.");
        if (!w.h.startsWith("f1:")) await put("pastor", JSON.stringify({ ...w, h: await fast("pastor", pw) })).run();
        await enter("pastor", null, w.v);
        return { token: "", role: "pastor" };
      },
      logout: async () => { await db.batch([...(sid ? dropSession(sid) : []), q("DELETE FROM subs WHERE device=?", device)]); cookie("s", "", 0); return true; },

      /* 셀원, 셀지기 (목록은 목사님도 같은 규칙으로) */
      posts: async () => {
        const s = await auth(), w = [`(${s.see.sql})`], a = [...s.see.args];
        if (s.role === "pastor" && p.cellId) { w.push("p.cell_id=?"); a.push(str(p.cellId, 64)); }
        if (p.status === "praying") w.push("p.answered_at IS NULL"); else if (p.status === "answered") w.push("p.answered_at IS NOT NULL");
        const term = str(p.q || "", 40).normalize("NFC").trim();
        if (term) { const l = "%" + term.replace(/[\\%_]/g, "\\$&") + "%"; w.push("(p.body LIKE ? ESCAPE '\\' OR (CASE WHEN p.anon=1 THEN '익명' ELSE p.name END) LIKE ? ESCAPE '\\')"); a.push(l, l); }
        const sort = { oldest: "p.created_at ASC", least: "n ASC, p.created_at DESC", most: "n DESC, p.created_at DESC" }[p.sort] || "p.created_at DESC";
        const r = await q(`${SEL} WHERE ${w.join(" AND ")} ORDER BY ${sort}, p.id LIMIT 51 OFFSET ?`, ...selArgs(s), ...a, Math.max(0, p.offset | 0)).all();
        return { posts: r.results.slice(0, 50).map(x => view(s, x)), more: r.results.length > 50 };
      },
      post: async () => { const s = await auth(); return view(s, await readable(s, p.id)); },
      createPost: async () => {
        const s = await auth(CELL), name = nameOf(p.name), pin = newPin(p.pin), vis = visOf(p.vis), text = textOf(p.text), anon = p.anon === true ? 1 : 0;
        if (!/^[\w-]{16,64}$/.test(p.requestId || "")) fail("잘못된 요청이에요.");
        const key = await authorKey(s.cell.id, name, pin), id = uuid(), rid = await mac("req", s.id, p.requestId);
        if ((await q("SELECT COUNT(*) n FROM posts WHERE creator_session=? AND created_at>?", s.id, t - LOCK).first()).n >= 10) fail("잠시 뒤에 다시 써 주세요.");
        const r = await q("INSERT INTO posts(id,cell_id,name,name_key,author_key,anon,vis,body,created_at,updated_at,creator_session,request_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(request_id) DO NOTHING", id, s.cell.id, name, nameKey(name), key, anon, vis, text, t, t, s.id, rid).run();
        await become(s, key);
        if (!r.meta.changes) return { id: (await q("SELECT id FROM posts WHERE request_id=?", rid).first())?.id };
        const roles = { 1: "'member','leader','pastor'", 2: "'leader','pastor'", 3: "'pastor'" }[vis];
        const subs = await q(`${SUBS} AND b.new_posts=1 AND b.device<>? AND COALESCE(b.identity,'')<>? AND b.role IN(${roles}) AND (b.role='pastor' OR b.cell_id=?)`, t, (await pastorRow()).v, device, key, s.cell.id).all();
        deliver(subs.results, { title: TITLE, text: NEW_TEXT({ name, anon }), post: id, kind: "new", tag: "new-" + id });
        return { id };
      },
      myPosts: async () => {
        const s = await auth(CELL);
        if (p.name === undefined && s.identity) return mine(s);
        const name = nameOf(p.name), pin = pinOf(p.pin), nk = nameKey(name), key = await authorKey(s.cell.id, name, pin);
        await attempt("pin_" + s.cell.id, { all: LIMIT.pinCell, ["n_" + await mac("n", nk)]: LIMIT.pinName }, async () => {
          const old = await q("SELECT DISTINCT legacy_pin h FROM posts WHERE cell_id=? AND name_key=? AND author_key IS NULL AND legacy_pin IS NOT NULL", s.cell.id, nk).all();
          if (old.results.length) {
            const h = await legacyHash(pin, `pin|${s.cell.id}|${nk}`, await setting("legacy_pepper") || "");
            if (old.results.some(o => same(o.h, h))) await q("UPDATE posts SET author_key=? WHERE cell_id=? AND name_key=? AND author_key IS NULL AND legacy_pin=?", key, s.cell.id, nk, h).run();
          }
          return !!await q("SELECT 1 x FROM posts WHERE author_key=?", key).first();
        }, "이름과 PIN에 맞는 글이 없어요.");
        await become(s, key);
        return mine(s);
      },
      updatePost: async () => {
        const s = await auth(CELL), vis = visOf(p.vis), text = textOf(p.text), x = await own(s, p.id);
        await q("UPDATE posts SET body=?,vis=?,anon=?,updated_at=? WHERE id=?", text, vis, typeof p.anon === "boolean" ? +p.anon : x.anon, t, x.id).run();
        return mine(s);
      },
      deletePost: async () => {
        const s = await auth(CELL), x = await own(s, p.id);
        await db.batch([q("DELETE FROM posts WHERE id=?", x.id), q("DELETE FROM prayers WHERE post_id=?", x.id), q("DELETE FROM saves WHERE post_id=?", x.id), q("DELETE FROM reads WHERE key IN(?,?)", "new:" + x.id, "pray:" + x.id)]);
        return mine(s);
      },
      setAnswered: async () => { const s = await auth(CELL), x = await own(s, p.id); await q("UPDATE posts SET answered_at=? WHERE id=?", p.on === true ? t : null, x.id).run(); return mine(s); },
      collection: async () => {
        const s = await auth(), from = p.type === "saved" ? "EXISTS(SELECT 1 FROM saves k WHERE k.post_id=p.id AND k.owner=?)" : "EXISTS(SELECT 1 FROM prayers k WHERE k.post_id=p.id AND k.owner=? AND k.active=1)";
        return (await q(`${SEL} WHERE ${from} AND ((${s.see.sql}) OR p.author_key=?) ORDER BY p.created_at DESC LIMIT 200`, ...selArgs(s), s.owner, ...s.see.args, s.identity).all()).results.map(x => view(s, x));
      },
      pray: async () => {
        const s = await auth(), x = await readable(s, p.id);
        if (p.on === false) await q("UPDATE prayers SET active=0 WHERE post_id=? AND device=? AND day=? AND owner=?", x.id, device, today, s.owner).run();
        else {
          const r = await q("INSERT INTO prayers(post_id,device,day,owner,active,created_at) VALUES(?,?,?,?,1,?) ON CONFLICT DO NOTHING", x.id, device, today, s.owner, t).run();
          if (!r.meta.changes) await q("UPDATE prayers SET active=1 WHERE post_id=? AND device=? AND day=? AND owner=?", x.id, device, today, s.owner).run();
          else if (x.author_key && x.author_key !== s.identity) {
            const subs = await q(`${SUBS} AND b.personal=1 AND b.identity=? AND b.device<>?`, t, (await pastorRow()).v, x.author_key, device).all();
            deliver(subs.results, { title: TITLE, text: PRAY_TEXT, post: x.id, kind: "pray", tag: "pray-" + x.id });
          }
        }
        const o = view(s, await readable(s, x.id));
        const counted = await q("SELECT 1 x FROM prayers WHERE post_id=? AND device=? AND day=? AND active=1", x.id, device, today).first();
        return { count: o.count, stage: o.stage, prayed: o.prayed, already: !!counted && !o.prayed };
      },
      save: async () => { const s = await auth(), x = await readable(s, p.id); await (p.on === false ? q("DELETE FROM saves WHERE owner=? AND post_id=?", s.owner, x.id) : q("INSERT OR IGNORE INTO saves(owner,post_id,created_at) VALUES(?,?,?)", s.owner, x.id, t)).run(); return true; },

      /* 알림 */
      inbox: async () => { const s = await auth(), items = await inboxOf(s), b = await q("SELECT new_posts,personal FROM subs WHERE device=? AND expires_at>?", device, t).first(); return { items, unread: items.filter(i => i.unread).length, verified: !!s.identity, push: b ? { newPosts: !!b.new_posts, personal: !!b.personal } : null }; },
      readInbox: async () => { const s = await auth(), ok = (await inboxOf(s)).filter(i => i.unread && (p.all === true || i.key === p.key)); if (ok.length) await db.batch(ok.map(i => q("INSERT INTO reads(owner,key,at) VALUES(?,?,?) ON CONFLICT(owner,key) DO UPDATE SET at=excluded.at", i.kind === "new" ? "d:" + device : s.owner, i.key, t))); return true; },
      pushOn: async () => {
        const s = await auth(), x = p.subscription, k = x?.keys;
        if (!x || !validEndpoint(x.endpoint) || !/^[\w-]{87}$/.test(k?.p256dh || "") || !/^[\w-]{22}$/.test(k?.auth || "")) fail("이 기기에서는 알림을 켤 수 없어요.");
        if (p.personal === true && !s.identity) fail("‘내 글’에서 이름과 PIN을 먼저 확인해 주세요.");
        await db.batch([q("DELETE FROM subs WHERE device=? OR expires_at<=?", device, t), q("INSERT OR REPLACE INTO subs(id,device,role,cell_id,v,identity,endpoint,p256dh,auth,new_posts,personal,expires_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)", await mac("sub", x.endpoint), device, s.role, s.cell_id, s.v, s.identity, x.endpoint, k.p256dh, k.auth, p.newPosts === false ? 0 : 1, p.personal === true ? 1 : 0, t + PUSH_LIFE)]);
        return true;
      },
      pushOff: async () => { await auth(); await q("DELETE FROM subs WHERE device=?", device).run(); return true; },

      /* 목사님: 원본과 같은 규칙 */
      adminCells: async () => { await auth(["pastor"]); return adminCells(); },
      saveCell: async () => {
        await auth(["pastor"]);
        const name = nameOf(p.name), m = p.memberPw ? newPw(p.memberPw, 6) : "", l = p.leaderPw ? newPw(p.leaderPw, 6) : "", isNew = !p.id;
        const all = await listCells(), c = isNew ? { id: "c" + uuid().slice(0, 8), salt: uuid(), since: 0, mh: "", lh: "", mv: "", lv: "", sort: Math.max(0, ...all.map(x => x.sort)) + 1 } : await findCell(p.id);
        if (all.some(x => x.id !== c.id && x.name === name)) fail("같은 이름의 셀이 이미 있어요. 구분되게 적어 주세요.");
        if (!isNew && c.name !== name && p.typoOnly !== true) {
          if (!l) fail("셀지기가 바뀌면 새 셀지기 비밀번호도 함께 정해 주세요.");
          if (await matches(c.lh, c.id, l, c.salt, {})) fail("이전 셀지기가 쓰던 비밀번호예요. 다른 비밀번호로 정해 주세요.");
          c.since = t;
        }
        if (m && l ? m.normalize("NFC") === l.normalize("NFC") : (m && await matches(c.lh, c.id, m, c.salt, {})) || (l && await matches(c.mh, c.id, l, c.salt, {}))) fail("셀원용과 셀지기용 비밀번호는 서로 달라야 해요.");
        if (m) { c.mh = await fast(c.id, m); c.mv = uuid(); }
        if (l) { c.lh = await fast(c.id, l); c.lv = uuid(); }
        await q("INSERT INTO cells(id,name,sort,salt,since,mh,lh,mv,lv) VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,since=excluded.since,mh=excluded.mh,lh=excluded.lh,mv=excluded.mv,lv=excluded.lv", c.id, name, c.sort, c.salt, c.since, c.mh, c.lh, c.mv, c.lv).run();
        return adminCells();
      },
      deleteCell: async () => {
        await auth(["pastor"]); const c = await findCell(p.id);
        const r = await q("DELETE FROM cells WHERE id=? AND NOT EXISTS(SELECT 1 FROM posts WHERE cell_id=?)", c.id, c.id).run();
        if (!r.meta.changes) fail("기도제목이 남아 있는 셀은 지울 수 없어요.");
        await q("DELETE FROM subs WHERE cell_id=?", c.id).run(); return adminCells();
      },
      fillPasswords: async () => {
        await auth(["pastor"]); const made = [];
        for (const c of (await listCells()).filter(c => !c.mh || !c.lh)) {
          const m = c.mh ? "" : randomPw(), l = c.lh ? "" : randomPw();
          if (m) await q("UPDATE cells SET mh=?,mv=? WHERE id=? AND mh=''", await fast(c.id, m), uuid(), c.id).run();
          if (l) await q("UPDATE cells SET lh=?,lv=? WHERE id=? AND lh=''", await fast(c.id, l), uuid(), c.id).run();
          made.push({ name: c.name, member: m, leader: l });
        }
        return { cells: await adminCells(), made };
      },
      resetPin: async () => {
        await auth(["pastor"]);
        const x = await q("SELECT * FROM posts WHERE id=?", str(p.id, 64)).first() || fail("글을 찾을 수 없어요. 새로고침해 주세요.");
        const pin = randomPin(), key = await authorKey(x.cell_id, x.name, pin), old = x.author_key;
        await db.batch([
          old ? q("UPDATE posts SET author_key=? WHERE author_key=?", key, old) : q("UPDATE posts SET author_key=? WHERE cell_id=? AND name_key=? AND author_key IS NULL AND legacy_pin=?", key, x.cell_id, x.name_key, x.legacy_pin),
          ...(old ? [...["prayers", "saves", "reads"].map(tb => q(`UPDATE ${tb} SET owner=? WHERE owner=?`, "a:" + key, "a:" + old)), q("UPDATE sessions SET identity=NULL WHERE identity=?", old), q("UPDATE subs SET personal=0,identity=NULL WHERE identity=?", old)] : [])]);
        return { name: x.anon ? "익명" : x.name, pin };
      },
      changePastorPassword: async () => {
        await auth(["pastor"]); const pw = newPw(p.next, 8), w = await pastorRow();
        await attempt("pastor", { pw: LIMIT.pastor }, () => matches(w.h, "pastor", str(p.current, 100), w.salt, {}), "지금 비밀번호가 맞지 않아요.");
        const v = uuid(); await put("pastor", JSON.stringify({ salt: uuid(), h: await fast("pastor", pw), v })).run();
        await db.batch([q("DELETE FROM subs WHERE role='pastor' AND device<>?", device), q("UPDATE subs SET v=? WHERE role='pastor' AND device=?", v, device)]);
        await enter("pastor", null, v); return { token: "" };
      },
      clearLocks: async () => { await auth(["pastor"]); await q("DELETE FROM fails WHERE bucket<>'pastor'").run(); return true; },

      /* 처음 설정: 아직 목사님 비밀번호가 없을 때 한 번만 */
      setup: async () => {
        const pw = newPw(p.password, 8), names = [...new Set((Array.isArray(p.leaders) ? p.leaders : []).slice(0, 40).map(nameOf))];
        const h = await fast("pastor", pw), v = uuid();
        const r = await q("INSERT OR IGNORE INTO settings(key,value) VALUES('pastor',?)", JSON.stringify({ salt: uuid(), h, v })).run();
        if (!r.meta.changes) fail("이미 처음 설정을 마쳤어요.");
        if (names.length && !(await listCells()).length) await db.batch(names.map((n, i) => q("INSERT INTO cells(id,name,sort,salt) VALUES(?,?,?,?)", "c" + (i + 1), n, i + 1, uuid())));
        await enter("pastor", null, v); return true;
      },
      importCode: async () => {
        if (await setting("pastor")) fail("이미 처음 설정을 마쳤어요.");
        const code = randomPw() + randomPw(); await put("import", JSON.stringify({ h: await mac("import", code), until: t + 30 * MIN })).run(); return { code };
      },
      importAll: async () => { // 앱스 스크립트가 직접 보낸다. 알림은 보내지 않고, 원래 시트는 그대로 둔다.
        const w = JSON.parse(await setting("import") || "null");
        if (!w || w.until < t || !same(w.h, await mac("import", str(p.code, 64)))) fail("옮기기 코드가 맞지 않거나 시간이 지났어요.");
        if (await setting("pastor")) fail("이미 처음 설정을 마쳤어요.");
        const okHash = h => h === "" || /^[0-9a-f]{64}$/.test(h);
        if (!Array.isArray(p.cells) || !Array.isArray(p.posts) || !p.pastor || !/^[0-9a-f]{64}$/.test(p.pastor.h) || !p.pastor.v) fail("옮길 자료가 올바르지 않아요.");
        const ops = p.cells.map((c, i) => { if (!okHash(c.mh || "") || !okHash(c.lh || "")) fail("옮길 자료가 올바르지 않아요."); return q("INSERT OR IGNORE INTO cells(id,name,sort,salt,since,mh,lh,mv,lv) VALUES(?,?,?,?,?,?,?,?,?)", c.id, c.name, i + 1, c.salt, c.since || 0, c.mh || "", c.lh || "", c.mv || "", c.lv || ""); });
        for (const x of p.posts) ops.push(q("INSERT OR IGNORE INTO posts(id,cell_id,name,name_key,legacy_pin,vis,body,created_at,updated_at,imported) VALUES(?,?,?,?,?,?,?,?,?,1)", x.id, x.cellId, x.name, nameKey(x.name), x.pinHash, x.vis, x.text, x.createdAt, x.updatedAt));
        ops.push(put("legacy_pepper", str(p.pepper, 200)), put("pastor", JSON.stringify(p.pastor)), q("DELETE FROM settings WHERE key='import'"));
        await db.batch(ops); // 하나라도 실패하면 전부 취소된다
        return { cells: p.cells.length, posts: (await q("SELECT COUNT(*) n FROM posts").first()).n };
      }
    };
    if (typeof action !== "string" || !Object.hasOwn(A, action)) fail("잘못된 요청이에요.");
    return { ok: true, data: await A[action]() };
  }

  return { async fetch(req, env, ctx) {
    const url = new URL(req.url), set = []; let out;
    if (url.pathname !== "/api" || req.method !== "POST") return new Response("Not found", { status: 404 });
    try { out = await handle(req, env, ctx, set); }
    catch (e) { if (!(e instanceof Err)) console.error("server error", e?.message); out = e instanceof Err ? { ok: false, error: e.message, code: e.code } : { ok: false, error: "잠시 문제가 생겼어요. 조금 뒤 다시 시도해 주세요.", code: "" }; }
    const h = new Headers({ "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
    set.forEach(c => h.append("Set-Cookie", c));
    return new Response(JSON.stringify(out), { headers: h });
  } };
}
