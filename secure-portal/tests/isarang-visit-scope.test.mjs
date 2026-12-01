import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';

const spreadsheet = vm.createContext({window: {}});
vm.runInContext(await readFile(new URL('../../xlsx.full.min.js', import.meta.url), 'utf8'), spreadsheet);
const XLSX = spreadsheet.window.XLSX;
const html = await readFile(new URL('../../ysarang-visit.html', import.meta.url), 'utf8');
const renewal = await readFile(new URL('../public/isarang-renewal.js', import.meta.url), 'utf8');
const script = html.match(/<script>\s*let visitRows[\s\S]*?<\/script>/)[0].slice(8, -9);

function workbookFile(name, rows) {
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(rows), '자료');
  const bytes = XLSX.write(workbook, {type: 'array', bookType: 'xlsx'});
  return {name, arrayBuffer: async () => bytes};
}

test('the visit route checkbox restores the original totals and excludes one estimated patient-day from all outputs', async () => {
  assert.match(html, /<input id="initialScope" type="checkbox"\/>/);
  const controls = new Map();
  const get = id => {
    if (!controls.has(id)) controls.set(id, {
      value: '', files: [], checked: false, disabled: false, style: {}, tHead: {}, tBodies: [{}],
      listeners: {}, addEventListener(event, listener) {this.listeners[event] = listener;},
      closest: () => ({classList: {add() {}}})
    });
    return controls.get(id);
  };
  let exported, csv;
  const anchor = {click() {}};
  const context = vm.createContext({
    window: {},
    document: {getElementById: get, createElement: () => anchor},
    XLSX: {...XLSX, writeFile(workbook, name) {exported = {workbook, name};}},
    Blob,
    URL: {createObjectURL(blob) {csv = blob; return 'blob:local';}, revokeObjectURL() {}}
  });
  vm.runInContext(renewal, context);
  vm.runInContext(script, context);

  const date = '2026-11-19';
  const header = ['차트번호', '수진자명', '초/재진구분', '급여총액', '비급여', '수납액'];
  get('visitFiles').files = [
    workbookFile('외래_2026-11-19.xlsx', [
      header, ['10000', '신환1', '초진', 100, 20, 90],
      ['9940', '제외1', '초진', 400, 50, 400],
      ['9940.0', '제외2', '초진', 40, 5, 40],
      ['9941', '신환2', '초진', 200, 30, 175],
      ['A01', '신환3', '초진', 60, 40, 55]
    ]),
    workbookFile('외래_2026-11-20.xlsx', [header, ['10000', '신환1', '재진', 300, 0, 100]])
  ];
  get('routeFiles').files = [workbookFile('11월 내원경로.xlsx', [
    ['차트번호', '내원일', '그룹구분'],
    ['9940', date, '간판'], ['9940.0', date, '간판'],
    ['10000', date, '인터넷'], ['9941', date, '인터넷']
  ])];
  await get('runBtn').listeners.click();
  const table = id => get(id).tBodies[0].innerHTML;
  assert.match(table('overviewTable'), /5명/);
  assert.match(table('summaryTable'), /총 5명 · 945원/);
  assert.match(table('detailTable'), /제외1/);
  get('xlsxBtn').listeners.click();
  assert.equal(exported.name, '의사랑_내원경로_일자별_통계.xlsx');

  get('dateFilter').value = date;
  get('groupFilter').value = '간판';
  get('initialScope').checked = true;
  get('initialScope').listeners.change();
  assert.equal(get('dateFilter').value, date);
  assert.equal(get('groupFilter').value, '');
  assert.match(table('overviewTable'), /3명/);
  assert.match(table('summaryTable'), /총 3명 · 450원/);
  assert.match(table('detailTable'), /9941/);
  assert.match(table('detailTable'), /A01/);
  assert.doesNotMatch(table('detailTable'), /9940/);

  get('xlsxBtn').listeners.click();
  const {workbook, name} = exported;
  assert.equal(name, '의사랑_내원경로_일자별_통계_90일초진제외.xlsx');
  const summary = XLSX.utils.sheet_to_json(workbook.Sheets['일자별그룹요약']);
  assert.equal(summary.reduce((sum, row) => sum + row.수납액, 0), 320);
  const charts = Array.from(XLSX.utils.sheet_to_json(workbook.Sheets['초진상세']), row => row.차트번호).sort();
  assert.deepEqual(charts, ['10000', '9941', 'A01']);
  get('csvBtn').listeners.click();
  assert.match(anchor.download, /_90일초진제외\.csv$/);
  assert.doesNotMatch(await csv.text(), /간판/);

  get('initialScope').checked = false;
  get('initialScope').listeners.change();
  assert.match(table('summaryTable'), /총 5명 · 945원/);
});
