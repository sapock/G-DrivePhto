/**
 * 사진 타임라인 — Google Drive 폴더의 사진/동영상을 날짜별로 모아 보는 웹앱.
 * 보기 기능은 파일을 바꾸지 않습니다. '날짜별 폴더 정리'를 실행할 때만 폴더를 만들고
 * 바로가기를 만들거나(기본), 사용자가 고른 경우에 한해 파일을 옮깁니다.
 * '중복 정리'는 사용자가 고른 사본만 휴지통으로 보냅니다(30일 안에 복원 가능). 영구 삭제는 하지 않습니다.
 */

var ICON_URL = 'https://raw.githubusercontent.com/sapock/G-DrivePhto/main/icon.png';

function doGet() {
  return HtmlService.createHtmlOutputFromFile('Index')
    .setTitle('사진 타임라인')
    .setFaviconUrl(ICON_URL)   // 탭·바로가기 아이콘
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

var FIELDS = 'nextPageToken, files(id,name,mimeType,createdTime,modifiedTime,thumbnailLink,md5Checksum,size,' +
  'imageMediaMetadata(time,width,height,location(latitude,longitude)),videoMediaMetadata(durationMillis))';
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
    var loc = f.imageMediaMetadata && f.imageMediaMetadata.location;
    var hasLoc = loc && (loc.latitude || loc.longitude);   // 0,0은 위치 없음으로 봅니다
    items.push({
      i: f.id, n: f.name, f: folderId,
      v: f.mimeType.indexOf('video/') === 0 ? 1 : 0,
      t: d.t, s: d.s,
      th: f.thumbnailLink || '',
      w: f.imageMediaMetadata ? f.imageMediaMetadata.width || 0 : 0,
      h: f.imageMediaMetadata ? f.imageMediaMetadata.height || 0 : 0,
      md: f.md5Checksum || '',          // 파일 내용 지문(같으면 완전히 같은 파일)
      sz: Number(f.size) || 0,
      la: hasLoc ? Math.round((loc.latitude || 0) * 1e5) / 1e5 : null,   // 촬영 위치(지도용)
      lo: hasLoc ? Math.round((loc.longitude || 0) * 1e5) / 1e5 : null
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

// ===================== 중복 사진 정리 (휴지통으로) =====================
/**
 * groups: [{ keep: 남길 파일 ID, trash: [휴지통으로 보낼 파일 ID, ...] }]
 * 화면 목록이 오래됐을 수 있으므로, 보내기 직전에 남길 파일이 살아 있는지와
 * 두 파일의 내용 지문(MD5)이 지금도 같은지 다시 확인합니다. 하나라도 어긋나면 건드리지 않습니다.
 */
function trashDuplicates(groups) {
  var out = { trashed: [], failed: [], relinked: 0 };
  (groups || []).forEach(function (g) {
    var ids = (g.trash || []).filter(function (id) { return id !== g.keep; });
    function failAll(why) { ids.forEach(function (id) { out.failed.push({ id: id, why: why }); }); }
    var keep;
    try { keep = Drive.Files.get(g.keep, { fields: 'id,name,md5Checksum,trashed', supportsAllDrives: true }); }
    catch (e) { failAll('남길 파일을 찾을 수 없음'); return; }
    if (keep.trashed || !keep.md5Checksum) { failAll('남길 파일이 휴지통에 있거나 확인할 수 없음'); return; }

    ids.forEach(function (id) {
      try {
        var f = Drive.Files.get(id, { fields: 'id,md5Checksum,trashed,capabilities(canTrash)', supportsAllDrives: true });
        if (f.trashed) { out.trashed.push(id); return; }
        if (f.md5Checksum !== keep.md5Checksum) { out.failed.push({ id: id, why: '스캔 뒤에 내용이 바뀜' }); return; }
        if (f.capabilities && f.capabilities.canTrash === false) { out.failed.push({ id: id, why: '내 소유가 아닌 파일' }); return; }
        Drive.Files.update({ trashed: true }, id, null, { fields: 'id', supportsAllDrives: true });
        out.trashed.push(id);
      } catch (e) { out.failed.push({ id: id, why: String(e && e.message || e) }); return; }
      try { out.relinked += relinkShortcuts_(id, keep); } catch (e) { /* 바로가기 갱신 실패는 정리 결과에 영향 없음 */ }
    });
  });
  return out;
}

/** 휴지통으로 간 파일을 가리키던 바로가기를, 남긴 파일을 가리키는 바로가기로 바꿉니다. */
function relinkShortcuts_(oldId, keep) {
  function find(targetId, parent) {
    return Drive.Files.list({
      q: "shortcutDetails.targetId = '" + targetId + "' and trashed = false" + (parent ? " and '" + parent + "' in parents" : ''),
      fields: 'files(id,parents)', pageSize: 100, supportsAllDrives: true, includeItemsFromAllDrives: true
    }).files || [];
  }
  var n = 0;
  find(oldId).forEach(function (s) {
    var parent = s.parents && s.parents[0];
    if (!parent) return;
    if (!find(keep.id, parent).length) {
      Drive.Files.create({ name: keep.name, mimeType: SHORTCUT_MIME, shortcutDetails: { targetId: keep.id }, parents: [parent] },
                         null, { fields: 'id', supportsAllDrives: true });
    }
    Drive.Files.update({ trashed: true }, s.id, null, { fields: 'id', supportsAllDrives: true });
    n++;
  });
  return n;
}

// ===================== 새 사진 자동 정리 (매일 새벽) =====================
// 드라이브의 '변경 내역'을 이어 읽어서, 지난번 이후 새로 들어온 사진만 날짜 폴더에 바로가기로 넣습니다.
// 원본은 옮기지도 바꾸지도 않습니다.
var AUTO_FN = 'nightlyOrganize';

function autoTriggers_() {
  return ScriptApp.getProjectTriggers().filter(function (t) { return t.getHandlerFunction() === AUTO_FN; });
}

function getAutoStatus() {
  var p = PropertiesService.getUserProperties();
  return {
    on: autoTriggers_().length > 0,
    cfg: JSON.parse(p.getProperty('autoCfg') || 'null'),
    last: JSON.parse(p.getProperty('autoLast') || 'null')
  };
}

/** opt: { on, unit:'month'|'day', rootId, target, folderDate } */
function setAutoOrganize(opt) {
  var p = PropertiesService.getUserProperties();
  if (!opt.on) {
    autoTriggers_().forEach(function (t) { ScriptApp.deleteTrigger(t); });
    p.deleteProperty('autoToken');
    p.deleteProperty('autoRetry');
    return getAutoStatus();
  }
  var root = Drive.Files.get(opt.rootId, { fields: 'id,name,driveId', supportsAllDrives: true });
  var target = prepareOrganize(opt.target, root.id);
  var prev = JSON.parse(p.getProperty('autoCfg') || 'null');
  var cfg = { unit: opt.unit === 'day' ? 'day' : 'month', rootId: root.id, rootName: root.name, driveId: root.driveId || '',
              targetId: target.id, targetName: target.name, folderDate: opt.folderDate !== false };
  // 이미 켜져 있고 폴더가 같으면 읽던 자리를 유지하고, 아니면 지금부터 새로 시작합니다.
  if (!p.getProperty('autoToken') || !prev || prev.rootId !== cfg.rootId) {
    var o = { supportsAllDrives: true };
    if (cfg.driveId) o.driveId = cfg.driveId;
    p.setProperty('autoToken', Drive.Changes.getStartPageToken(o).startPageToken);
    p.deleteProperty('autoLast');
    p.deleteProperty('autoRetry');
  }
  p.setProperty('autoCfg', JSON.stringify(cfg));
  if (!autoTriggers_().length) ScriptApp.newTrigger(AUTO_FN).timeBased().everyDays(1).atHour(3).create();
  return getAutoStatus();
}

/** 화면의 '지금 실행' 버튼 */
function runAutoNow() {
  if (!autoTriggers_().length) throw new Error('자동 정리가 꺼져 있어요. 먼저 켜 주세요.');
  nightlyOrganize();
  return getAutoStatus();
}

/** 매일 새벽 3시대에 자동 실행. 시간이 모자라면 읽던 자리를 저장하고 다음 날 이어서 합니다. */
function nightlyOrganize() {
  var p = PropertiesService.getUserProperties();
  var lock = LockService.getUserLock();
  if (!lock.tryLock(1000)) return;
  var res = { at: Date.now(), done: 0, skipped: 0, failed: 0, more: false, error: '' };
  try {
    var cfg = JSON.parse(p.getProperty('autoCfg') || 'null'), token = p.getProperty('autoToken');
    if (!cfg || !token) return;
    var tz = Session.getScriptTimeZone(), dirs = {}, folderCache = {}, started = Date.now();
    var FF = 'id,name,mimeType,trashed,parents,createdTime,modifiedTime,imageMediaMetadata(time)';

    function handle(files) {
      var groups = {}, bad = [];
      files.forEach(function (f) {
        if (!f || f.trashed || !/^(image|video)\//.test(f.mimeType || '') || !f.parents) return;
        var chain = chainToRoot_(f.parents[0], cfg.rootId, dirs);
        if (!chain || chain.some(function (d) { return d.id === cfg.targetId; })) return;   // 다른 폴더이거나 이미 정리된 원본
        var key = autoPath_(f, chain, cfg, tz).join('/');
        (groups[key] = groups[key] || {})[f.id] = 1;
      });
      Object.keys(groups).forEach(function (key) {
        var ids = Object.keys(groups[key]);
        for (var i = 0; i < ids.length; i += 100) {
          var r = organizeGroup(cfg.targetId, key.split('/'), ids.slice(i, i + 100), 'shortcut', folderCache);
          folderCache = r.folderCache; res.done += r.done; res.skipped += r.skipped;
          bad = bad.concat(r.failed);
        }
      });
      return bad;
    }

    // 지난번에 실패한 파일은 한 번만 더 시도합니다
    var retry = JSON.parse(p.getProperty('autoRetry') || '[]');
    if (retry.length) {
      res.failed += handle(retry.map(function (id) {
        try { return Drive.Files.get(id, { fields: FF, supportsAllDrives: true }); } catch (e) { return null; }
      })).length;
      p.deleteProperty('autoRetry');
    }

    var failed = [];
    while (true) {
      var o = { pageSize: 100, supportsAllDrives: true, includeItemsFromAllDrives: true,
                fields: 'nextPageToken,newStartPageToken,changes(removed,changeType,file(' + FF + '))' };
      if (cfg.driveId) o.driveId = cfg.driveId;
      var r = Drive.Changes.list(token, o);
      failed = failed.concat(handle((r.changes || []).map(function (c) { return c.removed ? null : c.file; })));
      if (failed.length) p.setProperty('autoRetry', JSON.stringify(failed.slice(0, 150)));
      token = r.nextPageToken || r.newStartPageToken || token;
      p.setProperty('autoToken', token);              // 한 묶음 끝날 때마다 자리 저장
      if (!r.nextPageToken) break;
      if (Date.now() - started > 4 * 60000) { res.more = true; break; }   // Apps Script 실행 제한(6분) 대비
    }
    res.failed += failed.length;
  } catch (e) {
    res.error = String(e && e.message || e);
    throw e;                                          // 구글이 실패 알림 메일을 보내도록 다시 던집니다
  } finally {
    p.setProperty('autoLast', JSON.stringify(res));
    lock.releaseLock();
  }
}

/** folderId에서 기준 폴더까지의 폴더 목록(가까운 것부터, 기준 폴더 제외). 기준 폴더 밖이면 null */
function chainToRoot_(folderId, rootId, cache) {
  var chain = [], id = folderId;
  for (var guard = 0; id && guard < 50; guard++) {
    if (id === rootId) return chain;
    if (!cache[id]) {
      try {
        var f = Drive.Files.get(id, { fields: 'id,name,parents', supportsAllDrives: true });
        cache[id] = { id: f.id, name: f.name, parent: f.parents && f.parents[0] };
      } catch (e) { cache[id] = { id: id, name: '', parent: null }; }
    }
    chain.push(cache[id]);
    id = cache[id].parent;
  }
  return null;
}

/** 화면의 수동 정리와 같은 규칙으로 날짜 폴더 경로를 정합니다. */
function autoPath_(f, chain, cfg, tz) {
  var d = pickDate_(f, tz), t = d.t;
  if (d.s === 'file' && cfg.folderDate) {
    for (var i = 0; i < chain.length; i++) {
      var fd = folderDateOf_(chain[i].name);
      if (fd) { t = fd; break; }
    }
  }
  var y = t.slice(0, 4), m = t.slice(0, 7), day = t.slice(0, 10);
  return cfg.unit === 'day' && day.slice(8) !== '00' ? [y, m, day] : [y, m];
}

/** Index.html의 folderDateOf와 같은 규칙입니다. 한쪽을 고치면 다른 쪽도 고쳐 주세요. */
function folderDateOf_(name) {
  var nowY = new Date().getFullYear(), m;
  function ok(y, mo, d) {
    var dd = !!d; y = +y; mo = +mo; d = +(d || 1);
    if (y < 1990 || y > nowY || mo < 1 || mo > 12 || d < 1 || d > 31) return null;
    return y + '-' + ('0' + mo).slice(-2) + '-' + (dd ? ('0' + d).slice(-2) : '00');   // 일 없음 → 00
  }
  var r;
  if ((m = name.match(/(?:^|\D)((?:19|20)\d{2})[-._ ]?(0[1-9]|1[0-2])[-._ ]?(0[1-9]|[12]\d|3[01])(?!\d)/)) && (r = ok(m[1], m[2], m[3]))) return r;
  if ((m = name.match(/((?:19|20)\d{2})\s*년\s*(\d{1,2})\s*월(?:\s*(\d{1,2})\s*일)?/)) && (r = ok(m[1], m[2], m[3]))) return r;
  if ((m = name.match(/(?:^|\D)((?:19|20)\d{2})[-._ ]?(0[1-9]|1[0-2])(?!\d)/)) && (r = ok(m[1], m[2]))) return r;
  // 숫자로 시작하는 짧은 형식: "2111 큰순이" → 2021년 11월, "211130 돌잔치" → 2021년 11월 30일
  if ((m = name.match(/^(\d{2})(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])(?!\d)/)) && (r = ok('20' + m[1], m[2], m[3]))) return r;
  if ((m = name.match(/^(\d{2})(0[1-9]|1[0-2])(?!\d)/)) && (r = ok('20' + m[1], m[2]))) return r;
  return null;
}

// ===================== 사진 지도: 지역 이름 =====================
/** points: [{ k: 구역 키, la: 위도, lo: 경도 }] (한 번에 최대 25개) → { 구역 키: '제주특별자치도 제주시' } */
function placeNames(points) {
  var geo = Maps.newGeocoder().setLanguage('ko'), out = {};
  for (var i = 0; i < Math.min((points || []).length, 25); i++) {
    var pt = points[i], r;
    try { r = geo.reverseGeocode(pt.la, pt.lo); } catch (e) { break; }   // 하루 한도를 넘으면 여기까지만
    if (r.status !== 'OK' && r.status !== 'ZERO_RESULTS') break;
    out[pt.k] = r.status === 'OK' ? placeLabel_(r.results) : '';
  }
  return out;
}
function placeLabel_(results) {
  var by = {}, cc = '';
  results.forEach(function (res) {
    (res.address_components || []).forEach(function (c) {
      c.types.forEach(function (t) { if (!by[t]) by[t] = c.long_name; });
      if (c.types.indexOf('country') >= 0) cc = c.short_name;
    });
  });
  var a1 = by.administrative_area_level_1, city = by.locality || by.administrative_area_level_2, gu = by.sublocality_level_1;
  var parts = cc === 'KR' ? [a1, city, gu] : [by.country, city || a1];
  return parts.filter(function (x, i) { return x && parts.indexOf(x) === i; }).slice(0, 2).join(' ');
}
