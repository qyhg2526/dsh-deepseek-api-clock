const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const packageJson = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const source = fs.readFileSync(path.join(root, 'client.js'), 'utf8');

function loadClient(overrides = {}) {
  let registration;
  const sandbox = {
    window: { __ModuleLoader__: { load(def) { registration = def; } } },
    Date, Math, Set, Map, Array, Object, String, Number, RegExp, Promise, Error, JSON, console,
    setTimeout, clearTimeout, setInterval, clearInterval,
    document: overrides.document || { body: {} },
    localStorage: overrides.localStorage,
    AbortController: overrides.AbortController,
  };
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox, { filename: 'client.js' });
  assert.ok(registration, 'client module registers with the loader');
  const fakeReact = {
    createElement() {},
    useId() { return ':r0:'; },
    useRef(value) { return { current: value ?? null }; },
    useState(initial) { return [initial, () => {}]; },
    useEffect() {},
    useSyncExternalStore(subscribe, getSnapshot) { return getSnapshot(); },
    ...(overrides.react || {}),
  };
  const fakeReactDom = { createPortal(node, container) { return { __portal: true, node, container }; } };
  const mod = registration.factory(id => {
    if (id === 'react') return fakeReact;
    if (id === 'react-dom') return fakeReactDom;
    throw new Error(`unexpected require ${id}`);
  });
  return { registration, mod, testApi: mod.__test };
}

const client = loadClient();
const { registration, mod, testApi } = client;
const {
  getApiPeriod, countdownParts, formatBeijingDateTime, parseHolidayPayload, holidayYearInfo,
  describeHoliday, getHolidayDataSummary, refreshHolidays, readHolidayCache, pendingHolidayYears,
  HOLIDAY_CACHE_KEY, HOLIDAY_TTL_MS, HOLIDAY_UNPUBLISHED_TTL_MS, HOLIDAY_RETRY_MS,
  HOLIDAY_DATA_URLS, BUNDLED_HOLIDAY_RANGES, BUNDLED_COVERAGE_LABEL, bundledHolidayYears,
} = testApi;

const at = iso => Date.parse(iso);
const plain = value => JSON.parse(JSON.stringify(value));

function makeTranslator(api, locale) {
  return (key, params = {}) => {
    const template = api.MESSAGES[locale][key];
    if (typeof template !== 'string') throw new Error(`missing translation ${locale}:${key}`);
    return template.replace(/\{(\w+)\}/g, (_, name) => String(params[name]));
  };
}

function makeLocalStorage() {
  const store = new Map();
  return {
    store,
    getItem(key) { return store.has(key) ? store.get(key) : null; },
    setItem(key, value) { store.set(key, String(value)); },
    removeItem(key) { store.delete(key); },
  };
}

function makeDocumentStub() {
  const listeners = new Map();
  return {
    body: { __body: true },
    visibilityState: 'visible',
    addEventListener(type, listener) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(listener);
    },
    removeEventListener(type, listener) {
      listeners.get(type)?.delete(listener);
    },
    listenerCount(type) { return listeners.get(type)?.size ?? 0; },
  };
}

const valid2027 = {
  year: 2027,
  days: [
    { name: '元旦', date: '2027-01-01', isOffDay: true },
    { name: '元旦', date: '2027-01-02', isOffDay: true },
    { name: '元旦', date: '2027-01-03', isOffDay: true },
    { name: '春节', date: '2027-01-31', isOffDay: false },
    { name: '春节', date: '2027-02-05', isOffDay: true },
    { name: '清明节', date: '2027-04-03', isOffDay: true },
    { name: '劳动节', date: '2027-05-01', isOffDay: true },
    { name: '端午节', date: '2027-06-09', isOffDay: true },
    { name: '中秋节', date: '2027-09-15', isOffDay: true },
    { name: '国庆节', date: '2027-10-01', isOffDay: true },
  ],
};
const valid2028Empty = { year: 2028, papers: [], days: [] };

test.afterEach(() => {
  testApi.resetHolidayState();
});

