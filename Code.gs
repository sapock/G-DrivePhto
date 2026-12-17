/**
 * 사진 타임라인 — Google Drive 폴더의 사진/동영상을 날짜별로 모아 보는 웹앱.
 * 보기 기능은 파일을 바꾸지 않습니다. '날짜별 폴더 정리'를 실행할 때만 폴더를 만들고
 * 바로가기를 만들거나(기본), 사용자가 고른 경우에 한해 파일을 옮깁니다. 삭제는 하지 않습니다.
 */

var ICON_URL = 'https://raw.githubusercontent.com/sapock/G-DrivePhto/main/icon.png';

function doGet() {
  return HtmlService.createHtmlOutputFromFile('Index')
    .setTitle('사진 타임라인')
    .setFaviconUrl(ICON_URL)   // 탭·바로가기 아이콘
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

var FIELDS = 'nextPageToken, files(id,name,mimeType,createdTime,modifiedTime,thumbnailLink,md5Checksum,size,' +
  'imageMediaMetadata(time,width,height),videoMediaMetadata(durationMillis))';
var FOLDER_MIME = 'application/vnd.google-apps.folder';

/** 폴더 URL/ID 문자열에서 ID를 뽑습니다. 비어 있으면 내 드라이브 전체(root). */
function parseFolderId_(input) {
  input = String(input || '').trim();
  if (!input) return 'root';
  var m = input.match(/folders\/([\w-]{10,})/) || input.match(/[?&]id=([\w-]{10,})/);
  if (m) return m[1];
  if (/^[\w-]{10,}$/.test(input)) return input;
  throw new Error('폴더 주소를 알아볼 수 없어요. 드라이브에서 폴더를 열고 주소창 URL을 그대로 붙여넣어 주세요.');
}

/** 스캔할 최상위 폴더 정보 */
function getRootInfo(input) {
  var id = parseFolderId_(input);
  var f = Drive.Files.get(id, { fields: 'id,name,mimeType', supportsAllDrives: true });
  if (f.mimeType !== FOLDER_MIME) throw new Error('폴더가 아닙니다: ' + f.name);
  return { id: f.id, name: id === 'root' ? '내 드라이브' : f.name };
}

/** 한 폴더의 하위 폴더와 사진/동영상을 한 페이지(최대 1000개)씩 가져옵니다. */
function listChildren(folderId, pageToken) {
  var res = Drive.Files.list({
    q: "'" + folderId + "' in parents and trashed = false and (mimeType = '" + FOLDER_MIME +
       "' or mimeType contains 'image/' or mimeType contains 'video/')",
    fields: FIELDS,
    pageSize: 1000,
    pageToken: pageToken || undefined,
    supportsAllDrives: true,
    includeItemsFromAllDrives: true
  });
  var tz = Session.getScriptTimeZone();
  var folders = [], items = [];
  (res.files || []).forEach(function (f) {
    if (f.mimeType === FOLDER_MIME) { folders.push({ id: f.id, name: f.name }); return; }
    var d = pickDate_(f, tz);
    items.push({
      i: f.id, n: f.name, f: folderId,
      v: f.mimeType.indexOf('video/') === 0 ? 1 : 0,
      t: d.t, s: d.s,
      th: f.thumbnailLink || '',
      w: f.imageMediaMetadata ? f.imageMediaMetadata.width || 0 : 0,
      h: f.imageMediaMetadata ? f.imageMediaMetadata.height || 0 : 0,
      md: f.md5Checksum || '',          // 파일 내용 지문(같으면 완전히 같은 파일)
      sz: Number(f.size) || 0
    });
  });
  return { folders: folders, items: items, next: res.nextPageToken || null };
}

/** 촬영일 결정: EXIF → 파일 이름 → 드라이브 파일 날짜 */
function pickDate_(f, tz) {
  var maxYear = new Date().getFullYear() + 1;
  var exif = f.imageMediaMetadata && f.imageMediaMetadata.time;
  if (exif) {
    var e = exif.match(/^(\d{4})[:\-](\d{2})[:\-](\d{2})[ T](\d{2}):(\d{2}):(\d{2})/);
    if (e && +e[1] >= 1980 && +e[1] <= maxYear && +e[2] >= 1 && +e[2] <= 12 && +e[3] >= 1) {
      return { t: e[1] + '-' + e[2] + '-' + e[3] + 'T' + e[4] + ':' + e[5] + ':' + e[6], s: 'exif' };
    }
  }
  // IMG_20230715_142201.jpg, Screenshot_2023-07-15-14-22-01.png, KakaoTalk_20230715_142201123.jpg 등
  var n = f.name.match(/(?:^|\D)((?:19|20)\d{2})[-_.]?(0[1-9]|1[0-2])[-_.]?(0[1-9]|[12]\d|3[01])(?:[-_. T]?([01]\d|2[0-3])[-_.:]?([0-5]\d)[-_.:]?([0-5]\d)\d{0,3})?(?!\d)/);
  if (n && +n[1] >= 1980 && +n[1] <= maxYear) {
    return { t: n[1] + '-' + n[2] + '-' + n[3] + 'T' + (n[4] || '12') + ':' + (n[5] || '00') + ':' + (n[6] || '00'), s: 'name' };
  }
  // kakaotalk_1638198172414.mp4 처럼 13자리 숫자 = 1970년부터 센 밀리초(카카오톡 동영상 등)
  var ms = f.name.match(/(?:^|\D)(1\d{12})(?!\d)/);
  if (ms) {
    var md = new Date(Number(ms[1]));
    if (md.getFullYear() >= 2005 && md.getTime() <= Date.now() + 86400000) {
      return { t: Utilities.formatDate(md, tz, "yyyy-MM-dd'T'HH:mm:ss"), s: 'name' };
    }
  }
  // 웹 업로드 시 modifiedTime에 원본 파일의 수정 시각이 남는 경우가 많아 더 이른 쪽을 씁니다.
  var c = new Date(f.createdTime), m = new Date(f.modifiedTime);
  var d = (m && m < c) ? m : c;
  return { t: Utilities.formatDate(d, tz, "yyyy-MM-dd'T'HH:mm:ss"), s: 'file' };
}

/** 만료된 썸네일 링크 새로 받기 */
function refreshThumbs(ids) {
  var out = {};
  (ids || []).slice(0, 60).forEach(function (id) {
    try {
      out[id] = Drive.Files.get(id, { fields: 'thumbnailLink', supportsAllDrives: true }).thumbnailLink || null;
    } catch (e) { out[id] = null; }
  });
  return out;
}

/** 최후 수단: 서버에서 썸네일 이미지를 받아 data URL로 전달 */
function fetchThumbData(id, size) {
  var f = Drive.Files.get(id, { fields: 'thumbnailLink', supportsAllDrives: true });
  if (!f.thumbnailLink) return null;
  var url = f.thumbnailLink.replace(/=s\d+[^\/=]*$/, '') + '=s' + (size || 400);
  var r = UrlFetchApp.fetch(url, {
    headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() },
    muteHttpExceptions: true
  });
  if (r.getResponseCode() !== 200) return null;
  var b = r.getBlob();
  return 'data:' + (b.getContentType() || 'image/jpeg') + ';base64,' + Utilities.base64Encode(b.getBytes());
}

