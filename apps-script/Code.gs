// Storage for the rank tracker: a Google Sheet with two tabs, Scans and Usage.
// Setup steps are in apps-script/README.md.
//
// The app POSTs JSON like {"secret": "...", "action": "listScans", ...}.
// Every request must carry the secret saved under Project Settings ->
// Script Properties -> SECRET, or it is refused.

const SCANS = "Scans";
const USAGE = "Usage";
const SCAN_HEADERS = [
  "timestamp", "business", "keyword", "grid", "points",
  "pro_calls", "enterprise_calls", "estimated_cost_usd", "saved_at", "payload",
];
const USAGE_HEADERS = ["month", "pro_calls", "enterprise_calls", "last_updated"];
// A Sheets cell holds 50,000 characters. A 49-point scan is about 13,000.
const MAX_PAYLOAD_CHARS = 49000;

function doPost(e) {
  let req;
  try {
    req = JSON.parse(e.postData.contents);
  } catch (err) {
    return reply({ error: "bad json" });
  }
  const secret = PropertiesService.getScriptProperties().getProperty("SECRET");
  if (!secret || req.secret !== secret) return reply({ error: "unauthorized" });

  // One request at a time, so two saves can't overwrite each other.
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    return reply(handle(req));
  } catch (err) {
    return reply({ error: String(err && err.message ? err.message : err) });
  } finally {
    lock.releaseLock();
  }
}

function doGet() {
  return reply({ ok: true, note: "POST only" });
}

function handle(req) {
  switch (req.action) {
    case "listScans": return { scans: listScans() };
    case "getScan": return { scan: getScan(String(req.timestamp)) };
    case "saveScans": return { saved: saveScans(req.items || []) };
    case "deleteScan": return { deleted: deleteScan(String(req.timestamp)) };
    case "getUsage": return { usage: getUsage(String(req.month)) };
    case "addUsage": return { usage: changeUsage(req, true) };
    case "setUsage": return { usage: changeUsage(req, false) };
    default: throw new Error("unknown action: " + req.action);
  }
}

// ---------- Scans ----------

function listScans() {
  const rows = dataRows(tab(SCANS, SCAN_HEADERS));
  const scans = [];
  for (const r of rows) {
    try { scans.push(JSON.parse(r[9])); } catch (err) { /* skip a damaged row */ }
  }
  scans.sort((a, b) => String(b.timestamp).localeCompare(String(a.timestamp)));
  return scans.slice(0, 500);
}

function getScan(timestamp) {
  const rows = dataRows(tab(SCANS, SCAN_HEADERS));
  for (const r of rows) {
    if (String(r[0]) === timestamp) return JSON.parse(r[9]);
  }
  return null;
}

// items: [{ scan, proCalls, enterpriseCalls, estimatedCostUsd, savedAt? }]
// Saving a scan whose timestamp already exists replaces that row.
function saveScans(items) {
  const sheet = tab(SCANS, SCAN_HEADERS);
  const rows = dataRows(sheet);
  const rowByTimestamp = {};
  rows.forEach((r, i) => { rowByTimestamp[String(r[0])] = i + 2; });

  let saved = 0;
  for (const item of items) {
    const scan = item.scan;
    if (!scan || !scan.timestamp) continue;
    const payload = JSON.stringify(scan);
    if (payload.length > MAX_PAYLOAD_CHARS) {
      throw new Error("scan " + scan.timestamp + " is too big for one cell (" + payload.length + " chars)");
    }
    const row = [
      String(scan.timestamp),
      scan.target && scan.target.name ? String(scan.target.name) : "",
      String(scan.keyword || ""),
      scan.gridRows + "x" + scan.gridCols,
      String((scan.points || []).length),
      String(Number(item.proCalls) || 0),
      String(Number(item.enterpriseCalls) || 0),
      String(Number(item.estimatedCostUsd) || 0),
      String(item.savedAt || new Date().toISOString()),
      payload,
    ];
    const at = rowByTimestamp[row[0]];
    if (at) {
      sheet.getRange(at, 1, 1, row.length).setValues([row]);
    } else {
      rowByTimestamp[row[0]] = appendText(sheet, row);
    }
    saved++;
  }
  return saved;
}

function deleteScan(timestamp) {
  const sheet = tab(SCANS, SCAN_HEADERS);
  const rows = dataRows(sheet);
  for (let i = rows.length - 1; i >= 0; i--) {
    if (String(rows[i][0]) === timestamp) {
      sheet.deleteRow(i + 2);
      return true;
    }
  }
  return false;
}

// ---------- Usage (powers the monthly Google cost cap) ----------

function getUsage(month) {
  const rows = dataRows(tab(USAGE, USAGE_HEADERS));
  for (const r of rows) {
    if (String(r[0]) === month) return usageFromRow(r);
  }
  return null;
}

// add=true adds proCalls/enterpriseCalls to the month's counts;
// add=false replaces them (used once, to bring over old numbers).
function changeUsage(req, add) {
  const month = String(req.month);
  if (!/^\d{4}-\d{2}$/.test(month)) throw new Error("bad month");
  const sheet = tab(USAGE, USAGE_HEADERS);
  const rows = dataRows(sheet);
  let at = 0;
  let current = { month: month, proCalls: 0, enterpriseCalls: 0 };
  rows.forEach((r, i) => {
    if (String(r[0]) === month) { at = i + 2; current = usageFromRow(r); }
  });
  const pro = Math.max(0, Math.floor(Number(req.proCalls) || 0));
  const ent = Math.max(0, Math.floor(Number(req.enterpriseCalls) || 0));
  const next = {
    month: month,
    proCalls: add ? current.proCalls + pro : pro,
    enterpriseCalls: add ? current.enterpriseCalls + ent : ent,
    lastUpdated: String(req.lastUpdated || new Date().toISOString()),
  };
  const row = [month, String(next.proCalls), String(next.enterpriseCalls), next.lastUpdated];
  if (at) sheet.getRange(at, 1, 1, row.length).setValues([row]);
  else appendText(sheet, row);
  return next;
}

function usageFromRow(r) {
  return {
    month: String(r[0]),
    proCalls: Number(r[1]) || 0,
    enterpriseCalls: Number(r[2]) || 0,
    lastUpdated: String(r[3] || ""),
  };
}

// ---------- Helpers ----------

// Gets a tab, creating it with headers the first time. Every cell is
// formatted as plain text so Sheets never turns dates or months into
// date values.
function tab(name, headers) {
  const book = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = book.getSheetByName(name);
  if (!sheet) {
    sheet = book.insertSheet(name);
    sheet.getRange(1, 1, sheet.getMaxRows(), headers.length).setNumberFormat("@");
    sheet.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight("bold");
    sheet.setFrozenRows(1);
  }
  return sheet;
}

// Adds a row as plain text and returns its row number.
function appendText(sheet, row) {
  const at = sheet.getLastRow() + 1;
  sheet.getRange(at, 1, 1, row.length).setNumberFormat("@").setValues([row]);
  return at;
}

function dataRows(sheet) {
  const last = sheet.getLastRow();
  if (last < 2) return [];
  return sheet.getRange(2, 1, last - 1, sheet.getLastColumn()).getDisplayValues();
}

function reply(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}