test('manifest, bundle patch, locale files, icon, and release files are complete', () => {
  assert.equal(packageJson.name, 'dsh-deepseek-api-clock');
  assert.equal(packageJson.version, '1.1.0');
  assert.equal(registration.id, packageJson.name);
  assert.equal(packageJson.dsh.bundle.patch, './cordis.patch.yml');
  assert.equal(packageJson.dsh.client.platform, 'web');
  assert.equal(packageJson.engines.dsh, '^0.4.0-rc.2');
  assert.match(fs.readFileSync(path.join(root, 'cordis.patch.yml'), 'utf8'), /id: deepseek-api-clock/);
  assert.match(fs.readFileSync(path.join(root, 'cordis.patch.yml'), 'utf8'), /name: dsh-deepseek-api-clock/);
  for (const locale of ['zh', 'en']) {
    const messages = JSON.parse(fs.readFileSync(path.join(root, 'locale', `${locale}.json`), 'utf8'));
    assert.ok(messages.meta.title.length > 3);
    assert.ok(messages.meta.description.length > 20);
    const keys = Object.keys(testApi.MESSAGES[locale]);
    assert.ok(keys.length > 20);
    for (const key of keys) assert.equal(typeof testApi.MESSAGES[locale][key], 'string');
  }
  assert.deepEqual(Object.keys(testApi.MESSAGES.zh).sort(), Object.keys(testApi.MESSAGES.en).sort());
  const icon = fs.readFileSync(path.join(root, 'icon.svg'), 'utf8');
  assert.match(icon, /width="36" height="36" viewBox="0 0 36 36"/);
  assert.doesNotMatch(icon, /<script|<image|<foreignObject|<text|<style/);
  for (const file of [
    'index.js', 'client.js', 'cordis.patch.yml', 'icon.svg', 'locale/zh.json', 'locale/en.json',
    'LICENSE', 'README.md', 'screenshots.json', 'assets/screenshot-1.png', 'assets/icon-180.png',
  ]) {
    assert.ok(fs.existsSync(path.join(root, file)), `${file} exists`);
  }
  const screenshots = JSON.parse(fs.readFileSync(path.join(root, 'screenshots.json'), 'utf8'));
  assert.deepEqual(screenshots, ['assets/screenshot-1.png', 'assets/screenshot-2.png']);
  assert.ok(fs.statSync(path.join(root, 'assets/screenshot-1.png')).size > 5000);
  assert.ok(fs.statSync(path.join(root, 'assets/screenshot-2.png')).size > 5000);
});

test('bundled fallback contains every official 2026 and 2027 holiday date', () => {
  const years = [...bundledHolidayYears.keys()].sort();
  assert.deepEqual(plain(years), [2026, 2027]);
  assert.equal(Object.keys(BUNDLED_HOLIDAY_RANGES).length, 2);
  assert.equal(BUNDLED_COVERAGE_LABEL, '2026–2027');
  assert.equal(bundledHolidayYears.get(2026).size, 33);
  assert.equal(bundledHolidayYears.get(2027).size, 29);
  const days2026 = bundledHolidayYears.get(2026);
  const days2027 = bundledHolidayYears.get(2027);
  assert.equal(days2026.get('2026-02-15'), 'springFestival');
  assert.equal(days2026.get('2026-10-07'), 'nationalDay');
  assert.equal(days2027.get('2027-02-13'), 'springFestival');
  assert.equal(days2027.get('2027-10-07'), 'nationalDay');
  assert.equal(days2026.has('2026-02-14'), false, 'adjusted working Saturday is not a holiday');
  assert.equal(days2026.has('2026-10-10'), false, 'adjusted working Saturday is not a holiday');
  assert.equal(days2027.has('2027-02-14'), false);
});

test('parseHolidayPayload keeps official days off and maps or preserves holiday names', () => {
  const parsed = parseHolidayPayload(2027, valid2027);
  assert.equal(parsed.days.size, 9, 'the adjusted working day is ignored');
  assert.equal(parsed.days.get('2027-01-01'), 'newYear');
  assert.equal(parsed.days.get('2027-02-05'), 'springFestival');
  assert.equal(parsed.days.get('2027-06-09'), 'dragonBoat');
  assert.equal(parsed.days.has('2027-01-31'), false, 'isOffDay:false entries are ignored');

  const custom = parseHolidayPayload(2027, { year: 2027, days: [{ name: '公司假日', date: '2027-03-10', isOffDay: true }] });
  assert.equal(custom.days.get('2027-03-10'), '公司假日');

  const empty = parseHolidayPayload(2028, valid2028Empty);
  assert.equal(empty.days.size, 0);

  // holiday-cn files are indexed by notice year, so a December date can sit
  // in the following year's file; parsing must accept that previous-year date.
  const crossYear = parseHolidayPayload(2028, {
    year: 2028,
    days: [
      { name: '元旦', date: '2027-12-31', isOffDay: true },
      { name: '元旦', date: '2028-01-01', isOffDay: true },
    ],
  });
  assert.equal(crossYear.days.get('2027-12-31'), 'newYear');
  assert.equal(crossYear.days.get('2028-01-01'), 'newYear');

  assert.throws(() => parseHolidayPayload(2027, null), /not an object/);
  assert.throws(() => parseHolidayPayload(2027, { year: 2028, days: [] }), /year mismatch/);
  assert.throws(() => parseHolidayPayload(2027, { year: 2027, days: 'x' }), /days are invalid/);
  assert.throws(() => parseHolidayPayload(2027, { year: 2027, days: [{ date: '2027-02-30', name: 'x', isOffDay: true }] }), /date is invalid/);
  assert.throws(() => parseHolidayPayload(2027, { year: 2027, days: [{ date: '2024-02-05', name: 'x', isOffDay: true }] }), /date is invalid/);
  assert.throws(() => parseHolidayPayload(2027, { year: 2027, days: [{ date: '2027-02-05', name: 'x', isOffDay: 'yes' }] }), /isOffDay is invalid/);
  assert.throws(() => parseHolidayPayload(2027, { year: 2027, days: [{ date: '2027-02-05', name: ' ', isOffDay: true }] }), /name is invalid/);
  assert.throws(() => parseHolidayPayload(2027, { year: 2027, days: Array.from({ length: 61 }, () => ({ date: '2027-01-01', name: 'x', isOffDay: true })) }), /days are invalid/);
});