// ===================== 날짜별 폴더 정리 =====================
var SHORTCUT_MIME = 'application/vnd.google-apps.shortcut';

/** parentId 안에서 name 폴더를 찾고 없으면 만듭니다. */
function ensureFolder_(parentId, name) {
  var q = "'" + parentId + "' in parents and trashed = false and mimeType = '" + FOLDER_MIME +
          "' and name = '" + name.replace(/\\/g, '\\\\').replace(/'/g, "\\'") + "'";
  var r = Drive.Files.list({ q: q, fields: 'files(id)', pageSize: 1, supportsAllDrives: true, includeItemsFromAllDrives: true });
  if (r.files && r.files.length) return r.files[0].id;
  return Drive.Files.create({ name: name, mimeType: FOLDER_MIME, parents: [parentId] },
                            null, { fields: 'id', supportsAllDrives: true }).id;
}

/** 정리 결과를 담을 최상위 폴더 준비. 비우면 기준 폴더 안에 '날짜별 사진' 폴더를 만듭니다. */
function prepareOrganize(targetInput, scanRootId) {
  var id;
  if (String(targetInput || '').trim()) {
    id = parseFolderId_(targetInput);
    var f = Drive.Files.get(id, { fields: 'id,name,mimeType', supportsAllDrives: true });
    if (f.mimeType !== FOLDER_MIME) throw new Error('폴더가 아닙니다: ' + f.name);
    return { id: f.id, name: f.name };
  }
  id = ensureFolder_(scanRootId || 'root', '날짜별 사진');
  return { id: id, name: '날짜별 사진' };
}

/**
 * 같은 날짜 그룹(예: 2023-07)의 파일들을 정리합니다.
 * path: ['2023', '2023-07'] 처럼 만들 폴더 경로
 * ids: 파일 ID 목록 (한 번에 최대 100개)
 * mode: 'shortcut'(바로가기, 원본 그대로) | 'move'(원본을 옮김)
 * 이미 정리된 파일은 건너뜁니다. 다시 실행해도 중복이 생기지 않습니다.
 */
function organizeGroup(targetId, path, ids, mode, folderCache) {
  folderCache = folderCache || {};
  var parent = targetId, key = targetId;
  path.forEach(function (name) {
    key += '/' + name;
    parent = folderCache[key] || (folderCache[key] = ensureFolder_(parent, name));
  });
  var dest = parent;

  // 대상 폴더에 이미 있는 것(바로가기 대상 또는 옮겨진 원본) 확인
  var existing = {}, token = null;
  do {
    var r = Drive.Files.list({
      q: "'" + dest + "' in parents and trashed = false",
      fields: 'nextPageToken, files(id,shortcutDetails(targetId))', pageSize: 1000,
      pageToken: token || undefined, supportsAllDrives: true, includeItemsFromAllDrives: true
    });
    (r.files || []).forEach(function (f) {
      existing[f.id] = 1;
      if (f.shortcutDetails && f.shortcutDetails.targetId) existing[f.shortcutDetails.targetId] = 1;
    });
    token = r.nextPageToken;
  } while (token);

  var done = 0, skipped = 0, failed = [];
  (ids || []).slice(0, 100).forEach(function (id) {
    if (existing[id]) { skipped++; return; }
    try {
      if (mode === 'move') {
        var f = Drive.Files.get(id, { fields: 'parents', supportsAllDrives: true });
        Drive.Files.update({}, id, null, {
          addParents: dest, removeParents: (f.parents || []).join(','), supportsAllDrives: true, fields: 'id'
        });
      } else {
        var src = Drive.Files.get(id, { fields: 'name', supportsAllDrives: true });
        Drive.Files.create({ name: src.name, mimeType: SHORTCUT_MIME, shortcutDetails: { targetId: id }, parents: [dest] },
                           null, { fields: 'id', supportsAllDrives: true });
      }
      done++;
    } catch (e) {
      failed.push(id);
    }
  });
  return { dest: dest, done: done, skipped: skipped, failed: failed, folderCache: folderCache };
}

// ===================== 기기 간 공유 (PC ↔ 휴대폰) =====================
// 폴더 설정은 내 계정의 스크립트 설정(UserProperties)에, 스캔한 사진 목록은
// 내 드라이브의 파일 하나에 압축해서 저장합니다. 어느 기기에서 열어도 같은 목록이 보입니다.
var INDEX_FILE_NAME = '사진 타임라인 목록 (앱 자동 저장 · 지우지 마세요).gz';

/** 공유된 설정과 목록 저장 시각 */
function getShared() {
  var p = PropertiesService.getUserProperties();
  return {
    input: p.getProperty('folderInput'),
    savedAt: Number(p.getProperty('indexSavedAt')) || 0,
    hasIndex: !!p.getProperty('indexFileId')
  };
}

/** 폴더 설정만 저장 */
function saveSharedInput(input) {
  PropertiesService.getUserProperties().setProperty('folderInput', String(input || ''));
}

/**
 * 사진 목록 저장. b64: 브라우저에서 압축한 데이터(base64), fmt: 'gz' 또는 'json'
 * 서버는 내용을 풀어보지 않고 그대로 파일에 씁니다.
 */
function saveSharedIndex(b64, fmt, savedAt, input) {
  var p = PropertiesService.getUserProperties();
  var blob = Utilities.newBlob(Utilities.base64Decode(b64), 'application/octet-stream', INDEX_FILE_NAME);
  var id = p.getProperty('indexFileId');
  var ok = false;
  if (id) {
    try {
      var f = Drive.Files.get(id, { fields: 'id,trashed' });
      if (!f.trashed) { Drive.Files.update({}, id, blob, { fields: 'id' }); ok = true; }
    } catch (e) { /* 파일이 지워졌으면 새로 만듭니다 */ }
  }
  if (!ok) {
    id = Drive.Files.create({ name: INDEX_FILE_NAME, mimeType: 'application/octet-stream',
                              description: '사진 타임라인 웹앱이 기기 간 목록 공유에 사용하는 파일입니다.' },
                            blob, { fields: 'id' }).id;
  }
  p.setProperties({ indexFileId: id, indexFmt: fmt || 'gz', indexSavedAt: String(savedAt || Date.now()),
                    folderInput: String(input || '') });
  return { savedAt: Number(savedAt) || 0 };
}

/** 저장된 사진 목록 불러오기 */
function loadSharedIndex() {
  var p = PropertiesService.getUserProperties();
  var id = p.getProperty('indexFileId');
  if (!id) return null;
  try {
    var bytes = DriveApp.getFileById(id).getBlob().getBytes();
    return { b64: Utilities.base64Encode(bytes), fmt: p.getProperty('indexFmt') || 'gz',
             savedAt: Number(p.getProperty('indexSavedAt')) || 0 };
  } catch (e) {
    p.deleteProperty('indexFileId');
    return null;
  }
}
