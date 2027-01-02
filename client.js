window.__ModuleLoader__.load({
  id: 'dsh-deepseek-api-clock',
  factory(require) {
    const React = require('react');
    const ReactDOM = require('react-dom');
    const h = React.createElement;

    const NS = 'deepseek-api-clock';
    const DAY_MS = 24 * 60 * 60 * 1000;
    const HOUR_MS = 60 * 60 * 1000;
    const BEIJING_OFFSET_MS = 8 * HOUR_MS;
    // DeepSeek API docs, checked 2026-12-31:
    // peak = Mon-Fri 09:00-12:00 and 14:00-18:00 Beijing time (UTC 01:00-04:00,
    // 06:00-10:00), excluding Chinese public holidays; all other time is off-peak.
    const PEAK_WINDOWS_UTC = [[1, 4], [6, 10]];
    const MAX_LOOKAHEAD_DAYS = 370;
    const BUNDLED_COVERAGE_LABEL = '2026–2027';

    // Official 2026 and 2027 Chinese public-holiday dates from the State Council
    // notices (published 2025-11-04 and 2026-11-05). These are the offline
    // fallback only; at runtime the current and next year are fetched online.
    // Adjusted working weekends are intentionally absent: official DeepSeek
    // pricing keeps weekends off-peak.
    const BUNDLED_HOLIDAY_RANGES = {
      2026: [
        ['2026-01-01', '2026-01-03', 'newYear'],
        ['2026-02-15', '2026-02-23', 'springFestival'],
        ['2026-04-04', '2026-04-06', 'qingming'],
        ['2026-05-01', '2026-05-05', 'labour'],
        ['2026-06-19', '2026-06-21', 'dragonBoat'],
        ['2026-09-25', '2026-09-27', 'midAutumn'],
        ['2026-10-01', '2026-10-07', 'nationalDay'],
      ],
      2027: [
        ['2027-01-01', '2027-01-03', 'newYear'],
        ['2027-02-05', '2027-02-13', 'springFestival'],
        ['2027-04-03', '2027-04-05', 'qingming'],
        ['2027-05-01', '2027-05-05', 'labour'],
        ['2027-06-09', '2027-06-09', 'dragonBoat'],
        ['2027-09-15', '2027-09-15', 'midAutumn'],
        ['2027-10-01', '2027-10-07', 'nationalDay'],
      ],
    };

    // Online holiday data: NateScarlet/holiday-cn, generated from the State
    // Council holiday notices. Only the requested year appears in the URL; no
    // local or session information is sent. Both hosts send CORS allow-origin *.
    const HOLIDAY_DATA_URLS = [
      year => `https://cdn.jsdelivr.net/gh/NateScarlet/holiday-cn@master/${year}.json`,
      year => `https://raw.githubusercontent.com/NateScarlet/holiday-cn/master/${year}.json`,
    ];
    const HOLIDAY_CACHE_KEY = 'deepseek-api-clock.holidays.v1';
    const HOLIDAY_CACHE_VERSION = 1;
    const HOLIDAY_TTL_MS = 24 * HOUR_MS;
    const HOLIDAY_UNPUBLISHED_TTL_MS = 6 * HOUR_MS;
    const HOLIDAY_RETRY_MS = 60 * 1000;
    const HOLIDAY_FETCH_TIMEOUT_MS = 8 * 1000;
    const HOLIDAY_REFRESH_CHECK_MS = 60 * 1000;
    const HOLIDAY_NAME_KEYS = {
      '元旦': 'newYear',
      '春节': 'springFestival',
      '清明节': 'qingming',
      '劳动节': 'labour',
      '端午节': 'dragonBoat',
      '中秋节': 'midAutumn',
      '国庆节': 'nationalDay',
    };
    const KNOWN_HOLIDAY_KEYS = new Set(Object.values(HOLIDAY_NAME_KEYS));
    const EMPTY_HOLIDAYS = new Map();

    const bundledHolidayYears = new Map();
    // fileYear -> { days: Map<dateKey, nameKeyOrRawLabel>, fetchedAt: ms }
    // Raw holiday-cn files, kept separately because one file may mention a
    // December date of the previous year.
    const onlineHolidayFiles = new Map();
    // Derived date-year view: year -> { days: Map, fetchedAt }. A year appears
    // here only after its own holiday-cn file was fetched (or restored).
    const onlineHolidayYears = new Map();
    // year -> last failed attempt (ms), for short retry backoff.
    const failedHolidayYears = new Map();
    let holidayFetcher = null;
    let holidayFetching = false;
    let holidayLastError = null;
    let holidayRevision = 0;
    const holidayListeners = new Set();

    function parseDateKey(key) {
      const [year, month, day] = key.split('-').map(Number);
      return Date.UTC(year, month - 1, day);
    }

    function utcDateKey(ms) {
      return new Date(ms).toISOString().slice(0, 10);
    }

    function isValidDateKey(value) {
      return typeof value === 'string'
        && /^\d{4}-\d{2}-\d{2}$/.test(value)
        && utcDateKey(parseDateKey(value)) === value;
    }

    for (const [yearText, ranges] of Object.entries(BUNDLED_HOLIDAY_RANGES)) {
      const year = Number(yearText);
      const days = new Map();
      for (const [startKey, endKey, holiday] of ranges) {
        const end = parseDateKey(endKey);
        for (let day = parseDateKey(startKey); day <= end; day += DAY_MS) {
          days.set(new Date(day).toISOString().slice(0, 10), holiday);
        }
      }
      bundledHolidayYears.set(year, days);
    }

    function rebuildOnlineHolidayYears() {
      onlineHolidayYears.clear();
      for (const [fileYear, file] of onlineHolidayFiles) {
        onlineHolidayYears.set(fileYear, { days: new Map(), fetchedAt: file.fetchedAt });
      }
      for (const file of onlineHolidayFiles.values()) {
        for (const [date, name] of file.days) {
          const target = onlineHolidayYears.get(Number(date.slice(0, 4)));
          if (target) target.days.set(date, name);
        }
      }
    }

    function beijingDateKey(ms) {
      return new Date(ms + BEIJING_OFFSET_MS).toISOString().slice(0, 10);
    }

    function peakWindowsForDay(dayStartMs) {
      const weekday = new Date(dayStartMs).getUTCDay();
      if (weekday === 0 || weekday === 6) return [];
      if (holidayNameFor(utcDateKey(dayStartMs)) !== null) return [];
      return PEAK_WINDOWS_UTC.map(([startHour, endHour]) => ({
        start: dayStartMs + startHour * HOUR_MS,
        end: dayStartMs + endHour * HOUR_MS,
      }));
    }

    /**
     * Resolve which calendar a year currently uses. Online data wins over the
     * bundled fallback; an empty online payload is treated as "not published
     * yet" only when there is no bundled calendar to fall back to.
     */
    function holidayYearInfo(year) {
      const online = onlineHolidayYears.get(year);
      if (online && (online.days.size > 0 || !bundledHolidayYears.has(year))) {
        return {
          year,
          source: online.days.size > 0 ? 'online' : 'unpublished',
          days: online.days,
          fetchedAt: online.fetchedAt,
        };
      }
      const bundled = bundledHolidayYears.get(year);
      if (bundled) return { year, source: 'bundled', days: bundled, fetchedAt: null };
      return { year, source: 'missing', days: EMPTY_HOLIDAYS, fetchedAt: null };
    }

    function holidayNameFor(dateKey) {
      const year = Number(dateKey.slice(0, 4));
      return holidayYearInfo(year).days.get(dateKey) ?? null;
    }

    function describeHoliday(t, holiday) {
      return KNOWN_HOLIDAY_KEYS.has(holiday) ? t(`holiday.${holiday}`) : holiday;
    }

    function coverageForYears(years) {
      const unique = Array.from(new Set(years)).sort((a, b) => a - b);
      const missingYears = unique.filter(year => holidayYearInfo(year).source === 'missing');
      const unpublishedYears = unique.filter(year => holidayYearInfo(year).source === 'unpublished');
      const uncoveredYears = Array.from(new Set([...missingYears, ...unpublishedYears])).sort((a, b) => a - b);
      return { missingYears, unpublishedYears, uncoveredYears, covered: uncoveredYears.length === 0 };
    }

    /**
     * Resolve the current DeepSeek API pricing period and the next boundary.
     * Peak windows happen between 01:00 and 10:00 UTC, so a window's UTC date
     * is also its Beijing calendar date for holiday lookup.
     */
    function getApiPeriod(nowMs) {
      const now = new Date(nowMs);
      const dayStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
      const todayKey = beijingDateKey(nowMs);
      const todayHoliday = holidayNameFor(todayKey);

      const build = (phase, nextAt) => ({
        phase,
        nextAt,
        remainingSec: Math.max(0, Math.ceil((nextAt - nowMs) / 1000)),
        todayHoliday,
        ...coverageForYears([Number(todayKey.slice(0, 4)), Number(beijingDateKey(nextAt).slice(0, 4))]),
      });

      for (const window of peakWindowsForDay(dayStart)) {
        if (nowMs >= window.start && nowMs < window.end) {
          return build('peak', window.end);
        }
      }

      let nextAt = null;
      for (let offset = 0; offset < MAX_LOOKAHEAD_DAYS && nextAt === null; offset += 1) {
        for (const window of peakWindowsForDay(dayStart + offset * DAY_MS)) {
          if (window.start > nowMs) {
            nextAt = window.start;
            break;
          }
        }
      }
      if (nextAt === null) return null;
      return build('offpeak', nextAt);
    }

    /**
     * Validate one holiday-cn payload and keep only official days off.
     * Adjusted working weekends (isOffDay: false) are ignored on purpose:
     * DeepSeek's pricing terms keep weekends off-peak regardless.
     */
    function parseHolidayPayload(year, payload) {
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('holiday payload is not an object');
      if (payload.year !== year) throw new Error('holiday payload year mismatch');
      if (!Array.isArray(payload.days) || payload.days.length > 60) throw new Error('holiday payload days are invalid');
      const days = new Map();
      for (const entry of payload.days) {
        if (!entry || typeof entry !== 'object') throw new Error('holiday entry is not an object');
        if (!isValidDateKey(entry.date)) throw new Error('holiday entry date is invalid');
        const entryYear = Number(entry.date.slice(0, 4));
        // holiday-cn indexes files by the State Council notice's title year, so
        // a December date can live in the next year's file; check both files.
        if (entryYear !== year && entryYear !== year - 1) throw new Error('holiday entry date is invalid');
        if (typeof entry.isOffDay !== 'boolean') throw new Error('holiday entry isOffDay is invalid');
        if (!entry.isOffDay) continue;
        const label = typeof entry.name === 'string' ? entry.name.trim() : '';
        if (label.length === 0 || label.length > 24) throw new Error('holiday entry name is invalid');
        days.set(entry.date, HOLIDAY_NAME_KEYS[label] ?? label);
      }
      if (days.size > 40) throw new Error('holiday payload has too many days off');
      return { days };
    }

    function applyOnlineHolidayFile(fileYear, days, fetchedAt) {
      onlineHolidayFiles.set(fileYear, { days, fetchedAt });
      rebuildOnlineHolidayYears();
    }

    function readHolidayCache() {
      try {
        if (typeof localStorage === 'undefined') return;
        const raw = localStorage.getItem(HOLIDAY_CACHE_KEY);
        if (!raw) return;
        const data = JSON.parse(raw);
        if (!data || data.v !== HOLIDAY_CACHE_VERSION || !data.files || typeof data.files !== 'object') return;
        for (const [yearText, entry] of Object.entries(data.files)) {
          const year = Number(yearText);
          if (!Number.isInteger(year) || year < 2020 || year > 2100) continue;
          if (!entry || typeof entry !== 'object' || !Array.isArray(entry.days)) continue;
          if (typeof entry.fetchedAt !== 'number' || !Number.isFinite(entry.fetchedAt)) continue;
          const days = new Map();
          let valid = true;
          for (const item of entry.days) {
            if (!item || typeof item !== 'object' || !isValidDateKey(item.date)) {
              valid = false;
              break;
            }
            const itemYear = Number(item.date.slice(0, 4));
            if (itemYear !== year && itemYear !== year - 1) {
              valid = false;
              break;
            }
            if (typeof item.name !== 'string' || item.name.trim().length === 0 || item.name.length > 24) {
              valid = false;
              break;
            }
            days.set(item.date, item.name.trim());
          }
          if (!valid || days.size > 40) continue;
          onlineHolidayFiles.set(year, { days, fetchedAt: entry.fetchedAt });
        }
        rebuildOnlineHolidayYears();
      } catch {
        // A corrupt or unavailable cache only loses the cache, not the plugin.
      }
    }

    function writeHolidayCache() {
      try {
        if (typeof localStorage === 'undefined') return;
        const files = {};
        for (const [year, entry] of onlineHolidayFiles) {
          files[year] = {
            fetchedAt: entry.fetchedAt,
            days: Array.from(entry.days, ([date, name]) => ({ date, name })),
          };
        }
        localStorage.setItem(HOLIDAY_CACHE_KEY, JSON.stringify({ v: HOLIDAY_CACHE_VERSION, files }));
      } catch {
        // Private mode or quota errors must not affect the countdown.
      }
    }

    function holidayYearsToCheck(nowMs) {
      const year = Number(beijingDateKey(nowMs).slice(0, 4));
      return [year, year + 1];
    }

    function holidayYearIsStale(year, nowMs) {
      const online = onlineHolidayYears.get(year);
      if (online) {
        const ttl = online.days.size > 0 ? HOLIDAY_TTL_MS : HOLIDAY_UNPUBLISHED_TTL_MS;
        if (nowMs - online.fetchedAt < ttl) return false;
      }
      const failedAt = failedHolidayYears.get(year);
      if (failedAt !== undefined && nowMs - failedAt < HOLIDAY_RETRY_MS) return false;
      return true;
    }

    function pendingHolidayYears(nowMs) {
      return holidayYearsToCheck(nowMs).filter(year => holidayYearIsStale(year, nowMs));
    }

    async function fetchHolidayYear(year) {
      const request = holidayFetcher ?? (typeof fetch === 'function' ? fetch : null);
      if (!request) return { year, error: new Error('fetch is unavailable') };
      let lastError = null;
      for (const buildUrl of HOLIDAY_DATA_URLS) {
        const controller = typeof AbortController === 'function' ? new AbortController() : null;
        const timer = controller ? setTimeout(() => controller.abort(), HOLIDAY_FETCH_TIMEOUT_MS) : null;
        try {
          const response = await request(buildUrl(year), {
            signal: controller ? controller.signal : undefined,
            cache: 'no-store',
          });
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          const payload = await response.json();
          return { year, ...parseHolidayPayload(year, payload) };
        } catch (error) {
          lastError = error;
        } finally {
          if (timer !== null) clearTimeout(timer);
        }
      }
      return { year, error: lastError ?? new Error('holiday request failed') };
    }

    function bumpHolidays() {
      holidayRevision += 1;
      for (const listener of Array.from(holidayListeners)) listener();
    }

    function subscribeHolidays(listener) {
      holidayListeners.add(listener);
      return () => { holidayListeners.delete(listener); };
    }

    function getHolidaySnapshot() {
      return holidayRevision;
    }

    /**
     * Fetch the current and next Beijing year. Each year tries the jsDelivr
     * mirror first and falls back to GitHub raw. Existing data stays visible
     * while a refresh is in flight or when every request fails.
     */
    async function refreshHolidays(nowMs = Date.now(), options = {}) {
      if (holidayFetching) return false;
      const targets = options.force ? holidayYearsToCheck(nowMs) : pendingHolidayYears(nowMs);
      if (targets.length === 0) return false;
      holidayFetching = true;
      holidayLastError = null;
      bumpHolidays();
      try {
        const results = await Promise.all(targets.map(year => fetchHolidayYear(year)));
        const fetchedAt = nowMs;
        let failures = 0;
        for (const result of results) {
          if (result.days) {
            applyOnlineHolidayFile(result.year, result.days, fetchedAt);
            failedHolidayYears.delete(result.year);
          } else {
            failures += 1;
            failedHolidayYears.set(result.year, fetchedAt);
            if (holidayLastError === null) holidayLastError = result.error ?? new Error('holiday request failed');
          }
        }
        if (failures < results.length) writeHolidayCache();
        return failures === 0;
      } finally {
        holidayFetching = false;
        bumpHolidays();
      }
    }

    function maybeRefreshHolidays(nowMs = Date.now()) {
      if (holidayFetching) return;
      if (pendingHolidayYears(nowMs).length === 0) return;
      void refreshHolidays(nowMs);
    }

    function getHolidayDataSummary(nowMs) {
      const infos = holidayYearsToCheck(nowMs).map(year => holidayYearInfo(year));
      const fetchedAt = infos
        .map(info => info.fetchedAt)
        .filter(value => typeof value === 'number');
      const onlineCount = infos.filter(info => info.source === 'online' || info.source === 'unpublished').length;
      return {
        years: infos,
        onlineCount,
        latestFetchedAt: fetchedAt.length > 0 ? Math.max(...fetchedAt) : null,
        loading: holidayFetching,
        failed: holidayLastError !== null,
      };
    }

    function countdownParts(remainingSec) {
      const total = Math.max(0, Math.floor(remainingSec));
      const pad = value => String(value).padStart(2, '0');
      const days = Math.floor(total / 86400);
      const hours = Math.floor((total % 86400) / 3600);
      const minutes = Math.floor((total % 3600) / 60);
      const seconds = total % 60;
      return {
        days,
        hours,
        minutes,
        seconds,
        clock: `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`,
      };
    }

    /** Format a transition instant in Beijing time, labelled in the panel. */
    function formatBeijingDateTime(ms) {
      const date = new Date(ms + BEIJING_OFFSET_MS);
      const pad = value => String(value).padStart(2, '0');
      return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())} ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}`;
    }

    const MESSAGES = {
      zh: {
        'countdown.days': '{days}天 {clock}',
        'pill.state.offPeak': 'DeepSeek 闲时',
        'pill.state.peak': 'DeepSeek 峰时',
        'pill.state.offPeakShort': '闲时',
        'pill.state.peakShort': '峰时',
        'pill.target.toPeak': '距峰时',
        'pill.target.toOffPeak': '距闲时',
        'pill.aria.offPeak': 'DeepSeek API 当前为闲时，距峰时还有 {countdown}。点击查看计费时段说明。',
        'pill.aria.peak': 'DeepSeek API 当前为峰时，距闲时还有 {countdown}。点击查看计费时段说明。',
        'panel.title': 'DeepSeek API 计费时段',
        'panel.now.offPeak': '当前 · 闲时',
        'panel.now.peak': '当前 · 峰时',
        'panel.status': '当前状态',
        'panel.status.offPeak': '闲时（高峰价格的一半）',
        'panel.status.peak': '峰时',
        'panel.next.offPeak': '距峰时',
        'panel.next.peak': '距闲时',
        'panel.nextAt': '下次切换（北京时间）',
        'panel.rule.peak': '峰时',
        'panel.rule.peakValue': '周一至周五 09:00–12:00、14:00–18:00（北京时间，不含法定节假日）',
        'panel.rule.offPeak': '闲时',
        'panel.rule.offPeakValue': '其余时间，包括周末及法定节假日全天',
        'panel.holiday': '今日（北京时间）',
        'panel.holidayValue': '{holiday} · 法定节假日',
        'panel.data': '节假日数据',
        'panel.data.online': '已联网更新（{time}）',
        'panel.data.onlineUpdating': '已联网更新（{time}）· 更新中…',
        'panel.data.loading': '正在联网获取…',
        'panel.data.error': '联网失败，暂用内置日历',
        'panel.data.bundled': '内置日历（尚未联网）',
        'panel.sourceNote': '来源 holiday-cn（国务院办公厅通知）· 仅按年份获取公开日历 · 内置兜底 {years} 年',
        'panel.warning.unpublished': '{years} 年放假安排尚未公布；暂按周一至周五计算，公布后自动更新。',
        'panel.warning.missing': '{years} 年暂无节假日数据；暂仅按周一至周五计算。',
        'holiday.newYear': '元旦',
        'holiday.springFestival': '春节',
        'holiday.qingming': '清明节',
        'holiday.labour': '劳动节',
        'holiday.dragonBoat': '端午节',
        'holiday.midAutumn': '中秋节',
        'holiday.nationalDay': '国庆节',
      },
      en: {
        'countdown.days': '{days}d {clock}',
        'pill.state.offPeak': 'DeepSeek off-peak',
        'pill.state.peak': 'DeepSeek peak',
        'pill.state.offPeakShort': 'Off-peak',
        'pill.state.peakShort': 'Peak',
        'pill.target.toPeak': 'peaks in',
        'pill.target.toOffPeak': 'off-peak in',
        'pill.aria.offPeak': 'DeepSeek API is currently off-peak. Peak starts in {countdown}. Activate for pricing-hour details.',
        'pill.aria.peak': 'DeepSeek API is currently in peak hours. Off-peak starts in {countdown}. Activate for pricing-hour details.',
        'panel.title': 'DeepSeek API pricing hours',
        'panel.now.offPeak': 'Now · Off-peak',
        'panel.now.peak': 'Now · Peak',
        'panel.status': 'Current period',
        'panel.status.offPeak': 'Off-peak (half the peak price)',
        'panel.status.peak': 'Peak',
        'panel.next.offPeak': 'Until peak',
        'panel.next.peak': 'Until off-peak',
        'panel.nextAt': 'Next switch (Beijing time)',
        'panel.rule.peak': 'Peak',
        'panel.rule.peakValue': 'Mon–Fri, 09:00–12:00 and 14:00–18:00 Beijing time, excluding Chinese public holidays',
        'panel.rule.offPeak': 'Off-peak',
        'panel.rule.offPeakValue': 'All other times, including weekends and Chinese public holidays',
        'panel.holiday': 'Today (Beijing time)',
        'panel.holidayValue': '{holiday} · Public holiday',
        'panel.data': 'Holiday data',
        'panel.data.online': 'Updated online ({time})',
        'panel.data.onlineUpdating': 'Updated online ({time}) · updating…',
        'panel.data.loading': 'Fetching online…',
        'panel.data.error': 'Online update failed; using bundled calendar',
        'panel.data.bundled': 'Bundled calendar (not updated online)',
        'panel.sourceNote': 'Source: holiday-cn (State Council notices) · year-only public calendar requests · bundled fallback {years}',
        'panel.warning.unpublished': 'The {years} holiday schedule has not been published yet; weekdays are used for now and the calendar updates automatically once announced.',
        'panel.warning.missing': 'No holiday data is available for {years}; weekdays are used without holiday exclusions for now.',
        'holiday.newYear': "New Year's Day",
        'holiday.springFestival': 'Spring Festival',
        'holiday.qingming': 'Qingming Festival',
        'holiday.labour': 'Labour Day',
        'holiday.dragonBoat': 'Dragon Boat Festival',
        'holiday.midAutumn': 'Mid-Autumn Festival',
        'holiday.nationalDay': 'National Day',
      },
    };

    const CSS = `
.dsac-anchor {
  display: inline-flex;
  min-width: 0;
  font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 1px);
  line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px));
}
.dsac-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  box-sizing: border-box;
  max-width: 100%;
  padding: 1px 8px;
  border: none;
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  color: var(--dsw-alias-label-tertiary);
  font: inherit;
  font-variant-numeric: tabular-nums;
  line-height: inherit;
  white-space: nowrap;
  cursor: pointer;
}
.dsac-pill[aria-expanded="true"] {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-secondary);
}
@media (hover: hover) {
  .dsac-pill:hover {
    background: var(--dsw-alias-interactive-bg-hover);
    color: var(--dsw-alias-label-secondary);
  }
}
.dsac-pill:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary);
  outline-offset: 1px;
}
.dsac-label {
  min-width: 0;
  overflow: hidden;
}
.dsac-full,
.dsac-compact {
  display: inline-flex;
  align-items: baseline;
  min-width: 0;
  max-width: 100%;
}
.dsac-state {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dsac-tail {
  flex: none;
  white-space: nowrap;
}
.dsac-compact { display: none; }
.dsac-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex: none;
}
.dsac-dot--offpeak { background: var(--dsw-alias-state-success-primary); }
.dsac-dot--peak { background: var(--dsw-alias-state-warn-primary); }
.dsac-panel {
  position: fixed;
  z-index: 1100;
  box-sizing: border-box;
  width: min(360px, calc(100vw - 24px));
  padding: 16px;
  border: 0;
  border-radius: var(--dsw-radius-lg);
  background: var(--dsw-specific-menu);
  backdrop-filter: var(--dsw-menu-backdrop-filter);
  --dsw-elevation-stroke-color: var(--dsw-alias-border-l1);
  box-shadow: var(--dsw-elevation-prominent);
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-secondary);
  cursor: default;
  max-height: calc(100dvh - 12px - max(12px, var(--dsh-frame-overlay-top, 12px)));
  overflow-x: hidden;
  overflow-y: auto;
  --dsh-scrollbar-thumb: var(--dsw-alias-scrollbar-bg-l2);
  --dsh-scrollbar-thumb-hover: var(--dsw-alias-scrollbar-hover-l2);
  position-area: none;
  top: max(12px, var(--dsh-frame-overlay-top, 12px));
  bottom: calc(anchor(top) + 8px);
  left: anchor(left);
  right: 12px;
  position-try-fallbacks: --dsac-window, --dsac-opposite, --dsac-wide-opposite, --dsac-tall, --dsac-viewport;
  align-self: end;
  justify-self: start;
  height: fit-content;
  min-height: 0;
  margin: 0;
}
.dsac-panel-title {
  display: flex;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 8px;
  color: var(--dsw-alias-label-primary);
  font-weight: 500;
}
.dsac-title-label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.dsac-panel-state {
  flex: none;
  font-variant-numeric: tabular-nums;
}
.dsac-rule {
  margin-bottom: 10px;
  border-top: 0.5px solid var(--dsw-alias-border-l2);
}
.dsac-details {
  display: grid;
  grid-template-columns: minmax(72px, auto) minmax(0, 1fr);
  gap: 6px 16px;
  margin: 0;
  color: var(--dsw-alias-label-tertiary);
}
.dsac-details dt,
.dsac-details dd {
  min-width: 0;
  margin: 0;
}
.dsac-details dd {
  color: var(--dsw-alias-label-secondary);
  font-variant-numeric: tabular-nums;
  text-align: right;
  overflow-wrap: anywhere;
}
.dsac-details dd.dsac-strong {
  color: var(--dsw-alias-label-primary);
  font-weight: 500;
}
.dsac-coverage {
  margin-top: 10px;
  color: var(--dsw-alias-label-tertiary);
  font-size: 11px;
  line-height: 16px;
}
.dsac-warning {
  margin-top: 8px;
  color: var(--dsw-alias-state-warn-primary);
  font-size: 11px;
  line-height: 16px;
}
@media (max-width: 1100px) {
  .dsac-full { display: none; }
  .dsac-compact { display: inline-flex; }
}
@position-try --dsac-window {
  position-area: none;
  top: max(12px, var(--dsh-frame-overlay-top, 12px));
  bottom: calc(anchor(top) + 8px);
  left: 12px;
  right: 12px;
  margin: 0;
  align-self: safe end;
  justify-self: safe end;
}
@position-try --dsac-opposite {
  top: calc(anchor(bottom) + 8px);
  bottom: 12px;
  align-self: start;
}
@position-try --dsac-wide-opposite {
  top: calc(anchor(bottom) + 8px);
  bottom: 12px;
  left: 12px;
  right: 12px;
  align-self: start;
  justify-self: safe end;
}
@position-try --dsac-tall {
  position-area: none;
  top: max(12px, var(--dsh-frame-overlay-top, 12px));
  bottom: 12px;
  left: anchor(left);
  right: 12px;
  margin: 0;
  align-self: safe start;
  justify-self: start;
}
@position-try --dsac-viewport {
  position-area: none;
  inset: max(12px, var(--dsh-frame-overlay-top, 12px)) 12px 12px;
  margin: 0;
  align-self: safe start;
  justify-self: safe end;
}
`;

    // One shared second clock for every mounted reading; owned by apply().
    let clockNow = Math.floor(Date.now() / 1000) * 1000;
    const clockListeners = new Set();

    function subscribeClock(listener) {
      clockListeners.add(listener);
      return () => { clockListeners.delete(listener); };
    }

    function getClockSnapshot() {
      return clockNow;
    }

    function updateClock(ms) {
      const next = Math.floor(ms / 1000) * 1000;
      if (next === clockNow) return;
      clockNow = next;
      for (const listener of Array.from(clockListeners)) listener();
    }

    function ApiClockPill({ t }) {
      const rawId = React.useId();
      const safeId = rawId.replace(/[^\w-]/g, '');
      const anchorName = `--dsac-clock-${safeId}`;
      const panelId = `dsac-clock-panel-${safeId}`;
      const rootRef = React.useRef(null);
      const panelRef = React.useRef(null);
      const [open, setOpen] = React.useState(false);
      const now = React.useSyncExternalStore(subscribeClock, getClockSnapshot, getClockSnapshot);
      React.useSyncExternalStore(subscribeHolidays, getHolidaySnapshot, getHolidaySnapshot);
      const info = getApiPeriod(now);

      React.useEffect(() => {
        if (!open) return undefined;
        const isOutside = target => target instanceof Node
          && rootRef.current?.contains(target) !== true
          && panelRef.current?.contains(target) !== true;
        const onPointerDown = event => { if (isOutside(event.target)) setOpen(false); };
        const onClick = event => { if (isOutside(event.target)) setOpen(false); };
        const onKeyDown = event => { if (event.key === 'Escape') setOpen(false); };
        document.addEventListener('pointerdown', onPointerDown, true);
        document.addEventListener('click', onClick, true);
        document.addEventListener('keydown', onKeyDown);
        return () => {
          document.removeEventListener('pointerdown', onPointerDown, true);
          document.removeEventListener('click', onClick, true);
          document.removeEventListener('keydown', onKeyDown);
        };
      }, [open]);

      if (info === null) return null;

      const phase = info.phase;
      const parts = countdownParts(info.remainingSec);
      const countdown = parts.days > 0
        ? t('countdown.days', { days: parts.days, clock: parts.clock })
        : parts.clock;
      const stateLabel = t(phase === 'peak' ? 'pill.state.peak' : 'pill.state.offPeak');
      const shortStateLabel = t(phase === 'peak' ? 'pill.state.peakShort' : 'pill.state.offPeakShort');
      const targetLabel = t(phase === 'peak' ? 'pill.target.toOffPeak' : 'pill.target.toPeak');
      const tail = ` · ${targetLabel} ${countdown}`;
      const aria = t(phase === 'peak' ? 'pill.aria.peak' : 'pill.aria.offPeak', { countdown });
      const nextAt = formatBeijingDateTime(info.nextAt);
      const holidayName = info.todayHoliday ? describeHoliday(t, info.todayHoliday) : null;
      const holidayData = getHolidayDataSummary(now);
      const dataTime = holidayData.latestFetchedAt !== null ? formatBeijingDateTime(holidayData.latestFetchedAt) : '';
      let dataLabel;
      if (holidayData.onlineCount > 0) {
        dataLabel = holidayData.loading
          ? t('panel.data.onlineUpdating', { time: dataTime })
          : t('panel.data.online', { time: dataTime });
      } else if (holidayData.loading) {
        dataLabel = t('panel.data.loading');
      } else if (holidayData.failed) {
        dataLabel = t('panel.data.error');
      } else {
        dataLabel = t('panel.data.bundled');
      }
      const dataSource = holidayData.onlineCount > 0 ? 'online' : holidayData.loading ? 'loading' : 'bundled';

      const detailRows = [
        h('dt', { key: 'status-label' }, t('panel.status')),
        h('dd', { key: 'status-value' }, t(phase === 'peak' ? 'panel.status.peak' : 'panel.status.offPeak')),
        h('dt', { key: 'next-label' }, t(phase === 'peak' ? 'panel.next.peak' : 'panel.next.offPeak')),
        h('dd', { key: 'next-value', className: 'dsac-strong' }, countdown),
        h('dt', { key: 'at-label' }, t('panel.nextAt')),
        h('dd', { key: 'at-value' }, nextAt),
        h('dt', { key: 'peak-label' }, t('panel.rule.peak')),
        h('dd', { key: 'peak-value' }, t('panel.rule.peakValue')),
        h('dt', { key: 'offpeak-label' }, t('panel.rule.offPeak')),
        h('dd', { key: 'offpeak-value' }, t('panel.rule.offPeakValue')),
      ];
      if (holidayName !== null) {
        detailRows.push(
          h('dt', { key: 'holiday-label' }, t('panel.holiday')),
          h('dd', { key: 'holiday-value' }, t('panel.holidayValue', { holiday: holidayName })),
        );
      }
      detailRows.push(
        h('dt', { key: 'data-label' }, t('panel.data')),
        h('dd', { key: 'data-value', 'data-holiday-source': dataSource }, dataLabel),
      );

      const warnings = [];
      if (info.unpublishedYears.length > 0) {
        warnings.push(t('panel.warning.unpublished', { years: info.unpublishedYears.join(', ') }));
      }
      if (info.missingYears.length > 0) {
        warnings.push(t('panel.warning.missing', { years: info.missingYears.join(', ') }));
      }

      const panel = open ? ReactDOM.createPortal(
        h('div', {
          ref: panelRef,
          id: panelId,
          className: 'dsac-panel',
          role: 'dialog',
          'aria-label': t('panel.title'),
          style: { positionAnchor: anchorName },
        },
        h('div', { className: 'dsac-panel-title' },
          h('span', { className: 'dsac-title-label' },
            h('span', { className: `dsac-dot dsac-dot--${phase}`, 'aria-hidden': true }),
            t('panel.title'),
          ),
          h('span', { className: 'dsac-panel-state' }, t(phase === 'peak' ? 'panel.now.peak' : 'panel.now.offPeak')),
        ),
        h('div', { className: 'dsac-rule', 'aria-hidden': true }),
        h('dl', { className: 'dsac-details' }, detailRows),
        h('div', { className: 'dsac-coverage' }, t('panel.sourceNote', { years: BUNDLED_COVERAGE_LABEL })),
        warnings.map((text, index) => h('div', {
          key: `warning-${index}`,
          className: 'dsac-warning',
          role: 'note',
        }, text)),
        ),
        document.body,
      ) : null;

      return h(React.Fragment, null,
        h('style', null, CSS),
        h('span', {
          ref: rootRef,
          className: 'dsac-anchor',
          'data-composer-stat': 'deepseek-api-clock',
          style: { anchorName },
        },
        h('button', {
          type: 'button',
          className: 'dsac-pill',
          'aria-haspopup': 'dialog',
          'aria-expanded': open,
          'aria-controls': open ? panelId : undefined,
          'aria-label': aria,
          title: open ? undefined : aria,
          onClick: () => { setOpen(!open); },
        },
        h('span', { className: `dsac-dot dsac-dot--${phase}`, 'aria-hidden': true }),
        h('span', { className: 'dsac-label', 'aria-hidden': true },
          h('span', { className: 'dsac-full' },
            h('span', { className: 'dsac-state' }, stateLabel),
            h('span', { className: 'dsac-tail' }, tail),
          ),
          h('span', { className: 'dsac-compact' },
            h('span', { className: 'dsac-state' }, shortStateLabel),
            h('span', { className: 'dsac-tail' }, tail),
          ),
        ),
        ),
        ),
        panel,
      );
    }

    function apply(ctx) {
      ctx.effect(() => ctx.locale.register(NS, MESSAGES), 'deepseek-api-clock: dictionaries');
      ctx.effect(() => {
        let timer;
        const sync = () => {
          updateClock(Date.now());
          timer = setTimeout(sync, 1000 - (Date.now() % 1000) + 20);
        };
        const onVisibility = () => {
          if (document.visibilityState === 'visible') updateClock(Date.now());
        };
        sync();
        document.addEventListener('visibilitychange', onVisibility);
        return () => {
          clearTimeout(timer);
          document.removeEventListener('visibilitychange', onVisibility);
        };
      }, 'deepseek-api-clock: clock');
      ctx.effect(() => {
        readHolidayCache();
        bumpHolidays();
        const check = () => { maybeRefreshHolidays(Date.now()); };
        check();
        const timer = setInterval(check, HOLIDAY_REFRESH_CHECK_MS);
        const onVisibility = () => {
          if (document.visibilityState === 'visible') check();
        };
        document.addEventListener('visibilitychange', onVisibility);
        return () => {
          clearInterval(timer);
          document.removeEventListener('visibilitychange', onVisibility);
        };
      }, 'deepseek-api-clock: holidays');
      ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
        name: 'conversation.composer.dock',
        id: 'deepseek-api-clock',
        order: 2,
        locale: NS,
      }, ApiClockPill));
    }

    return {
      inject: ['slots', 'locale'],
      apply,
      __test: {
        getApiPeriod,
        countdownParts,
        formatBeijingDateTime,
        peakWindowsForDay,
        beijingDateKey,
        parseHolidayPayload,
        holidayYearInfo,
        holidayNameFor,
        holidayYearIsStale,
        pendingHolidayYears,
        getHolidayDataSummary,
        refreshHolidays,
        maybeRefreshHolidays,
        readHolidayCache,
        writeHolidayCache,
        describeHoliday,
        bundledHolidayYears,
        onlineHolidayFiles,
        onlineHolidayYears,
        failedHolidayYears,
        BUNDLED_HOLIDAY_RANGES,
        BUNDLED_COVERAGE_LABEL,
        HOLIDAY_DATA_URLS,
        HOLIDAY_CACHE_KEY,
        HOLIDAY_CACHE_VERSION,
        HOLIDAY_TTL_MS,
        HOLIDAY_UNPUBLISHED_TTL_MS,
        HOLIDAY_RETRY_MS,
        setHolidayFetcher(fetcher) { holidayFetcher = fetcher; },
        resetHolidayState() {
          onlineHolidayFiles.clear();
          onlineHolidayYears.clear();
          failedHolidayYears.clear();
          holidayFetching = false;
          holidayLastError = null;
          holidayFetcher = null;
          bumpHolidays();
        },
        seedOnlineHolidayYear(year, days, fetchedAt = Date.now()) {
          const map = days && typeof days.entries === 'function'
            ? new Map(days)
            : new Map(Object.entries(days || {}));
          onlineHolidayFiles.set(year, { days: map, fetchedAt });
          rebuildOnlineHolidayYears();
          bumpHolidays();
        },
        setClockNowForTest(ms) {
          clockNow = Math.floor(ms / 1000) * 1000;
          for (const listener of Array.from(clockListeners)) listener();
        },
        MESSAGES,
      },
    };
  },
});