test('normal weekday: peak, midday off-peak, afternoon peak, evening off-peak', () => {
  const morning = getApiPeriod(at('2026-12-31T01:30:00Z'));
  assert.equal(morning.phase, 'peak');
  assert.equal(morning.nextAt, at('2026-12-31T04:00:00Z'));
  assert.equal(morning.remainingSec, 9000);
  assert.equal(morning.covered, true);
  assert.deepEqual(plain(morning.uncoveredYears), []);

  const midday = getApiPeriod(at('2026-12-31T04:00:00Z'));
  assert.equal(midday.phase, 'offpeak');
  assert.equal(midday.nextAt, at('2026-12-31T06:00:00Z'));
  assert.equal(midday.remainingSec, 7200);

  const afternoon = getApiPeriod(at('2026-12-31T06:00:00Z'));
  assert.equal(afternoon.phase, 'peak');
  assert.equal(afternoon.nextAt, at('2026-12-31T10:00:00Z'));
  assert.equal(afternoon.remainingSec, 14400);

  const evening = getApiPeriod(at('2026-12-31T10:00:00Z'));
  assert.equal(evening.phase, 'offpeak');
  // 2027-01-01 is a Friday holiday; Jan 2-3 are the weekend; next peak is Monday.
  assert.equal(evening.nextAt, at('2027-01-04T01:00:00Z'));
  assert.equal(evening.remainingSec, 313200);
  assert.equal(evening.covered, true);
});

test('evening countdown parts match the December 31, 2026 case', () => {
  const info = getApiPeriod(at('2026-12-31T10:44:41Z'));
  assert.equal(info.phase, 'offpeak');
  const parts = countdownParts(info.remainingSec);
  assert.equal(parts.days, 3);
  assert.equal(parts.clock, '14:15:19');
  assert.equal(formatBeijingDateTime(info.nextAt), '2027-01-04 09:00');
});

test('countdown crosses one-second boundaries and peak transitions cleanly', () => {
  const beforePeak = getApiPeriod(at('2027-01-04T00:59:59Z'));
  assert.equal(beforePeak.phase, 'offpeak');
  assert.equal(beforePeak.nextAt, at('2027-01-04T01:00:00Z'));
  assert.equal(beforePeak.remainingSec, 1);
  const atPeak = getApiPeriod(at('2027-01-04T01:00:00Z'));
  assert.equal(atPeak.phase, 'peak');
  assert.equal(atPeak.nextAt, at('2027-01-04T04:00:00Z'));
  assert.equal(atPeak.remainingSec, 10800);
  const beforeBreak = getApiPeriod(at('2027-01-04T03:59:59Z'));
  assert.equal(beforeBreak.phase, 'peak');
  assert.equal(beforeBreak.remainingSec, 1);
  const atBreak = getApiPeriod(at('2027-01-04T04:00:00Z'));
  assert.equal(atBreak.phase, 'offpeak');
  assert.equal(atBreak.nextAt, at('2027-01-04T06:00:00Z'));
});

test('weekends are always off-peak, including adjusted working weekends', () => {
  const saturday = getApiPeriod(at('2026-12-26T02:00:00Z'));
  assert.equal(saturday.phase, 'offpeak');
  assert.equal(saturday.nextAt, at('2026-12-28T01:00:00Z'));

  const adjustedSaturday = getApiPeriod(at('2026-10-10T02:00:00Z'));
  assert.equal(adjustedSaturday.phase, 'offpeak');
  assert.equal(adjustedSaturday.nextAt, at('2026-10-12T01:00:00Z'));

  const sunday = getApiPeriod(at('2027-01-03T02:00:00Z'));
  assert.equal(sunday.phase, 'offpeak');
  assert.equal(sunday.todayHoliday, 'newYear');
  assert.equal(sunday.nextAt, at('2027-01-04T01:00:00Z'));
});

