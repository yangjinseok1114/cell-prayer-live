/** 새 앱으로 옮기기. 기존 Code.gs는 그대로 두고 이 파일만 새로 추가합니다.
 *  시트와 기존 앱은 바뀌지 않습니다. 새 앱에서 알림도 보내지 않습니다. */
function moveToNewApp() {
  var ui = SpreadsheetApp.getUi();
  var a = ui.prompt('새 앱 주소', 'https:// 로 시작하는 새 앱 주소를 넣어 주세요.', ui.ButtonSet.OK_CANCEL);
  if (a.getSelectedButton() !== ui.Button.OK) return;
  var b = ui.prompt('옮기기 코드', '새 앱 설정 화면에 나온 코드를 넣어 주세요.', ui.ButtonSet.OK_CANCEL);
  if (b.getSelectedButton() !== ui.Button.OK) return;
  var m = a.getResponseText().trim().match(/^https:\/\/[a-z0-9.-]+/i);
  if (!m) { ui.alert('주소를 확인해 주세요.'); return; }
  if (ui.alert('이 주소로 옮길까요?', m[0], ui.ButtonSet.YES_NO) !== ui.Button.YES) return;
  var res = UrlFetchApp.fetch(m[0] + '/api', {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    payload: JSON.stringify({ action: 'importAll', payload: {
      code: b.getResponseText().trim(),
      pepper: props_().getProperty('pepper'), pastor: pastor_(), cells: cells_(),
      posts: readPosts_().map(function (x) {
        return { id: x.id, cellId: x.cellId, name: x.name, pinHash: x.pinHash, vis: x.vis,
                 text: x.text, createdAt: x.createdAt, updatedAt: x.updatedAt };
      })
    } })
  });
  var out;
  try { out = JSON.parse(res.getContentText()); } catch (e) { out = { ok: false, error: '새 앱에 연결하지 못했습니다.' }; }
  ui.alert(out.ok ? '옮겼습니다. 셀 ' + out.data.cells + '개, 글 ' + out.data.posts + '개' : out.error);
}
