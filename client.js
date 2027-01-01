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
    const HOLIDAY_COVERAGE_LABEL = '2026–2027';

    // Official 2026 and 2027 Chinese public-holiday dates from the State Council
    // notices (published 2025-11-04 and 2026-11-05). Adjusted working weekends
    // are intentionally absent: official DeepSeek pricing keeps weekends off-peak.
    const HOLIDAY_RANGES = [
      ['2026-01-01', '2026-01-03', 'newYear'],
      ['2026-02-15', '2026-02-23', 'springFestival'],
      ['2026-04-04', '2026-04-06', 'qingming'],
      ['2026-05-01', '2026-05-05', 'labour'],
      ['2026-06-19', '2026-06-21', 'dragonBoat'],
      ['2026-09-25', '2026-09-27', 'midAutumn'],
      ['2026-10-01', '2026-10-07', 'nationalDay'],
      ['2027-01-01', '2027-01-03', 'newYear'],
      ['2027-02-05', '2027-02-13', 'springFestival'],
      ['2027-04-03', '2027-04-05', 'qingming'],
      ['2027-05-01', '2027-05-05', 'labour'],
      ['2027-06-09', '2027-06-09', 'dragonBoat'],
      ['2027-09-15', '2027-09-15', 'midAutumn'],
      ['2027-10-01', '2027-10-07', 'nationalDay'],
    ];

    const HOLIDAYS = new Map();
    const HOLIDAY_YEARS = new Set();

    function parseDateKey(key) {
      const [year, month, day] = key.split('-').map(Number);
      return Date.UTC(year, month - 1, day);
    }

    for (const [startKey, endKey, holiday] of HOLIDAY_RANGES) {
      const end = parseDateKey(endKey);
      for (let day = parseDateKey(startKey); day <= end; day += DAY_MS) {
        const key = new Date(day).toISOString().slice(0, 10);
        HOLIDAYS.set(key, holiday);
        HOLIDAY_YEARS.add(new Date(day).getUTCFullYear());
      }
    }

    function utcDateKey(ms) {
      return new Date(ms).toISOString().slice(0, 10);
    }

    function beijingDateKey(ms) {
      return new Date(ms + BEIJING_OFFSET_MS).toISOString().slice(0, 10);
    }

    function peakWindowsForDay(dayStartMs) {
      const weekday = new Date(dayStartMs).getUTCDay();
      if (weekday === 0 || weekday === 6) return [];
      if (HOLIDAYS.has(utcDateKey(dayStartMs))) return [];
      return PEAK_WINDOWS_UTC.map(([startHour, endHour]) => ({
        start: dayStartMs + startHour * HOUR_MS,
        end: dayStartMs + endHour * HOUR_MS,
      }));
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
      const todayHoliday = HOLIDAYS.get(todayKey) ?? null;

      for (const window of peakWindowsForDay(dayStart)) {
        if (nowMs >= window.start && nowMs < window.end) {
          const nextYear = new Date(window.end + BEIJING_OFFSET_MS).getUTCFullYear();
          const todayYear = Number(todayKey.slice(0, 4));
          const uncoveredYears = [];
          if (!HOLIDAY_YEARS.has(todayYear)) uncoveredYears.push(todayYear);
          if (!HOLIDAY_YEARS.has(nextYear) && !uncoveredYears.includes(nextYear)) uncoveredYears.push(nextYear);
          return {
            phase: 'peak',
            nextAt: window.end,
            remainingSec: Math.max(0, Math.ceil((window.end - nowMs) / 1000)),
            todayHoliday,
            uncoveredYears,
            covered: uncoveredYears.length === 0,
          };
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

      const nextYear = new Date(nextAt + BEIJING_OFFSET_MS).getUTCFullYear();
      const todayYear = Number(todayKey.slice(0, 4));
      const uncoveredYears = [];
      if (!HOLIDAY_YEARS.has(todayYear)) uncoveredYears.push(todayYear);
      if (!HOLIDAY_YEARS.has(nextYear) && !uncoveredYears.includes(nextYear)) uncoveredYears.push(nextYear);
      return {
        phase: 'offpeak',
        nextAt,
        remainingSec: Math.max(0, Math.ceil((nextAt - nowMs) / 1000)),
        todayHoliday,
        uncoveredYears,
        covered: uncoveredYears.length === 0,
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
        'panel.coverage': '节假日日历：{years} 年 · 不联网',
        'panel.coverageWarning': '内置节假日日历未覆盖 {years} 年；这些年份仅按周一至周五计算，法定节假日可能不准确。',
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
        'panel.coverage': 'Holiday calendar: {years} · Offline',
        'panel.coverageWarning': 'The built-in holiday calendar does not cover {years}; weekdays are used without holiday exclusions, so public-holiday periods may be inaccurate.',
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
      const holidayName = info.todayHoliday ? t(`holiday.${info.todayHoliday}`) : null;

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
        h('div', { className: 'dsac-coverage' }, t('panel.coverage', { years: HOLIDAY_COVERAGE_LABEL })),
        info.covered ? null : h('div', { className: 'dsac-warning', role: 'note' },
          t('panel.coverageWarning', { years: info.uncoveredYears.join(', ') }),
        ),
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
        HOLIDAYS,
        HOLIDAY_YEARS,
        HOLIDAY_RANGES,
        HOLIDAY_COVERAGE_LABEL,
        MESSAGES,
      },
    };
  },
});