test('bundled Chinese public holidays stay off-peak for the full day', () => {
  const nationalDay = getApiPeriod(at('2026-10-01T02:00:00Z'));
  assert.equal(nationalDay.phase, 'offpeak');
  assert.equal(nationalDay.todayHoliday, 'nationalDay');
  assert.equal(nationalDay.nextAt, at('2026-10-08T01:00:00Z'));

  const afterHoliday = getApiPeriod(at('2026-10-08T02:00:00Z'));
  assert.equal(afterHoliday.phase, 'peak');
  assert.equal(afterHoliday.nextAt, at('2026-10-08T04:00:00Z'));

  const springFestival = getApiPeriod(at('2027-02-08T02:00:00Z'));
  assert.equal(springFestival.phase, 'offpeak');
  assert.equal(springFestival.todayHoliday, 'springFestival');
  assert.equal(springFestival.nextAt, at('2027-02-15T01:00:00Z'), 'Feb 14 is an adjusted Sunday working day, but remains off-peak');

  const dragonBoat = getApiPeriod(at('2027-06-09T02:00:00Z'));
  assert.equal(dragonBoat.phase, 'offpeak');
  assert.equal(dragonBoat.todayHoliday, 'dragonBoat');
  assert.equal(dragonBoat.nextAt, at('2027-06-10T01:00:00Z'));
});

test('holiday status follows the Beijing date around UTC midnight', () => {
  const beijingNewYear = getApiPeriod(at('2026-12-31T16:30:00Z'));
  assert.equal(beijingNewYear.phase, 'offpeak');
  assert.equal(beijingNewYear.todayHoliday, 'newYear');
  assert.equal(beijingNewYear.nextAt, at('2027-01-04T01:00:00Z'));
  assert.equal(beijingNewYear.covered, true);
});

test('online data fully overrides bundled days and accepts new holiday names', () => {
  testApi.seedOnlineHolidayYear(2027, { '2027-03-10': '公司假日' });

  // 2027-02-08 is a bundled Spring Festival day, but online data is authoritative.
  const removedHoliday = getApiPeriod(at('2027-02-08T02:00:00Z'));
  assert.equal(removedHoliday.phase, 'peak');
  assert.equal(removedHoliday.todayHoliday, null);

  const customHoliday = getApiPeriod(at('2027-03-10T02:00:00Z'));
  assert.equal(customHoliday.phase, 'offpeak');
  assert.equal(customHoliday.todayHoliday, '公司假日');
  assert.equal(customHoliday.nextAt, at('2027-03-11T01:00:00Z'));

  const zh = makeTranslator(testApi, 'zh');
  const en = makeTranslator(testApi, 'en');
  assert.equal(describeHoliday(zh, 'newYear'), '元旦');
  assert.equal(describeHoliday(zh, '公司假日'), '公司假日');
  assert.equal(describeHoliday(en, 'springFestival'), 'Spring Festival');
  assert.equal(describeHoliday(en, '公司假日'), '公司假日');
});

test('a December holiday from the next year file is merged into the previous year', async () => {
  const storage = makeLocalStorage();
  const fresh = loadClient({ localStorage: storage });
  const api = fresh.testApi;
  const payload2028 = {
    year: 2028,
    days: [
      { name: '元旦', date: '2027-12-31', isOffDay: true },
      { name: '元旦', date: '2028-01-01', isOffDay: true },
    ],
  };
  api.setHolidayFetcher(async url => {
    const year = Number(/[/](\d{4})\.json$/.exec(url)[1]);
    return { ok: true, json: async () => (year === 2027 ? valid2027 : payload2028) };
  });
  const now = at('2027-12-31T03:00:00Z'); // Friday, Beijing 11:00
  assert.equal(await api.refreshHolidays(now, { force: true }), true);

  const info2027 = api.holidayYearInfo(2027);
  assert.equal(info2027.source, 'online');
  assert.equal(info2027.days.get('2027-12-31'), 'newYear', 'December date came from the 2028 file');
  assert.equal(info2027.days.size, 10, '9 holidays from 2027 plus the December date from 2028');
  assert.equal(api.holidayYearInfo(2028).days.get('2028-01-01'), 'newYear');

  const period = api.getApiPeriod(now);
  assert.equal(period.phase, 'offpeak');
  assert.equal(period.todayHoliday, 'newYear');
  assert.equal(period.covered, true);

  // The cache stores raw files so the previous-year date survives a reload.
  const cached = JSON.parse(storage.store.get(HOLIDAY_CACHE_KEY));
  assert.equal(cached.files['2028'].days.length, 2);
  const second = loadClient({ localStorage: storage });
  second.testApi.readHolidayCache();
  assert.equal(second.testApi.holidayYearInfo(2027).days.get('2027-12-31'), 'newYear');
  assert.equal(second.testApi.holidayYearInfo(2027).days.size, 10);
});

