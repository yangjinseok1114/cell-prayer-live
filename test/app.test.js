import test from "node:test"; import assert from "node:assert/strict"; import fs from "node:fs"; import nc from "node:crypto";
import { Miniflare } from "miniflare"; import * as ece from "http_ece";
import { T, KST, reset, browser, seed, enter, to, gas } from "./helpers.js";
const mf = new Miniflare({ modules: true, script: "export default{fetch(){return new Response('x')}}", d1Databases: ["DB"] });
test.after(() => mf.dispose());
const good = async p => { const r = await p; assert.equal(r.ok, true, r.error); return r.data; };
const bad = async (p, code) => { const r = await p; assert.equal(r.ok, false); if (code) assert.equal(r.code, code); return r; };

test("입장·역할·나가기·6시간 만료·처음 설정은 한 번만", async () => {
  await seed(mf); const b = browser();
  await bad(b("setup", { password: "another-pass", leaders: [] })); await bad(b("importCode"));
  await bad(b("posts"), "auth"); await bad(b("loginCell", { cellId: "c1", password: "member-2" }));
  assert.equal((await good(b("loginCell", { cellId: "c1", password: "member-1" }))).role, "member");
  assert.equal((await good(b("loginCell", { cellId: "c1", password: "leader-1" }))).role, "leader");
  await bad(b("saveCell", { name: "침입" }), "denied"); await bad(b("resetPin", { id: "x" }), "denied");
  await good(b("logout")); await bad(b("posts"), "auth");
  await bad(b("loginPastor", { password: "pastor-pass" }, "https://evil.example"));
  await good(b("loginPastor", { password: "pastor-pass" })); T.clock += 6 * 3600000 + 1; await bad(b("posts"), "auth");
});
test("실명·익명 × 공개 범위 6조합: 이름·글·검색·알림함·푸시", async () => {
  await seed(mf); const table = [], w = await enter("member"), R = { 셀원: await enter("member"), 셀지기: await enter("leader"), 목사님: await enter("pastor"), 다른셀원: await enter("member", 2), 다른셀지기: await enter("leader", 2) };
  for (const k in R) await good(R[k].push(k)); await good(w.push("작성자"));
  const pub = (await good(w("init"))).pushKey, raw = Buffer.from(pub, "base64url"), key = nc.createPublicKey({ format: "jwk", key: { kty: "EC", crv: "P-256", x: raw.subarray(1, 33).toString("base64url"), y: raw.subarray(33).toString("base64url") } });
  const allow = { 1: ["셀원", "셀지기", "목사님"], 2: ["셀지기", "목사님"], 3: ["목사님"] };
  for (const vis of [1, 2, 3]) for (const anon of [false, true]) {
    T.sent = []; const id = await w.write("홍길동", vis, anon); assert.deepEqual(to(), [...allow[vis]].sort());
    for (const x of T.sent) { const { e, auth } = R[decodeURIComponent(x.u.split("/").pop())].keys, m = ece.decrypt(Buffer.from(x.o.body), { version: "aes128gcm", privateKey: e, authSecret: auth }).toString();
      assert.equal(JSON.parse(m).text, (anon ? "익명의 셀원이" : "홍길동님이") + " 함께 기도할 기도제목을 등록했습니다."); assert(!m.includes("본문")); if (anon) assert(!m.includes("홍길동"));
      const [a, b, c] = x.o.headers.Authorization.match(/t=([^,]+)/)[1].split("."); assert(nc.verify("sha256", Buffer.from(a + "." + b), { key, dsaEncoding: "ieee-p1363" }, Buffer.from(c, "base64url"))); }
    for (const k in R) {
      const ok = allow[vis].includes(k), list = (await good(R[k]("posts"))).posts, inbox = await good(R[k]("inbox")), found = (await good(R[k]("posts", { q: `본문-${vis}-${anon}` }))).posts;
      assert.equal(list.some(p => p.id === id), ok); assert.equal(inbox.items.some(i => i.post === id), ok); assert.equal(found.length, +ok);
      for (const a of ["post", "pray", "save"]) assert.equal((await R[k](a, { id })).ok, ok, k + a);
      if (ok) assert.equal(list.find(p => p.id === id).name, anon ? "익명" : "홍길동");
    }
    assert((await good(w("myPosts"))).some(p => p.id === id && p.name === "홍길동"));
    table.push({ 이름: anon ? "익명" : "실명", 범위: vis, 표시: anon ? "익명" : "홍길동", "글·검색·알림": allow[vis].join("·") });
  }
  assert.equal((await good(R.목사님("posts", { q: "홍길동" }))).posts.length, 3, "이름 검색으로 익명 글을 찾을 수 없음");
  console.table(table);
  await seed(mf); const a = await enter("member"), p = await enter("pastor"), id = await a.write("김비밀", 1, true);
  for (const r of [await p("posts"), await p("inbox"), await p("resetPin", { id })]) { assert(r.ok); assert(!r.text.includes("김비밀")); assert(!/author|session|device|identity|name_key/i.test(r.text)); }
});
test("같은 비밀번호의 두 기기: 기도 알림은 글쓴이에게만, 중복·취소·재등록", async () => {
  await seed(mf); const [a, b, c] = [await enter("member"), await enter("member"), await enter("member")]; await b.push("b"); await c.push("c"); await bad(a.push("a", true));
  const id = await a.write("홍길동"); await good(a.push("a", true)); T.sent = [];
  await Promise.all(Array.from({ length: 8 }, () => b("pray", { id }))); assert.deepEqual(to(), ["a"]); assert.equal((await good(b("post", { id }))).count, 1);
  let i = await good(a("inbox")); assert.equal(i.items[0].kind, "pray"); assert.equal(i.items[0].count, 1); assert.equal(i.unread, 1); assert(!(await good(c("inbox"))).items.some(x => x.kind === "pray"));
  assert.equal((await good(b("pray", { id, on: false }))).count, 0); assert.equal((await good(a("inbox"))).items.length, 0);
  assert.equal((await good(b("pray", { id }))).count, 1); assert.equal(T.sent.length, 1); await good(c("pray", { id }));
  i = await good(a("inbox")); assert.equal(i.items.length, 1); assert.equal(i.items[0].count, 2); await good(a("readInbox", { key: i.items[0].key })); assert.equal((await good(a("inbox"))).unread, 0);
  await a("logout"); T.sent = []; await good((await enter("member"))("pray", { id })); assert.equal(T.sent.length, 0);
  await a("loginCell", { cellId: "c1", password: "member-1" }); assert(!(await good(a("inbox"))).items.some(x => x.kind === "pray")); await good(a.verify()); assert.equal((await good(a("inbox"))).items.find(x => x.kind === "pray").count, 3);
});
test("한국 시간 자정, 식물 단계", async () => {
  await seed(mf); const a = await enter("member"), id = await a.write("홍길동"); T.clock = KST("2027-01-05T23:59:55"); const b = await enter("member");
  await b("pray", { id }); assert.equal((await good(b("pray", { id }))).count, 1); T.clock = KST("2027-01-06T00:00:01"); assert.equal((await good(b("post", { id }))).prayed, false);
  await b("pray", { id, on: false }); let r = await good(b("pray", { id })); assert.equal(r.count, 2); const want = { 3: "bud", 5: "bloom", 9: "bloom", 10: "bouquet" };
  for (let k = 3; k <= 10; k++) { r = await good((await enter("member"))("pray", { id })); if (want[k]) assert.equal(r.stage, want[k]); }
});
test("공용 기기: 다음 사람에게 저장·기도 기록과 개인 알림이 넘어가지 않음", async () => {
  await seed(mf); const w = await enter("member"), id = await w.write("홍길동"), b = await enter("member"); await b("save", { id }); await b("pray", { id }); assert.equal((await good(b("collection", { type: "saved" }))).length, 1);
  await b("logout"); await b("loginCell", { cellId: "c1", password: "member-1" }); for (const type of ["saved", "prayed"]) assert.equal((await good(b("collection", { type }))).length, 0);
  const r = await good(b("pray", { id })); assert.equal(r.count, 1); assert.equal(r.prayed, false); assert.equal(r.already, true);
  await w.push("w", true); T.clock += 6 * 3600000 + 1; const o = await enter("member"); T.sent = []; await o("pray", { id }); assert.deepEqual(to(), ["w"], "6시간 뒤에도 알림 유지");
  await w("loginCell", { cellId: "c1", password: "member-1" }); await w.write("다른사람", 1, false, { pin: "731904" }); T.sent = []; await (await enter("member"))("pray", { id }); assert.equal(T.sent.length, 0, "다른 사람 확인 후 이전 글쓴이 알림 중단");
});
test("범위 변경·삭제·재시도·셀 전환·비밀번호 변경·30일 만료", async () => {
  await seed(mf); const pas = await enter("pastor"), a = await enter("member"), b = await enter("member"); await b.push("b"); const id = await a.write("홍길동"); await b("save", { id });
  for (const x of ["updatePost", "deletePost", "setAnswered"]) await bad(b(x, { id, text: "x", vis: 1 }));
  await good(a("updatePost", { id, text: "수정", vis: 2 })); assert.equal((await good(b("collection", { type: "saved" }))).length, 0); assert.equal((await good(b("inbox"))).items.length, 0);
  const x = { requestId: "same-request-id-0001" }, p1 = await a.write("홍길동", 1, false, x); T.sent = []; assert.equal(await a.write("홍길동", 1, false, x), p1); assert.equal(T.sent.length, 0);
  await good(a("setAnswered", { id: p1, on: true })); assert.equal((await good(b("posts", { status: "answered" }))).posts.length, 1); assert.equal((await good(b("posts", { status: "praying" }))).posts.length, 0);
  await good(a("deletePost", { id: p1 })); await bad(b("post", { id: p1 })); assert.equal((await good(b("inbox"))).items.length, 0);
  await b("loginCell", { cellId: "c2", password: "member-2" }); T.sent = []; await a.write("홍길동"); assert.equal(T.sent.length, 0);
  const c = await enter("member"); await c.push("c"); T.sent = []; await a.write("홍길동"); assert.deepEqual(to(), ["c"]);
  await good(pas("saveCell", { id: "c1", name: "가상하나", memberPw: "member-new" })); await bad(c("posts"), "auth"); const l = await enter("leader"); T.sent = []; await l.write("셀지기글"); assert.equal(T.sent.length, 0, "비밀번호 변경 뒤 중단");
  const d = await enter("leader"); await d.push("d"); T.clock += 31 * 86400000; T.sent = []; await (await enter("leader")).write("한달뒤"); assert.equal(T.sent.length, 0);
});
test("셀지기 교체: 전에 쓴 ‘셀지기와 목사님만’ 글은 새 셀지기에게 안 보임", async () => {
  await seed(mf); const pas = await enter("pastor"), a = await enter("member"), id = await a.write("홍길동", 2), old = await enter("leader"); await old.push("old"); await good(old("post", { id }));
  await bad(pas("saveCell", { id: "c1", name: "새지기" })); await bad(pas("saveCell", { id: "c1", name: "새지기", leaderPw: "leader-1" })); await good(pas("saveCell", { id: "c1", name: "새지기", leaderPw: "leader-9" }));
  await bad(old("posts"), "auth"); const n = browser(); await good(n("loginCell", { cellId: "c1", password: "leader-9" })); await bad(n("post", { id })); assert.equal((await good(n("inbox"))).items.length, 0);
  T.sent = []; const id2 = await a.write("홍길동", 2); assert.equal(T.sent.length, 0); await good(n("post", { id: id2 })); await good(pas("post", { id }));
});
test("PIN 재설정, 추측 제한, 잘못된 푸시 주소", async () => {
  await seed(mf); const pas = await enter("pastor"), a = await enter("member"), b = await enter("member"), id = await a.write("홍길동"); await a.write("홍길동", 3);
  const { pin } = await good(pas("resetPin", { id })); await bad(b.verify()); assert.equal((await good(b.verify("홍 길동", pin))).length, 2);
  const c = await enter("member"); await Promise.all(["135790", "135791", "135792", "135793", "135794", "135795", "135796"].map(x => c.verify("홍길동", x))); await bad(c.verify("홍길동", pin), "locked");
  await good(pas("clearLocks")); await good(c.verify("홍길동", pin)); await bad(c("pushOn", { subscription: { endpoint: "https://evil.example/x", keys: {} } })); await bad(c("createPost", { name: "가", pin: "123456", vis: 1, text: "x", requestId: "abcdefghijklmnop" }));
});
const CODE = process.env.CODE_GS;
test("원본 Code.gs 자료 옮기기: 비밀번호·PIN·글·권한 보존, 알림 없음", { skip: !CODE && "CODE_GS 환경변수에 원본 경로를 넣으면 실행" }, async () => {
  const g = gas(CODE); g.setup_(); g.savePastorPassword_("old-pastor-pw"); const tok = g.api("loginPastor", { password: "old-pastor-pw" }).data.token;
  assert(g.api("saveCell", { token: tok, id: "c1", name: g.FIRST_LEADERS[0], memberPw: "old-member", leaderPw: "old-leader" }).ok); const m = g.api("loginCell", { cellId: "c1", password: "old-member" }).data.token;
  for (const vis of [1, 2, 3]) assert(g.api("createPost", { token: m, name: "홍 길동", pin: "482913", vis, text: "옛글" + vis }).ok);
  await reset(mf); const s = browser(), { code } = await good(s("importCode"));
  const data = { pepper: g.props_().getProperty("pepper"), pastor: g.pastor_(), cells: g.cells_(), posts: g.readPosts_().map(x => ({ id: x.id, cellId: x.cellId, name: x.name, pinHash: x.pinHash, vis: x.vis, text: x.text, createdAt: x.createdAt, updatedAt: x.updatedAt })) };
  await bad(s("importAll", { ...data, code: "wrong" })); assert.deepEqual(await good(s("importAll", { ...data, code })), { cells: 10, posts: 3 }); await bad(s("importAll", { ...data, code })); assert.equal(T.sent.length, 0);
  for (let k = 0; k < 2; k++) { const b = browser(); assert.equal((await good(b("loginCell", { cellId: "c1", password: "old-member" }))).role, "member"); assert.deepEqual((await good(b("posts"))).posts.map(p => p.name + p.text), ["홍 길동옛글1"]); assert.equal((await good(b("inbox"))).items.length, 0); assert.equal((await good(b.verify("홍길동"))).length, 3); }
  const l = browser(); assert.equal((await good(l("loginCell", { cellId: "c1", password: "old-leader" }))).role, "leader"); assert.equal((await good(l("posts"))).posts.length, 2); const p = browser(); await good(p("loginPastor", { password: "old-pastor-pw" })); assert.equal((await good(p("posts"))).posts.length, 3);
});
