// 기도 자료는 캐시에 저장하지 않는다. 알림 표시와 클릭만 처리한다.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", e => e.waitUntil(self.clients.claim()));
self.addEventListener("push", e => {
  let d = {}; try { d = e.data.json(); } catch {}
  e.waitUntil((async () => {
    await self.registration.showNotification(d.title || "청년부 셀 기도제목", { body: d.text || "새 소식이 있어요.", icon: "/icon-192.png", tag: d.tag, renotify: !!d.tag, data: { post: d.post, kind: d.kind } });
    for (const c of await self.clients.matchAll({ type: "window" })) c.postMessage({ type: "inbox" });
  })());
});
self.addEventListener("notificationclick", e => {
  e.notification.close();
  const { post, kind } = e.notification.data || {};
  e.waitUntil((async () => {
    const [c] = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    if (c) { await c.focus(); c.postMessage({ type: "open", post, kind }); }
    else await self.clients.openWindow(post ? `/#open=${encodeURIComponent(kind)}:${encodeURIComponent(post)}` : "/");
  })());
});