test('years without usable holiday data are flagged instead of silently assumed', () => {
  // Current real time is 2027, so only 2027 is bundled; 2028 and 2025 are unknown.
  const beforeCoverage = getApiPeriod(at('2025-12-31T02:00:00Z'));
  assert.equal(beforeCoverage.phase, 'peak');
  assert.deepEqual(plain(beforeCoverage.missingYears), [2025]);
  assert.deepEqual(plain(beforeCoverage.unpublishedYears), []);
  assert.equal(beforeCoverage.covered, false);

  const missing2028 = getApiPeriod(at('2028-01-03T02:00:00Z'));
  assert.equal(missing2028.phase, 'peak');
  assert.equal(missing2028.nextAt, at('2028-01-03T04:00:00Z'));
  assert.deepEqual(plain(missing2028.missingYears), [2028]);
  assert.equal(missing2028.covered, false);
  assert.equal(holidayYearInfo(2028).source, 'missing');

  // A successfully fetched but empty year means the official schedule is not out yet.
  testApi.seedOnlineHolidayYear(2028, {});
  assert.equal(holidayYearInfo(2028).source, 'unpublished');
  const unpublished2028 = getApiPeriod(at('2028-01-03T02:00:00Z'));
  assert.equal(unpublished2028.phase, 'peak');
  assert.deepEqual(plain(unpublished2028.unpublishedYears), [2028]);
  assert.deepEqual(plain(unpublished2028.missingYears), []);
  assert.equal(unpublished2028.covered, false);

  // Once that year is published, it is used immediately.
  testApi.seedOnlineHolidayYear(2028, { '2028-01-03': 'newYear' });
  const published2028 = getApiPeriod(at('2028-01-03T02:00:00Z'));
  assert.equal(published2028.phase, 'offpeak');
  assert.equal(published2028.todayHoliday, 'newYear');
  assert.equal(published2028.nextAt, at('2028-01-04T01:00:00Z'));
  assert.equal(published2028.covered, true);
});

test('countdown and Beijing-time formatting helpers', () => {
  assert.deepEqual(plain(countdownParts(313200)), { days: 3, hours: 15, minutes: 0, seconds: 0, clock: '15:00:00' });
  assert.deepEqual(plain(countdownParts(90061)), { days: 1, hours: 1, minutes: 1, seconds: 1, clock: '01:01:01' });
  assert.equal(countdownParts(59).clock, '00:00:59');
  assert.equal(countdownParts(-5).clock, '00:00:00');
  assert.equal(formatBeijingDateTime(at('2027-01-04T01:00:00Z')), '2027-01-04 09:00');
  assert.equal(formatBeijingDateTime(at('2026-12-31T16:30:00Z')), '2027-01-01 00:30');
});

test('online refresh fetches current and next year, falls back across hosts, and caches', async () => {
  const storage = makeLocalStorage();
  const fresh = loadClient({ localStorage: storage });
  const api = fresh.testApi;
  const calls = [];
  const payloadByYear = { 2027: valid2027, 2028: valid2028Empty };
  api.setHolidayFetcher(async (url, init) => {
    calls.push({ url, init });
    const year = Number(/[/](\d{4})\.json$/.exec(url)?.[1]);
    if (url.includes('cdn.jsdelivr.net') && year === 2028) return { ok: false, status: 404, json: async () => ({}) };
    if (url.startsWith('https://cdn.jsdelivr.net/') || url.startsWith('https://raw.githubusercontent.com/')) {
      return { ok: true, status: 200, json: async () => payloadByYear[year] };
    }
    throw new Error(`unexpected URL ${url}`);
  });

  const now = at('2027-01-02T03:00:00Z');
  const success = await api.refreshHolidays(now, { force: true });
  assert.equal(success, true);
  assert.equal(getApiPeriod(at('2027-02-05T02:00:00Z')).covered, true, '2027 online data is applied');

  const urls = calls.map(call => call.url);
  assert.ok(urls.includes(HOLIDAY_DATA_URLS[0](2027)));
  assert.ok(calls.every(call => call.init.cache === 'no-store'));
  const yearFromUrl = urls.map(url => /[/](\d{4})\.json$/.exec(url)[1]).sort();
  assert.deepEqual(plain(yearFromUrl), ['2027', '2028', '2028'], '2027 succeeded on the first host; 2028 tried both');
  assert.ok(urls.indexOf(HOLIDAY_DATA_URLS[0](2028)) < urls.indexOf(HOLIDAY_DATA_URLS[1](2028)));
  assert.ok(urls.every(url => /NateScarlet\/holiday-cn/.test(url)), 'only the public holiday dataset is requested');

  const info2027 = api.holidayYearInfo(2027);
  assert.equal(info2027.source, 'online');
  assert.equal(info2027.days.get('2027-02-05'), 'springFestival');
  assert.equal(info2027.days.has('2027-01-31'), false);
  assert.equal(info2027.days.size, 9);

  const info2028 = api.holidayYearInfo(2028);
  assert.equal(info2028.source, 'unpublished');
  assert.equal(info2028.days.size, 0);

  const summary = api.getHolidayDataSummary(now);
  assert.equal(summary.onlineCount, 2);
  assert.equal(summary.loading, false);
  assert.equal(summary.failed, false);
  assert.equal(typeof summary.latestFetchedAt, 'number');

  const cached = JSON.parse(storage.store.get(HOLIDAY_CACHE_KEY));
  assert.equal(cached.v, 1);
  assert.equal(cached.files['2027'].days.length, 9);
  assert.deepEqual(plain(cached.files['2028'].days), []);

  // A fresh client hydrates from localStorage and uses the cached online data.
  const second = loadClient({ localStorage: storage });
  second.testApi.resetHolidayState();
  second.testApi.readHolidayCache();
  assert.equal(second.testApi.holidayYearInfo(2027).source, 'online');
  assert.equal(second.testApi.holidayYearInfo(2027).days.get('2027-01-01'), 'newYear');
  assert.equal(second.testApi.holidayYearInfo(2028).source, 'unpublished');

  // TTL: a successful year is fresh for a day; an unpublished year refreshes after 6 hours.
  assert.equal(api.holidayYearIsStale(2027, now + HOLIDAY_TTL_MS - 1000), false);
  assert.equal(api.holidayYearIsStale(2027, now + HOLIDAY_TTL_MS + 1000), true);
  assert.equal(api.holidayYearIsStale(2028, now + HOLIDAY_UNPUBLISHED_TTL_MS - 1000), false);
  assert.equal(api.holidayYearIsStale(2028, now + HOLIDAY_UNPUBLISHED_TTL_MS + 1000), true);
});

