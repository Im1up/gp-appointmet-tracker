/* Reads the "Appointment book" report (Excel 97-2003 .xls, or the same report as .csv) in the browser. Nothing is
   uploaded: only the daily numbers taken from it are kept, and the file itself is discarded.
   Small and self-contained, so no spreadsheet library has to ship with the app. */
(function () {
  "use strict";

  const NOT_XLS = "This isn't an Excel .xls file.";
  const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
  const END_OF_CHAIN = 0xfffffffe;

  // the .xls container is a small file system; find the stream that holds the workbook
  function workbookStream(buf) {
    const view = new DataView(buf);
    if (buf.byteLength < 512 || view.getUint32(0, true) !== 0xe011cfd0 || view.getUint32(4, true) !== 0xe11ab1a1) throw new Error(NOT_XLS);
    const sectorSize = 1 << view.getUint16(30, true);
    const miniSize = 1 << view.getUint16(32, true);
    const sector = (n) => new Uint8Array(buf, (n + 1) * sectorSize, sectorSize);
    const maxSectors = Math.ceil(buf.byteLength / sectorSize);

    const fatSectors = [];
    for (let i = 0; i < 109; i++) fatSectors.push(view.getUint32(76 + i * 4, true));
    let difat = view.getUint32(68, true);
    for (let guard = 0; difat < END_OF_CHAIN && guard < maxSectors; guard++) {
      const d = new DataView(buf, (difat + 1) * sectorSize, sectorSize);
      for (let i = 0; i < sectorSize / 4 - 1; i++) fatSectors.push(d.getUint32(i * 4, true));
      difat = d.getUint32(sectorSize - 4, true);
    }
    const fat = [];
    fatSectors.filter((s) => s < END_OF_CHAIN).forEach((s) => {
      const d = new DataView(buf, (s + 1) * sectorSize, sectorSize);
      for (let i = 0; i < sectorSize / 4; i++) fat.push(d.getUint32(i * 4, true));
    });

    const readChain = (start, table, read, unit, limit) => {
      const parts = [];
      for (let s = start, guard = 0; s < END_OF_CHAIN; s = table[s], guard++) {
        if (s === undefined || guard > limit) throw new Error(NOT_XLS);
        parts.push(read(s));
      }
      const out = new Uint8Array(parts.length * unit);
      parts.forEach((p, i) => out.set(p, i * unit));
      return out;
    };
    const chain = (start) => readChain(start, fat, sector, sectorSize, maxSectors);

    const dir = chain(view.getUint32(48, true));
    const dirView = new DataView(dir.buffer);
    let root = null, wb = null;
    for (let at = 0; at + 128 <= dir.length; at += 128) {
      const nameLen = dirView.getUint16(at + 64, true);
      if (nameLen < 2 || nameLen > 64) continue;
      const name = String.fromCharCode(...new Uint16Array(dir.buffer.slice(at, at + nameLen - 2)));
      const entry = { start: dirView.getUint32(at + 116, true), size: dirView.getUint32(at + 120, true) };
      if (dir[at + 66] === 5) root = entry;
      else if (name === "Workbook" || name === "Book") wb = entry;
    }
    if (!wb) throw new Error(NOT_XLS);
    if (wb.size >= view.getUint32(56, true) || !root) return chain(wb.start).slice(0, wb.size);

    // small streams live in a separate mini stream
    const miniStream = chain(root.start);
    const miniFatBytes = chain(view.getUint32(60, true));
    const miniFat = [];
    const m = new DataView(miniFatBytes.buffer);
    for (let i = 0; i + 4 <= miniFatBytes.length; i += 4) miniFat.push(m.getUint32(i, true));
    return readChain(wb.start, miniFat, (s) => miniStream.subarray(s * miniSize, (s + 1) * miniSize), miniSize, miniFat.length).slice(0, wb.size);
  }

  function rkValue(d, at) {
    const raw = d.getInt32(at, true);
    let v;
    if (raw & 2) v = raw >> 2;
    else {
      const b = new DataView(new ArrayBuffer(8));
      b.setInt32(4, raw & ~3, true);
      v = b.getFloat64(0, true);
    }
    return raw & 1 ? v / 100 : v;
  }

  // the strings table can be split across records, and a split string restarts with a flags byte
  function readSharedStrings(pieces) {
    const out = [];
    let p = 0, at = 0;
    const left = () => pieces[p].length - at;
    const next = () => { p++; at = 0; if (p >= pieces.length) throw new Error(NOT_XLS); };
    const u8 = () => { if (!left()) next(); return pieces[p][at++]; };
    const u16 = () => u8() | (u8() << 8);
    const u32 = () => (u16() | (u16() << 16)) >>> 0;
    const skip = (n) => { while (n > 0) { if (!left()) next(); const k = Math.min(n, left()); at += k; n -= k; } };
    skip(4);
    const count = u32();
    for (let i = 0; i < count; i++) {
      let chars = u16();
      const flags = u8();
      let wide = flags & 1;
      const runs = flags & 8 ? u16() : 0;
      const ext = flags & 4 ? u32() : 0;
      let s = "";
      while (chars > 0) {
        if (!left()) { next(); wide = pieces[p][at++] & 1; }
        const n = Math.min(chars, wide ? left() >> 1 : left());
        for (let c = 0; c < n; c++) {
          s += String.fromCharCode(wide ? pieces[p][at] | (pieces[p][at + 1] << 8) : pieces[p][at]);
          at += wide ? 2 : 1;
        }
        chars -= n;
      }
      skip(runs * 4 + ext);
      out.push(s);
    }
    return out;
  }

  // the first sheet's cells, as rows[row][col]
  function readCells(stream) {
    const d = new DataView(stream.buffer, stream.byteOffset, stream.length);
    const records = [];
    for (let at = 0; at + 4 <= stream.length;) {
      const id = d.getUint16(at, true), len = d.getUint16(at + 2, true);
      if (at + 4 + len > stream.length) throw new Error(NOT_XLS);
      records.push({ id, at: at + 4, len });
      at += 4 + len;
    }
    if (!records.length || records[0].id !== 0x0809 || d.getUint16(records[0].at, true) !== 0x0600) throw new Error("This .xls file is in an older Excel format that can't be read. Save it as Excel 97-2003.");

    let sst = [], sheetAt = -1;
    records.forEach((r, i) => {
      if (r.id === 0x85 && sheetAt < 0) sheetAt = d.getUint32(r.at, true);
      if (r.id === 0xfc) {
        const pieces = [stream.subarray(r.at, r.at + r.len)];
        for (let j = i + 1; j < records.length && records[j].id === 0x3c; j++) pieces.push(stream.subarray(records[j].at, records[j].at + records[j].len));
        sst = readSharedStrings(pieces);
      }
    });

    const rows = {};
    const put = (row, col, v) => { (rows[row] = rows[row] || {})[col] = v; };
    const start = records.findIndex((r) => r.at - 4 === sheetAt);
    if (start < 0) throw new Error(NOT_XLS);
    for (let i = start + 1; i < records.length && records[i].id !== 0x0a; i++) {
      const { id, at, len } = records[i];
      if (id === 0xfd) put(d.getUint16(at, true), d.getUint16(at + 2, true), sst[d.getUint32(at + 6, true)]);
      else if (id === 0x203) put(d.getUint16(at, true), d.getUint16(at + 2, true), d.getFloat64(at + 6, true));
      else if (id === 0x27e) put(d.getUint16(at, true), d.getUint16(at + 2, true), rkValue(d, at + 6));
      else if (id === 0xbd) {
        const row = d.getUint16(at, true);
        const first = d.getUint16(at + 2, true);
        const n = (len - 6) / 6;
        for (let c = 0; c < n; c++) put(row, first + c, rkValue(d, at + 4 + c * 6 + 2));
      } else if (id === 0x204) {
        const chars = d.getUint16(at + 6, true), wide = stream[at + 8] & 1;
        let s = "";
        for (let c = 0; c < chars; c++) s += String.fromCharCode(wide ? d.getUint16(at + 9 + c * 2, true) : stream[at + 9 + c]);
        put(d.getUint16(at, true), d.getUint16(at + 2, true), s);
      }
    }
    return rows;
  }

  const pad = (n) => String(n).padStart(2, "0");
  function dateOf(v) {
    if (typeof v === "number" && v > 30000 && v < 80000) return new Date(Date.UTC(1899, 11, 30) + Math.floor(v) * 864e5).toISOString().slice(0, 10);
    const s = String(v).trim();
    const slash = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s);
    if (slash) return `${slash[3]}-${pad(+slash[2])}-${pad(+slash[1])}`;
    const m = /^(\d{1,2})[- ]([A-Za-z]{3})[- ](\d{4})$/.exec(s);
    if (!m || !MONTHS[m[2].toLowerCase()]) return null;
    return `${m[3]}-${pad(MONTHS[m[2].toLowerCase()])}-${pad(+m[1])}`;
  }
  function countOf(v) {
    const t = String(v === undefined ? "" : v).trim().replace(/,/g, "");
    const n = typeof v === "number" ? v : /^\d+$/.test(t) ? Number(t) : NaN;
    return Number.isInteger(n) && n >= 0 ? n : null;
  }

  // the same report saved as CSV, as rows[row][col] with the columns where Excel had them
  function readCsv(buf) {
    const bytes = new Uint8Array(buf);
    const utf16 = bytes[0] === 0xff && bytes[1] === 0xfe;
    const text = new TextDecoder(utf16 ? "utf-16le" : "utf-8").decode(bytes).replace(/^﻿/, "");
    const firstLine = text.split(/\r?\n/, 1)[0] || "";
    const tabs = text.split("\t").length, commas = text.split(",").length;
    const delimiter = tabs > commas ? "\t" : (firstLine.split(";").length > firstLine.split(",").length ? ";" : ",");
    const rows = {};
    let row = 0, col = 0, cell = "", quoted = false;
    const put = () => { if (cell !== "") (rows[row] = rows[row] || {})[col] = cell; cell = ""; };
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (quoted) {
        if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
        else if (c === '"') quoted = false;
        else cell += c;
      } else if (c === '"' && cell === "") quoted = true;
      else if (c === delimiter) { put(); col++; }
      else if (c === "\n") { put(); row++; col = 0; }
      else if (c !== "\r") cell += c;
    }
    put();
    return rows;
  }

  function readRows(buf) {
    const head = new Uint8Array(buf, 0, Math.min(4, buf.byteLength));
    if (head[0] === 0xd0 && head[1] === 0xcf) {
      try {
        return readCells(workbookStream(buf));
      } catch (e) {
        throw new Error(e && e.message && !(e instanceof RangeError) && !(e instanceof TypeError) ? e.message : NOT_XLS);
      }
    }
    if (head[0] === 0x50 && head[1] === 0x4b) throw new Error("This is a newer .xlsx file, which can't be read. Save or export it as .xls or .csv.");
    return readCsv(buf);
  }

  // returns { report, lastRun, days: [{ iso, onDay, routine }] }, or throws a message worth showing
  window.readAppointmentBook = function (buf) {
    const rows = readRows(buf);
    const rowNos = Object.keys(rows).map(Number).sort((a, b) => a - b);
    const text = (v) => (typeof v === "string" ? v.trim() : "");
    const header = rowNos.find((r) => Object.values(rows[r]).some((v) => text(v).toLowerCase() === "appointment date"));
    if (header === undefined) throw new Error("No \"Appointment Date\" row was found, so this doesn't look like the Appointment book report.");
    // sites name these rows differently in the same report
    const findRow = (...labels) => rowNos.find((r) => labels.includes(text(rows[r][0]).toLowerCase()));
    const onDayRow = findRow("on the day f2f", "face to face gp");
    const routineRow = findRow("triaged routine f2f", "face to face gp routine");
    if (onDayRow === undefined) throw new Error("No \"On the day F2F\" or \"Face to Face GP\" row was found, so this doesn't look like the Appointment book report.");

    const days = [];
    Object.keys(rows[header]).map(Number).forEach((col) => {
      const iso = dateOf(rows[header][col]);
      if (!iso) return;
      const onDay = countOf(rows[onDayRow][col]);
      const routine = routineRow === undefined ? null : countOf(rows[routineRow][col]);
      if (onDay !== null || routine !== null) days.push({ iso, onDay, routine });
    });
    if (!days.length) throw new Error("The report has no daily figures in it.");
    days.sort((a, b) => (a.iso < b.iso ? -1 : 1));
    const line = (label) => {
      for (const r of rowNos) {
        const t = text(rows[r][0]);
        if (t.toLowerCase().startsWith(label)) return t.slice(label.length).replace(/^:\s*/, "");
      }
      return "";
    };
    const lastRun = line("last run");
    const runDate = dateOf(lastRun.split(" ")[0]);
    // In this site format, a routine count above 0 means slots are still free, so the first such
    // date after the run is the next routine date. "Triaged" counts don't work that way.
    const freeSlots = routineRow !== undefined && text(rows[routineRow][0]).toLowerCase() === "face to face gp routine";
    const next = freeSlots && runDate ? days.find((d) => d.iso > runDate && d.routine > 0) : null;
    return { report: line("report name"), lastRun, runDate, freeSlots, nextRoutine: next ? next.iso : null, days };
  };
})();
