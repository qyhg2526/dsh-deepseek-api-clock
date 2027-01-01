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
    Date, Math, Set, Map, Array, Object, String, Number, RegExp, console,
    setTimeout, clearTimeout,
    document: overrides.document || { body: {} },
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

const { registration, mod, testApi } = loadClient();
const {
  getApiPeriod, countdownParts, formatBeijingDateTime, HOLIDAYS, HOLIDAY_YEARS, HOLIDAY_RANGES,
} = testApi;

const at = iso => Date.parse(iso);
const plain = value => JSON.parse(JSON.stringify(value));

test('manifest, bundle patch, locale files, and icon are complete', () => {
  assert.equal(packageJson.name, 'dsh-deepseek-api-clock');
  assert.equal(registration.id, packageJson.name);
  assert.equal(packageJson.dsh.bundle.patch, './cordis.patch.yml');
  assert.equal(packageJson.dsh.client.platform, 'web');
  assert.equal(packageJson.engines.dsh, '^0.4.0-rc.2');
  assert.match(fs.readFileSync(path.join(root, 'cordis.patch.yml'), 'utf8'), /id: deepseek-api-clock/);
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
  for (const file of ['index.js', 'client.js', 'cordis.patch.yml', 'icon.svg', 'locale/zh.json', 'locale/en.json']) {
    assert.ok(fs.existsSync(path.join(root, file)), `${file} exists`);
  }
});

test('holiday calendar contains all official 2026 and 2027 holiday dates', () => {
  assert.deepEqual([...HOLIDAY_YEARS].sort(), [2026, 2027]);
  assert.equal(HOLIDAY_RANGES.length, 14);
  assert.equal(HOLIDAYS.size, 62);
  assert.equal(HOLIDAYS.get('2026-02-15'), 'springFestival');
  assert.equal(HOLIDAYS.get('2026-10-07'), 'nationalDay');
  assert.equal(HOLIDAYS.get('2027-02-13'), 'springFestival');
  assert.equal(HOLIDAYS.get('2027-10-07'), 'nationalDay');
  assert.equal(HOLIDAYS.has('2026-02-14'), false, 'adjusted working Saturday is not a holiday');
  assert.equal(HOLIDAYS.has('2026-10-10'), false, 'adjusted working Saturday is not a holiday');
  assert.equal(HOLIDAYS.has('2027-02-14'), false);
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

test('evening countdown parts match the current December 31, 2026 case', () => {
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

test('Chinese public holidays stay off-peak for the full day', () => {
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

  const beijing2028 = getApiPeriod(at('2027-12-31T16:30:00Z'));
  assert.equal(beijing2028.phase, 'offpeak');
  assert.equal(beijing2028.nextAt, at('2028-01-03T01:00:00Z'));
  assert.deepEqual(plain(beijing2028.uncoveredYears), [2028]);
});

test('dates outside the bundled holiday calendar are flagged, not silently assumed accurate', () => {
  const afterCoverage = getApiPeriod(at('2027-12-31T10:00:00Z'));
  assert.equal(afterCoverage.phase, 'offpeak');
  assert.equal(afterCoverage.nextAt, at('2028-01-03T01:00:00Z'));
  assert.equal(afterCoverage.covered, false);
  assert.deepEqual(plain(afterCoverage.uncoveredYears), [2028]);

  const beforeCoverage = getApiPeriod(at('2025-12-31T02:00:00Z'));
  assert.equal(beforeCoverage.phase, 'peak');
  assert.deepEqual(plain(beforeCoverage.uncoveredYears), [2025]);
});

test('countdown and Beijing-time formatting helpers', () => {
  assert.deepEqual(plain(countdownParts(313200)), { days: 3, hours: 15, minutes: 0, seconds: 0, clock: '15:00:00' });
  assert.deepEqual(plain(countdownParts(90061)), { days: 1, hours: 1, minutes: 1, seconds: 1, clock: '01:01:01' });
  assert.equal(countdownParts(59).clock, '00:00:59');
  assert.equal(countdownParts(-5).clock, '00:00:00');
  assert.equal(formatBeijingDateTime(at('2027-01-04T01:00:00Z')), '2027-01-04 09:00');
  assert.equal(formatBeijingDateTime(at('2026-12-31T16:30:00Z')), '2027-01-01 00:30');
});

test('lifecycle contract registers locale, clock effect, and a new dock entry', () => {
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
  assert.deepEqual(effects.map(item => item.label), ['deepseek-api-clock: dictionaries', 'deepseek-api-clock: clock']);
});

function makeTranslator(api, locale) {
  return (key, params = {}) => {
    const template = api.MESSAGES[locale][key];
    if (typeof template !== 'string') throw new Error(`missing translation ${locale}:${key}`);
    return template.replace(/\{(\w+)\}/g, (_, name) => String(params[name]));
  };
}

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

function renderComponent(open) {
  const fakeReact = {
    Fragment: 'Fragment',
    createElement(type, props, ...children) { return { type, props: props || {}, children }; },
    useState() { return [open, () => {}]; },
  };
  const documentStub = { body: { __body: true } };
  const { mod: renderMod, testApi: api } = loadClient({ react: fakeReact, document: documentStub });
  let component;
  renderMod.apply({
    locale: { register() { return () => {}; } },
    effect() { return () => {}; },
    slots: {
      inject(name, callback) { callback(); },
      register(options, registered) { component = registered; return {}; },
    },
  });
  assert.equal(typeof component, 'function');
  return { component, api, documentStub };
}

test('component renders Chinese and English readings, plus a portaled detail panel', () => {
  const closed = renderComponent(false);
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

  const opened = renderComponent(true);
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
  assert.match(panelText, /节假日日历：2026–2027 年 · 不联网/);
  assert.doesNotMatch(panelText, /未覆盖/);
});