test('failed online refresh keeps bundled data and backs off before retrying', async () => {
  const fresh = loadClient({ localStorage: makeLocalStorage() });
  const api = fresh.testApi;
  let attempts = 0;
  api.setHolidayFetcher(async () => {
    attempts += 1;
    throw new Error('offline');
  });

  const now = at('2027-01-02T03:00:00Z');
  assert.deepEqual(plain(api.pendingHolidayYears(now)), [2027, 2028]);
  const success = await api.refreshHolidays(now, { force: true });
  assert.equal(success, false);
  assert.equal(attempts, 4, 'two years, two hosts each');
  assert.equal(api.holidayYearInfo(2027).source, 'bundled');
  const summary = api.getHolidayDataSummary(now);
  assert.equal(summary.failed, true);
  assert.equal(summary.loading, false);
  assert.equal(summary.onlineCount, 0);
  assert.equal(api.getApiPeriod(at('2027-02-05T02:00:00Z')).phase, 'offpeak', 'bundled holiday still applies');
  assert.equal(api.failedHolidayYears.size, 2);

  // Backoff suppresses immediate retries; after the retry window it becomes pending again.
  const failedAt = api.failedHolidayYears.get(2027);
  assert.equal(api.holidayYearIsStale(2027, failedAt + HOLIDAY_RETRY_MS - 1000), false);
  assert.equal(api.holidayYearIsStale(2027, failedAt + HOLIDAY_RETRY_MS + 1000), true);

  // Disposing the store state does not leave a throwing interval behind.
  api.resetHolidayState();
});

test('corrupt or stale cache entries are ignored without breaking the fallback', () => {
  const storage = makeLocalStorage();
  storage.setItem(HOLIDAY_CACHE_KEY, '{not json');
  const fresh = loadClient({ localStorage: storage });
  const api = fresh.testApi;
  api.readHolidayCache();
  assert.equal(api.holidayYearInfo(2027).source, 'bundled');

  storage.setItem(HOLIDAY_CACHE_KEY, JSON.stringify({ v: 1, files: { 2027: { fetchedAt: 'x', days: [] } } }));
  api.readHolidayCache();
  assert.equal(api.holidayYearInfo(2027).source, 'bundled');

  storage.setItem(HOLIDAY_CACHE_KEY, JSON.stringify({
    v: 1,
    files: { 2027: { fetchedAt: Date.now(), days: [{ date: '2027-02-05', name: '' }] } },
  }));
  api.readHolidayCache();
  assert.equal(api.holidayYearInfo(2027).source, 'bundled');

  storage.setItem(HOLIDAY_CACHE_KEY, JSON.stringify({
    v: 1,
    files: { 2027: { fetchedAt: Date.now(), days: [{ date: '2020-02-05', name: '元旦' }] } },
  }));
  api.readHolidayCache();
  assert.equal(api.holidayYearInfo(2027).source, 'bundled');
});

