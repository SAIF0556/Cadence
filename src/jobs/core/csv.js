/* Tiny CSV reader/writer for tracker import and export (T-5). */
(function (root) {
  const HJ = (root.HJ = root.HJ || {});

  HJ.TRACKER_COLS = ['title', 'company', 'board', 'url', 'stage', 'savedAt', 'followUp', 'notes'];
  HJ.STAGES = ['Saved', 'Applied', 'Interviewing', 'Offer', 'Rejected'];

  const esc = (v) => {
    let s = v == null ? '' : String(v);
    // Neutralise spreadsheet formula injection.
    if (/^[=+\-@]/.test(s)) s = "'" + s;
    return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };

  HJ.toCSV = function (rows, cols) {
    cols = cols || HJ.TRACKER_COLS;
    return [cols.join(',')].concat(rows.map((r) => cols.map((c) => esc(r[c])).join(','))).join('\n');
  };

  HJ.parseCSV = function (text) {
    const rows = [];
    let row = [], cell = '', q = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (q) {
        if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
        else if (c === '"') q = false;
        else cell += c;
      } else if (c === '"') q = true;
      else if (c === ',') { row.push(cell); cell = ''; }
      else if (c === '\n' || c === '\r') {
        if (c === '\r' && text[i + 1] === '\n') i++;
        row.push(cell); cell = '';
        if (row.some((x) => x !== '')) rows.push(row);
        row = [];
      } else cell += c;
    }
    row.push(cell);
    if (row.some((x) => x !== '')) rows.push(row);
    if (!rows.length) return [];
    const head = rows[0].map((h) => h.trim());
    return rows.slice(1).map((r) => {
      const o = {};
      head.forEach((h, i) => (o[h] = (r[i] || '').replace(/^'(?=[=+\-@])/, '')));
      return o;
    });
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = HJ;
})(typeof globalThis !== 'undefined' ? globalThis : this);
