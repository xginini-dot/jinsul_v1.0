(() => {
  'use strict';
  const bands = ['18세 미만', '18~29세', '30대', '40대', '50대', '60대', '70세 이상', '연령 미상'];
  const iso = date => date.toISOString().slice(0, 10);
  function validDate(value) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value || ''))) return '';
    const date = new Date(value + 'T12:00:00Z');
    return Number.isFinite(date.getTime()) && iso(date) === value ? value : '';
  }
  function id(value) { return String(value ?? '').trim().replace(/\s+/g, '').replace(/\.0$/, ''); }
  const unknownRoom = '진료실 미지정';
  function normalizeRoom(value) {
    const name = String(value ?? '').normalize('NFKC').trim().replace(/\s+/g, ' ');
    if (/^(?:-|(?:진료실\s*)?(?:미지정|미상)?)$/.test(name)) return unknownRoom;
    const numbered = name.match(/^(?:진료실\s*)?(\d+)(?:\.0+)?(?:\s*진료실)?$/);
    return numbered ? `${numbered[1].replace(/^0+(?=\d)/, '')}진료실` : name;
  }
  function isInitial(event, includeNinety) {
    return event.kind === '초진' || includeNinety && event.kind === '90초진';
  }
  function ageBand(value) {
    if (value === null || value === undefined || String(value).trim() === '') return 7;
    const age = Number(value);
    if (!Number.isFinite(age) || age < 0 || age > 120) return 7;
    return age < 18 ? 0 : age < 30 ? 1 : age >= 70 ? 6 : Math.floor(age / 10) - 1;
  }
  function periodKey(date, mode) {
    if (mode === 'rangeDates') return date;
    if (mode === 'month') return date.slice(0, 7);
    const day = new Date(date + 'T12:00:00Z');
    day.setUTCDate(day.getUTCDate() - day.getUTCDay());
    return iso(day);
  }
  function periodRange(key, mode) {
    if (mode === 'range') return key;
    if (mode === 'month') {
      const [year, month] = key.split('-').map(Number);
      return {start: key + '-01', end: iso(new Date(Date.UTC(year, month, 0, 12)))};
    }
    const day = new Date(key + 'T12:00:00Z');
    day.setUTCDate(day.getUTCDate() + 6);
    return {start: key, end: iso(day)};
  }
  function normalize(data) {
    const inRange = date => date && (!data.startDate || date >= data.startDate) && (!data.endDate || date <= data.endDate);
    const events = (data.events || []).map(event => ({id: id(event.id), date: validDate(event.date), age: event.age, kind: event.kind || '초진', room: normalizeRoom(event.room)}))
      .filter(event => event.id && inRange(event.date));
    const visits = (data.visits || []).map(visit => ({id: id(visit.id), date: validDate(visit.date)}))
      .filter(visit => visit.id && inRange(visit.date));
    if (!data.estimateNinety || !window.JinsulIsarangRenewal) return {...data, events, visits};
    const candidates = events.filter(event => isInitial(event, true));
    const overrides = {};
    for (const event of candidates) {
      const key = event.id + '__' + event.date;
      if (event.kind === '90초진') overrides[key] = event.kind;
    }
    Object.assign(overrides, data.initialOverrides);
    const estimated = window.JinsulIsarangRenewal.estimateInitials({
      outpatientRecords: [...visits, ...candidates],
      allInitialEvents: candidates
    }, 30, overrides);
    const kinds = new Map(estimated.events.map(event => [event.id + '|' + event.date, event.finalClass]));
    return {...data, visits, events: candidates.map(event => ({
      ...event, kind: kinds.get(event.id + '|' + event.date) || '재진'
    }))};
  }
  function periods(data, mode) {
    return [...new Set([...data.events, ...data.visits].map(record => periodKey(record.date, mode)))].sort();
  }
  function buildModel(data, key, mode = 'week', includeNinety = false, room = '', excludeRecent = false) {
    const range = periodRange(key, mode);
    const start = data.startDate && data.startDate > range.start ? data.startDate : range.start;
    const end = data.endDate && data.endDate < range.end ? data.endDate : range.end;
    const cohortEnd = end;
    const cutoffDate = new Date(end + 'T12:00:00Z');
    cutoffDate.setUTCDate(cutoffDate.getUTCDate() - 7);
    const cutoff = excludeRecent ? iso(cutoffDate) : '';
    const patients = new Map();
    for (const event of data.events) {
      if (event.date < start || event.date > cohortEnd || (cutoff && event.date > cutoff) || !isInitial(event, includeNinety)) continue;
      const previous = patients.get(event.id);
      if (!previous || event.date < previous.date) patients.set(event.id, {...event});
      else if (event.date === previous.date) {
        if (ageBand(previous.age) === 7 && ageBand(event.age) !== 7) previous.age = event.age;
        if (previous.room === unknownRoom) previous.room = event.room;
      }
    }
    if (room) {
      for (const [person, patient] of patients) {
        if (patient.room !== room) patients.delete(person);
      }
    }
    const dates = new Map([...patients].map(([person]) => [person, new Set()]));
    for (const visit of data.visits) {
      const patient = patients.get(visit.id);
      if (patient && visit.date >= patient.date && visit.date >= start && visit.date <= end) dates.get(visit.id).add(visit.date);
    }
    const rows = bands.map(band => ({band, patients: 0, visits: data.hasVisits ? 0 : null, average: null, once: 0, twice: 0, three: 0, fourPlus: 0, distribution: Array(8).fill(0)}));
    let missingInitialDates = 0;
    for (const patient of patients.values()) {
      const row = rows[ageBand(patient.age)];
      row.patients++;
      if (!data.hasVisits) continue;
      const days = dates.get(patient.id);
      if (!days.has(patient.date)) missingInitialDates++;
      // The initial record itself is evidence of this visit, even if omitted from the total-visit export.
      days.add(patient.date);
      row.visits += days.size;
      row.distribution[Math.min(days.size, 8) - 1]++;
      row[days.size === 1 ? 'once' : days.size === 2 ? 'twice' : days.size === 3 ? 'three' : 'fourPlus']++;
    }
    const total = {band: '전체', patients: 0, visits: data.hasVisits ? 0 : null, average: null, once: 0, twice: 0, three: 0, fourPlus: 0, distribution: Array(8).fill(0)};
    for (const row of rows) {
      row.average = data.hasVisits && row.patients ? row.visits / row.patients : null;
      for (const field of ['patients', 'once', 'twice', 'three', 'fourPlus']) total[field] += row[field];
      if (data.hasVisits) total.visits += row.visits;
      row.distribution.forEach((count, index) => total.distribution[index] += count);
    }
    total.average = data.hasVisits && total.patients ? total.visits / total.patients : null;
    return {key, mode, includeNinety, room, start, end, cohortEnd, cutoff, range, rows, total, missingInitialDates, hasVisits: !!data.hasVisits};
  }
  function distributionColumns(row, expanded = false) {
    const counts = expanded ? row.distribution : [...row.distribution.slice(0, 4), row.distribution.slice(4).reduce((sum, count) => sum + count, 0)];
    return counts.map((count, index) => ({
      label: index === counts.length - 1 ? `${index + 1}회 이상` : `${index + 1}회`,
      count: row.visits === null ? null : count,
      rate: row.visits !== null && row.patients ? count / row.patients * 100 : null
    }));
  }
  function combined(row) {
    const count = row.distribution[0] + row.distribution[1];
    return {count: row.visits === null ? null : count, rate: row.visits !== null && row.patients ? count / row.patients * 100 : null};
  }
  const visibleRows = model => model.rows.filter((row, index) => index !== 7 || row.patients);
  function renderTable(current, expanded = false) {
    const headings = distributionColumns(current.total, expanded).map(column => column.label);
    const distributionCell = (value, combinedColumn = false) => `<td class="new-age-distribution${combinedColumn ? ' new-age-combined' : ''}"><strong>${value.rate === null ? current.hasVisits ? '해당 없음' : '—' : value.rate.toFixed(1) + '%'}</strong><small>${value.count === null ? '자료 없음' : number(value.count) + '명'}</small></td>`;
    const cells = row => `<td>${number(row.patients)}</td><td>${number(row.visits)}</td>${distributionColumns(row, expanded).map(column => distributionCell(column)).join('')}${distributionCell(combined(row), true)}<td>${row.average === null ? '—' : row.average.toFixed(2) + '회'}</td>`;
    const roomCaption = current.room ? ` · 초진 진료실 ${text(current.room === unknownRoom ? '미지정' : current.room)}` : '';
    return `<table${expanded ? ' class="new-age-expanded"' : ''}><caption>초진일 ${text(current.start)} ~ ${text(current.cohortEnd)} · 내원 집계 종료 ${text(current.end)}${current.cutoff ? " · 초진 " + text(current.cutoff) + "까지" : ""}${roomCaption}</caption><thead><tr><th scope="col">연령대</th><th scope="col">환자수<br>(명)</th><th scope="col">총 내원횟수<br>(회)</th>${headings.map(heading => `<th scope="col">${heading}</th>`).join('')}<th scope="col" class="new-age-combined">1·2회 합산</th><th scope="col">1인당 평균<br>내원횟수</th></tr></thead><tbody>${visibleRows(current).map(row => `<tr><th scope="row">${row.band}</th>${cells(row)}</tr>`).join('')}</tbody><tfoot><tr><th scope="row">전체</th>${cells(current.total)}</tr></tfoot></table>`;
  }
  function exportRows(current, expanded = false) {
    const columns = distributionColumns(current.total, expanded);
    const roundRate = value => value === null ? '' : Number(value.toFixed(1));
    return [
      ['연령대', '환자수', '총 내원횟수', ...columns.flatMap(column => [column.label + ' 비율(%)', column.label + ' 환자수']), '1·2회 합산 비율(%)', '1·2회 합산 환자수', '1인당 평균 내원횟수'],
      ...[...visibleRows(current), current.total].map(row => [row.band, row.patients, row.visits ?? '', ...distributionColumns(row, expanded).flatMap(column => [roundRate(column.rate), column.count ?? '']), roundRate(combined(row).rate), combined(row).count ?? '', row.average === null ? '' : Number(row.average.toFixed(2))])
    ];
  }
  function exportSheet(xlsx, model, expanded) {
    const headings = distributionColumns(model.total, expanded).map(column => column.label);
    const rows = [['연령대', '환자수', '총 내원횟수', ...headings, '1·2회 합산', '1인당 평균 내원횟수']];
    const merges = [];
    for (const row of [...visibleRows(model), model.total]) {
      const values = [...distributionColumns(row, expanded), combined(row)];
      for (const c of [0, 1, 2, rows[0].length - 1]) merges.push({s:{r:rows.length,c}, e:{r:rows.length+1,c}});
      rows.push([row.band, row.patients, row.visits, ...values.map(v => v.rate === null ? model.hasVisits ? '해당 없음' : '—' : Number(v.rate.toFixed(1)) / 100), row.average]);
      rows.push([null, null, null, ...values.map(v => v.count ?? '자료 없음')]);
    }
    const sheet = xlsx.utils.aoa_to_sheet(rows);
    sheet['!merges'] = merges;
    sheet['!cols'] = rows[0].map((_, index) => ({wch: index === rows[0].length - 1 ? 24 : 15}));
    for (let r = 1; r < rows.length; r++) {
      for (let c = 3; c < rows[0].length; c++) {
        const cell = sheet[xlsx.utils.encode_cell({r,c})];
        if (cell?.t === 'n') cell.z = c === rows[0].length - 1 ? '0.00"회"' : r % 2 ? '0.0%' : '#,##0"명"';
      }
    }
    return sheet;
  }
  window.JinsulNewPatientAge = {normalize, periods, buildModel, ageBand, periodRange, distributionColumns, renderTable, exportRows, exportSheet};
  let data = null, dialog, button, opener, selected = '', model;
  const get = key => document.getElementById(key);
  const text = value => String(value ?? '').replace(/[&<>"']/g, char => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[char]));
  const number = value => value === null ? '—' : Number(value).toLocaleString('ko-KR');
  function updateRoomOptions() {
    const select = get('newPatientAgeRoom');
    const previous = select.value;
    const rooms = [...new Set((data?.events || []).filter(event => isInitial(event, true)).map(event => event.room))];
    rooms.sort((a, b) => (a === unknownRoom) - (b === unknownRoom) || a.localeCompare(b, 'ko', {numeric: true}));
    select.replaceChildren(new Option('전체 진료실', ''), ...rooms.map(room => new Option(room, room)));
    select.value = rooms.includes(previous) ? previous : '';
    select.disabled = !rooms.length;
  }
  function fitReport() {
    if (!dialog?.open) return;
    const output = get('newPatientAgeOutput');
    const table = output.querySelector('table');
    if (!table) return;
    table.style.zoom = '1';
    const width = output.clientWidth;
    const minimumWidth = width < 700 ? get('newPatientAgeExpanded').checked ? 980 : 800 : width;
    table.style.width = Math.ceil(Math.max(width, minimumWidth)) + 'px';
    const styles = getComputedStyle(dialog);
    const otherHeight = [...dialog.children].filter(element => element !== output).reduce((sum, element) => {
      const style = getComputedStyle(element);
      return sum + element.getBoundingClientRect().height + (parseFloat(style.marginTop) || 0) + (parseFloat(style.marginBottom) || 0);
    }, 0);
    const viewportHeight = window.visualViewport?.height || window.innerHeight;
    const availableHeight = Math.max(80, viewportHeight - 26 - (parseFloat(styles.paddingTop) || 0) - (parseFloat(styles.paddingBottom) || 0) - otherHeight);
    const scale = Math.min(1, width / table.scrollWidth, availableHeight / table.getBoundingClientRect().height);
    table.style.zoom = String(scale);
    output.dataset.fitScale = String(scale);
  }
  window.newPatientAgePrepare = input => {
    data = input ? normalize(input) : null;
    selected = '';
    if (dialog) resetRange();
    if (button) button.disabled = !data;
    const inWeekly = get('newPatientAgeWeeklyBtn');
    if (inWeekly) inWeekly.disabled = !data;
    if (dialog) updateRoomOptions();
    if (dialog?.open) render();
  };
  function resetRange() {
    const dates = data ? periods(data, 'rangeDates') : [];
    const start = get('newPatientAgeStart');
    const end = get('newPatientAgeEnd');
    start.value = dates[0] || '';
    end.value = dates.at(-1) || '';
  }
  function render() {
    if (!data) {
      get('newPatientAgeOutput').innerHTML = '<p>자료를 다시 계산해 주세요.</p>';
      get('newPatientAgePeriod').replaceChildren();
      get('newPatientAgeSummary').textContent = '';
      get('newPatientAgeNote').textContent = '';
      get('newPatientAgeExport').disabled = true;
      model = null;
      return;
    }
    const mode = get('newPatientAgeMode').value;
    const custom = mode === 'range';
    get('newPatientAgeRange').hidden = !custom;
    get('newPatientAgePeriod').parentElement.hidden = custom;
    let key;
    if (custom) {
      const start = validDate(get('newPatientAgeStart').value);
      const end = validDate(get('newPatientAgeEnd').value);
      if (start && end && start <= end && (!data.startDate || end >= data.startDate) && (!data.endDate || start <= data.endDate)) key = {start, end};
    } else {
      const keys = periods(data, mode);
      if (!keys.includes(selected)) selected = keys.at(-1) || '';
      get('newPatientAgePeriod').innerHTML = keys.map(key => {
        const range = periodRange(key, mode);
        const label = mode === 'month' ? key.replace('-', '년 ') + '월' : range.start + ' ~ ' + range.end;
        return `<option value="${key}"${key === selected ? ' selected' : ''}>${label}</option>`;
      }).join('');
      key = selected;
    }
    get('newPatientAgeExport').disabled = !key;
    if (!key) {
      model = null;
      get('newPatientAgeOutput').innerHTML = custom ? '<p>업로드 조회기간과 겹치는 시작일과 종료일을 순서대로 선택해 주세요.</p>' : '<p>조회기간에 해당하는 초진·내원 자료가 없습니다.</p>';
      get('newPatientAgeSummary').textContent = '';
      get('newPatientAgeNote').textContent = '';
      return;
    }
    model = buildModel(data, key, mode, get('newPatientAgeScope').value === 'all', get('newPatientAgeRoom').value, get('newPatientAgeRecent').checked);
    const expanded = get('newPatientAgeExpanded').checked;
    dialog.dataset.expanded = String(expanded);
    get('newPatientAgeOutput').innerHTML = renderTable(model, expanded);
    get('newPatientAgeSummary').textContent = `초진 환자 ${number(model.total.patients)}명 · 총 내원 ${number(model.total.visits)}${model.hasVisits ? '회' : ''} · 1인당 평균 ${model.total.average === null ? '—' : model.total.average.toFixed(2) + '회'}`;
    const notes = [
      `집계기간 ${model.start} ~ ${model.end}. ${mode === 'range' ? '기간별은 선택한 시작일과 종료일을 포함' : mode === 'week' ? '주간은 일요일~토요일' : '월간은 매월 1일~말일'}이며, 업로드 조회기간과 겹치는 자료만 반영합니다.`,
      model.cutoff ? '집계 종료일보다 7일 이상 앞선 초진만 포함합니다. 주간 조회에서는 해당하는 초진이 없습니다.' : '',
      '해당 기간에 초진한 환자의 초진일 이후 같은 기간 내 내원만 계산합니다. 같은 환자의 같은 날짜는 진료실·처방·중복 파일 수와 관계없이 1회입니다. 초진 기록에서 읽은 연령을 사용하고, 연령이 없거나 유효하지 않으면 ‘연령 미상’에 포함합니다.',
      '진료실은 조회 조건에 맞는 가장 이른 초진 기록으로 정합니다. 초진 당일 기록에 진료실이 여러 곳이면 자료에서 먼저 확인된 진료실에 배정합니다. 이후 내원은 다른 진료실에 방문한 경우도 포함합니다.',
      `각 비율의 분모는 해당 연령대의 초진 환자수입니다. 비율 아래에 인원수를 표시하며, ‘1·2회 합산’은 1회 또는 2회 내원한 환자의 합계입니다. ${expanded ? '1~7회와 8회 이상' : '1~4회와 5회 이상'}으로 구분합니다.`,
      get('newPatientAgeScope').value === 'all' ? '초진 및 90초진을 포함합니다. 같은 기간에 초진 기록이 여러 번 있어도 환자수는 1명입니다.' : '신환(초진)만 포함하며, 90초진과 재진으로 분류된 기록은 대상에서 제외합니다.',
      data.classificationNote || '',
      model.hasVisits ? `초진일은 초진 기록을 근거로 1회 포함합니다.${model.missingInitialDates ? ` 총내원 자료에서 초진 당일이 확인되지 않은 환자 ${model.missingInitialDates}명은 초진일 1회를 추가했습니다.` : ''} 업로드하지 않은 날짜의 추가 내원은 계산할 수 없습니다.` : '총내원 파일이 없거나 내원일·환자 식별 열을 확인하지 못해 환자수만 표시합니다. 내원 횟수는 총내원 파일 업로드 후 조회하세요.'
    ].filter(Boolean);
    get('newPatientAgeNote').textContent = notes.join('\n');
    fitReport();
  }
  function open(event) {
    if (!data) return;
    opener = event.currentTarget;
    render();
    dialog.showModal();
    fitReport();
  }
  function exportResult() {
    if (!model || !window.XLSX) return;
    const expanded = get('newPatientAgeExpanded').checked;

    const workbook = window.XLSX.utils.book_new();
    window.XLSX.utils.book_append_sheet(workbook, exportSheet(window.XLSX, model, expanded), '신환_연령별_내원');
    window.XLSX.utils.book_append_sheet(workbook, window.XLSX.utils.aoa_to_sheet([['항목', '내용'], ['프로그램', data.sourceLabel], ['구분', get('newPatientAgeMode').selectedOptions[0].textContent], ['조회기간', model.start + ' ~ ' + model.end], ['초진 기준일', model.cutoff || '제한 없음'], ['초진 포함 기준', get('newPatientAgeScope').selectedOptions[0].textContent], ['초진 진료실', model.room || '전체 진료실'], ['계산 기준', get('newPatientAgeNote').textContent]]), '집계기준');
    const roomSuffix = model.room ? '_' + model.room.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').slice(0, 40) : '';
    window.XLSX.writeFile(workbook, `${data.sourceLabel}_신환연령별내원_${model.start}_${model.end}${roomSuffix}.xlsx`);
  }
  function init() {
    const anchor = get('weeklyOpenBtn') || get('downloadBtn');
    if (!anchor || get('newPatientAgeOpenBtn')) return;
    button = document.createElement('button');
    button.id = 'newPatientAgeOpenBtn';
    button.type = 'button';
    button.className = anchor.className;
    button.textContent = '📊 신환 연령별 내원';
    button.disabled = !data;
    button.addEventListener('click', open);
    anchor.insertAdjacentElement('afterend', button);
    const exportButton = get('weeklyExport');
    if (exportButton) {
      const secondary = button.cloneNode(true);
      secondary.id = 'newPatientAgeWeeklyBtn';
      secondary.addEventListener('click', open);
      exportButton.insertAdjacentElement('afterend', secondary);
    }
    dialog = document.createElement('dialog');
    dialog.id = 'newPatientAgeDialog';
    dialog.setAttribute('aria-labelledby', 'newPatientAgeTitle');
    dialog.innerHTML = `<header><div><h2 id="newPatientAgeTitle">기간별·주간·월간 신환 연령별 내원</h2><p>조회 조건에 해당하는 초진 환자의 집계 기간 내 내원 횟수</p></div><button type="button" id="newPatientAgeClose" aria-label="연령별 내원 창 닫기" autofocus>닫기</button></header><div class="new-age-controls"><label>조회 단위<select id="newPatientAgeMode"><option value="week">주간 (일~토)</option><option value="month">월간</option><option value="range">기간별</option></select></label><label>조회 기간<select id="newPatientAgePeriod"></select></label><div id="newPatientAgeRange" hidden><label>시작일<input id="newPatientAgeStart" type="date"></label><label>종료일<input id="newPatientAgeEnd" type="date"></label></div><label>초진 포함 기준<select id="newPatientAgeScope"><option value="new">신환(초진)만</option><option value="all">초진 전체 (90초진 포함)</option></select></label><label>초진 진료실<select id="newPatientAgeRoom"></select></label><button type="button" id="newPatientAgeExport">엑셀 다운로드</button></div><p id="newPatientAgeSummary" role="status" aria-live="polite"></p><div id="newPatientAgeOutput" tabindex="0" aria-label="연령별 내원 통계 표"></div><p id="newPatientAgeNote"></p>`;
    document.body.appendChild(dialog);
    updateRoomOptions();
    const method = document.createElement('details');
    method.id = 'newPatientAgeMethod';
    method.innerHTML = '<summary>집계 기준 · 안내</summary>';
    get('newPatientAgeNote').replaceWith(method);
    const note = document.createElement('p');
    note.id = 'newPatientAgeNote';
    method.appendChild(note);
    get('newPatientAgeSummary').insertAdjacentHTML('beforebegin', '<div class="new-age-distribution-controls"><label><input type="checkbox" id="newPatientAgeExpanded">1~8회 상세보기 (8회 이상)</label><label><input type="checkbox" id="newPatientAgeRecent">종료일 7일 전 초진까지만</label><span>기본: 1~4회 · 5회 이상</span></div>');
    get('newPatientAgeOutput').insertAdjacentHTML('beforebegin', '<p class="new-age-scroll-hint">표를 좌우로 밀면 평균과 내원 횟수별 환자수를 볼 수 있습니다.</p>');
    get('newPatientAgeClose').addEventListener('click', () => dialog.close());
    dialog.addEventListener('close', () => opener?.focus());
    get('newPatientAgeMode').addEventListener('change', () => {selected = ''; render();});
    get('newPatientAgePeriod').addEventListener('change', event => {selected = event.target.value; render();});
    resetRange();
    get('newPatientAgeStart').addEventListener('change', render);
    get('newPatientAgeEnd').addEventListener('change', render);
    get('newPatientAgeScope').addEventListener('change', render);
    get('newPatientAgeRoom').addEventListener('change', render);
    get('newPatientAgeRecent').addEventListener('change', render);
    get('newPatientAgeExpanded').addEventListener('change', render);
    get('newPatientAgeExport').addEventListener('click', exportResult);
    for (const inputId of ['fileInput', 'clinicFiles', 'bFile', 'vFile', 'outpatientFiles', 'injectionFiles', 'carmFiles']) {
      get(inputId)?.addEventListener('change', () => window.newPatientAgePrepare(null));
    }
    get('clearBtn')?.addEventListener('click', () => window.newPatientAgePrepare(null));
    window.addEventListener('resize', fitReport);
    window.visualViewport?.addEventListener('resize', fitReport);
    document.fonts?.ready.then(fitReport);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