test('lifecycle contract registers locale, clock, holiday refresher, and a new dock entry', () => {
  const effects = [];
  const registrations = [];
  const ctx = {
    locale: { register(ns, messages) { assert.equal(ns, 'deepseek-api-clock'); assert.ok(messages.zh && messages.en); return () => {}; } },
    effect(callback, label) { effects.push({ callback, label }); return () => {}; },
    slots: {
      inject(name, callback) { registrations.push({ name, callback }); return () => {}; },
      register(options, component) { return { options, component }; },
    },
  };
  assert.deepEqual(plain(mod.inject), ['slots', 'locale']);
  assert.equal(typeof mod.apply, 'function');
  mod.apply(ctx);
  assert.deepEqual(registrations.map(item => item.name), ['conversation.composer.dock']);
  const registrationResult = registrations[0].callback();
  assert.equal(registrationResult.options.id, 'deepseek-api-clock');
  assert.equal(registrationResult.options.order, 2);
  assert.equal(registrationResult.options.locale, 'deepseek-api-clock');
  assert.equal(typeof registrationResult.component, 'function');
  assert.deepEqual(effects.map(item => item.label), [
    'deepseek-api-clock: dictionaries', 'deepseek-api-clock: clock', 'deepseek-api-clock: holidays',
  ]);
});

test('enabled effects hydrate cache, fetch online, and clean up timers and listeners', async () => {
  const storage = makeLocalStorage();
  const documentStub = makeDocumentStub();
  const fresh = loadClient({
    document: documentStub,
    localStorage: storage,
    react: {
      Fragment: 'Fragment',
      createElement() {},
      useState(initial) { return [initial, () => {}]; },
      useEffect() {},
    },
  });
  const api = fresh.testApi;
  api.setHolidayFetcher(async url => {
    const year = Number(/[/](\d{4})\.json$/.exec(url)[1]);
    return { ok: true, json: async () => (year === 2027 ? valid2027 : { year, days: [] }) };
  });
  const cleanups = [];
  fresh.mod.apply({
    locale: { register() { return () => {}; } },
    effect(callback) { const cleanup = callback(); if (typeof cleanup === 'function') cleanups.push(cleanup); return () => {}; },
    slots: { inject() { return () => {}; }, register() { return {}; } },
  });
  await new Promise(resolve => setTimeout(resolve, 40));
  const currentYear = Number(new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString().slice(0, 4));
  assert.ok(api.onlineHolidayYears.has(currentYear), 'effect started the online refresh');
  if (currentYear === 2027) assert.equal(api.onlineHolidayYears.get(2027).days.size, 9);
  assert.equal(api.onlineHolidayYears.get(currentYear + 1)?.days.size, 0);
  assert.ok(storage.store.has(HOLIDAY_CACHE_KEY), 'cache persisted');
  assert.ok(documentStub.listenerCount('visibilitychange') >= 1);
  for (const cleanup of cleanups) cleanup();
  assert.equal(documentStub.listenerCount('visibilitychange'), 0, 'visibility listeners removed');
});

function findAll(node, predicate, found = []) {
  if (node === null || node === undefined || typeof node !== 'object') return found;
  if (Array.isArray(node)) {
    for (const child of node) findAll(child, predicate, found);
    return found;
  }
  if (predicate(node)) found.push(node);
  if (Array.isArray(node.children)) {
    for (const child of node.children) findAll(child, predicate, found);
  }
  return found;
}

function textOf(node) {
  if (node === null || node === undefined) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (Array.isArray(node.children)) return node.children.map(textOf).join('');
  return '';
}

function createRenderClient(open, overrides = {}) {
  const fakeReact = {
    Fragment: 'Fragment',
    createElement(type, props, ...children) { return { type, props: props || {}, children }; },
    useId() { return ':r0:'; },
    useRef(value) { return { current: value ?? null }; },
    useState() { return [open, () => {}]; },
    useEffect() {},
    useSyncExternalStore(subscribe, getSnapshot) { return getSnapshot(); },
  };
  const documentStub = { body: { __body: true } };
  const fresh = loadClient({ react: fakeReact, document: documentStub, ...overrides });
  let component;
  fresh.mod.apply({
    locale: { register() { return () => {}; } },
    effect() { return () => {}; },
    slots: {
      inject(name, callback) { callback(); },
      register(options, registered) { component = registered; return {}; },
    },
  });
  assert.equal(typeof component, 'function');
  return { component, api: fresh.testApi, documentStub };
}

test('component renders Chinese and English readings plus a portaled detail panel', () => {
  const closed = createRenderClient(false);
  closed.api.setClockNowForTest(at('2027-01-02T03:00:00Z'));
  const zhTree = closed.component({ t: makeTranslator(closed.api, 'zh') });
  const zhButton = findAll(zhTree, node => node.type === 'button')[0];
  assert.ok(zhButton);
  assert.equal(zhButton.props['aria-haspopup'], 'dialog');
  assert.equal(zhButton.props['aria-expanded'], false);
  assert.ok(zhButton.props.title, 'closed reading exposes the full native tooltip');
  assert.match(zhButton.props['aria-label'], /^DeepSeek API 当前为(闲时|峰时)，距(峰时|闲时)还有 .+。点击查看计费时段说明。$/);
  const zhFull = findAll(zhTree, node => node.props?.className === 'dsac-full')[0];
  const zhCompact = findAll(zhTree, node => node.props?.className === 'dsac-compact')[0];
  assert.match(textOf(zhFull), /^DeepSeek (闲时|峰时) · 距(峰时|闲时) /);
  assert.match(textOf(zhCompact), /^(闲时|峰时) · 距(峰时|闲时) /);
  const zhTail = findAll(zhTree, node => node.props?.className === 'dsac-tail')[0];
  assert.match(textOf(zhTail), /^ · 距(峰时|闲时) .+$/, 'target and countdown share one non-shrinking tail');
  assert.equal(findAll(zhTree, node => node.__portal).length, 0);

  const enTree = closed.component({ t: makeTranslator(closed.api, 'en') });
  const enButton = findAll(enTree, node => node.type === 'button')[0];
  assert.match(enButton.props['aria-label'], /^DeepSeek API is currently /);
  const enFull = findAll(enTree, node => node.props?.className === 'dsac-full')[0];
  const enCompact = findAll(enTree, node => node.props?.className === 'dsac-compact')[0];
  assert.match(textOf(enFull), /^DeepSeek (off-peak|peak) · /);
  assert.match(textOf(enCompact), /^(Off-peak|Peak) · /);

  const opened = createRenderClient(true);
  opened.api.setClockNowForTest(at('2027-01-02T03:00:00Z'));
  const openTree = opened.component({ t: makeTranslator(opened.api, 'zh') });
  const openButton = findAll(openTree, node => node.type === 'button')[0];
  assert.equal(openButton.props['aria-expanded'], true);
  assert.equal(openButton.props.title, undefined);
  assert.equal(openButton.props['aria-controls'], 'dsac-clock-panel-r0');
  const portal = findAll(openTree, node => node.__portal)[0];
  assert.ok(portal, 'detail panel is portaled');
  assert.equal(portal.container, opened.documentStub.body);
  assert.equal(portal.node.props.role, 'dialog');
  assert.equal(portal.node.props['aria-label'], 'DeepSeek API 计费时段');
  assert.equal(portal.node.props.style.positionAnchor, '--dsac-clock-r0');
  const panelText = textOf(portal.node);
  assert.match(panelText, /DeepSeek API 计费时段/);
  assert.match(panelText, /当前 · (闲时|峰时)/);
  assert.match(panelText, /下次切换（北京时间）/);
  assert.match(panelText, /周一至周五 09:00–12:00、14:00–18:00（北京时间，不含法定节假日）/);
  assert.match(panelText, /节假日数据内置日历（尚未联网）/);
  assert.match(panelText, /仅按年份获取公开日历/);
  assert.doesNotMatch(panelText, /暂无节假日数据|尚未公布/);
});

test('panel reports online holiday updates, unpublished years, and missing years', () => {
  const opened = createRenderClient(true);
  const { api } = opened;
  api.setClockNowForTest(at('2027-01-02T03:00:00Z'));
  const fetchedAt = Date.UTC(2027, 0, 2, 3, 15);
  api.seedOnlineHolidayYear(2027, { '2027-01-01': 'newYear' }, fetchedAt);
  api.seedOnlineHolidayYear(2028, {}, fetchedAt);

  const tree = opened.component({ t: makeTranslator(api, 'zh') });
  const portal = findAll(tree, node => node.__portal)[0];
  const dataRow = findAll(portal.node, node => node.props?.['data-holiday-source'])[0];
  assert.equal(dataRow.props['data-holiday-source'], 'online');
  assert.match(textOf(dataRow), /^已联网更新（2027-01-02 11:15）$/);
  assert.doesNotMatch(textOf(portal.node), /尚未公布|暂无节假日数据/);

  // Move to the last evening of 2028: 2028 is fetched but unpublished, and the
  // next peak window lands in 2029, which has no data at all.
  api.setClockNowForTest(at('2028-12-31T10:00:00Z'));
  const futureTree = opened.component({ t: makeTranslator(api, 'zh') });
  const futurePortal = findAll(futureTree, node => node.__portal)[0];
  const futureText = textOf(futurePortal.node);
  assert.match(futureText, /2028 年放假安排尚未公布；暂按周一至周五计算，公布后自动更新。/);
  assert.match(futureText, /2029 年暂无节假日数据；暂仅按周一至周五计算。/);
  const notes = findAll(futurePortal.node, node => node.props?.role === 'note');
  assert.equal(notes.length, 2);

  const enTree = opened.component({ t: makeTranslator(api, 'en') });
  const enPortal = findAll(enTree, node => node.__portal)[0];
  const enText = textOf(enPortal.node);
  assert.match(enText, /Updated online \(/);
  assert.match(enText, /The 2028 holiday schedule has not been published yet/);
  assert.match(enText, /No holiday data is available for 2029/);
});
