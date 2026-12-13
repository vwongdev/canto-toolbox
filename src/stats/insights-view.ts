import type { ReviewLog, ScheduleFit } from '../shared/types.js';
import type { ScheduleParameters } from '../shared/schedule-parameters.js';
import { MIN_FIT_REVIEWS } from './schedule-fit.js';
import { createElement } from '../shared/dom-element.js';
import { BAND_LABELS } from '../shared/frequency.js';
import {
  activityDays,
  activityLevel,
  currentStreak,
  ACTIVITY_LEVELS,
  ACTIVITY_WEEKS,
  FORECAST_DAYS,
  RETENTION_DAYS,
  type BandCoverage,
  type ForecastDay,
  type Retention,
} from './insights.js';

export const INSIGHT_IDS = {
  forecastHeadline: 'forecast-headline',
  forecastBody: 'forecast-body',
  activityHeadline: 'activity-headline',
  activityBody: 'activity-body',
  retentionHeadline: 'retention-headline',
  retentionBody: 'retention-body',
  coverageHeadline: 'coverage-headline',
  coverageBody: 'coverage-body',
  scheduleFit: 'schedule-fit',
} as const;

/**
 * Fills one collapsible section. The headline sits in the summary, so a
 * section still says its one thing while closed — which is how the popup
 * shows it.
 */
function fillInsight(
  document: Document,
  headlineId: string,
  bodyId: string,
  headline: string,
  body: HTMLElement[],
): void {
  const headlineEl = document.getElementById(headlineId);
  const bodyEl = document.getElementById(bodyId);
  if (headlineEl) headlineEl.textContent = headline;
  bodyEl?.replaceChildren(...body);
}

function insightNote(text: string, className = 'insight-note'): HTMLElement {
  return createElement({ tag: 'p', className, textContent: text });
}

function plural(count: number, one: string, many = `${one}s`): string {
  return `${count.toLocaleString()} ${count === 1 ? one : many}`;
}

function describeDay(start: number): string {
  return new Date(start).toLocaleDateString(undefined, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  });
}

/**
 * Bars rather than a list of dates: the question is the shape — a quiet week
 * or a pile-up on Thursday — and a column per day answers it at a glance. Only
 * the peak is labelled; every bar names its day and count on hover.
 */
export function renderForecast(document: Document, days: ForecastDay[]): void {
  const total = days.reduce((sum, day) => sum + day.count, 0);

  if (total === 0) {
    fillInsight(document, INSIGHT_IDS.forecastHeadline, INSIGHT_IDS.forecastBody, 'Nothing scheduled', [
      insightNote('No card has a review date yet. Rate a flashcard and its next one lands here.', 'insight-empty'),
    ]);
    return;
  }

  const max = Math.max(...days.map(day => day.count));
  const peak = days.findIndex(day => day.count === max);

  const bars = days.map((day, i) => {
    const label = `${i === 0 ? 'Today' : describeDay(day.start)}: ${plural(day.count, 'card')}`;

    return createElement({
      tag: 'li',
      className: 'forecast-day',
      attributes: { title: label, 'aria-label': label },
      children: [
        createElement({
          className: 'forecast-value',
          textContent: i === peak ? String(day.count) : '',
        }),
        createElement({
          className: 'forecast-track',
          children: [
            createElement({
              className: day.count > 0 ? 'forecast-bar' : 'forecast-bar is-zero',
              style: { height: `${(day.count / max) * 100}%` },
            }),
          ],
        }),
        createElement({
          className: 'forecast-label',
          textContent: i === 0 ? 'Today' : String(new Date(day.start).getDate()),
          attributes: { 'aria-hidden': 'true' },
        }),
      ],
    });
  });

  fillInsight(
    document,
    INSIGHT_IDS.forecastHeadline,
    INSIGHT_IDS.forecastBody,
    `${plural(total, 'card')} in ${FORECAST_DAYS} days`,
    [
      createElement({
        tag: 'ol',
        className: 'forecast',
        attributes: { 'aria-label': `Cards due on each of the next ${FORECAST_DAYS} days` },
        style: { gridTemplateColumns: `repeat(${FORECAST_DAYS}, minmax(0, 1fr))` },
        children: bars,
      }),
      insightNote('Today includes every card already overdue.'),
    ],
  );
}

/**
 * The streak and a calendar of past study. Nothing was logged by day before
 * the log existed, so an empty log is said to be empty rather than drawn as
 * months of rest days the reader may well have spent studying.
 */
export function renderActivity(
  document: Document,
  log: ReviewLog | undefined,
  now: number = Date.now(),
): void {
  const { activityHeadline, activityBody } = INSIGHT_IDS;

  if (!log) {
    fillInsight(document, activityHeadline, activityBody, '', [
      insightNote('Review history could not be loaded.', 'insight-empty'),
    ]);
    return;
  }

  const logged = Object.values(log).some(count => count > 0);
  if (!logged) {
    fillInsight(document, activityHeadline, activityBody, 'No reviews logged yet', [
      insightNote(
        'Reviews are counted by day from now on. Earlier study was not recorded by day, so the calendar starts empty.',
        'insight-empty',
      ),
    ]);
    return;
  }

  const streak = currentStreak(log, now);
  const days = activityDays(log, now);
  const max = Math.max(...days.map(day => day.count));
  const shown = days.reduce((sum, day) => sum + day.count, 0);

  const cells = days.map(day => {
    const label = `${day.key}: ${plural(day.count, 'review')}`;
    return createElement({
      className: `activity-cell activity-cell--${activityLevel(day.count, max)}`,
      attributes: { title: label },
    });
  });

  const legend = createElement({
    className: 'activity-legend',
    attributes: { 'aria-hidden': 'true' },
    children: [
      'Less',
      ...Array.from({ length: ACTIVITY_LEVELS + 1 }, (_, level) =>
        createElement({ className: `activity-cell activity-cell--${level}` }),
      ),
      'More',
    ],
  });

  fillInsight(
    document,
    activityHeadline,
    activityBody,
    streak > 0 ? `${streak}-day streak` : 'No current streak',
    [
      createElement({
        className: 'activity-grid',
        attributes: {
          role: 'img',
          'aria-label': `${plural(shown, 'review')} over the last ${ACTIVITY_WEEKS} weeks`,
        },
        children: cells,
      }),
      legend,
      insightNote(`${plural(shown, 'review')} in the last ${ACTIVITY_WEEKS} weeks`),
    ],
  );
}

function meterRow(label: string, fraction: number | undefined, value: string): HTMLElement {
  return createElement({
    className: 'meter-row',
    children: [
      createElement({ className: 'meter-label', textContent: label }),
      createElement({
        className: 'meter-track',
        children: fraction === undefined || fraction <= 0 ? [] : [
          createElement({
            className: 'meter-fill',
            style: { width: `${Math.min(fraction, 1) * 100}%` },
          }),
        ],
      }),
      createElement({ className: 'meter-value', textContent: value }),
    ],
  });
}

function percent(fraction: number): string {
  return `${Math.round(fraction * 100)}%`;
}

/**
 * True retention beside the rate the schedule aims for. Reviews were not kept
 * one by one before the history existed, so an empty one says so rather than
 * reading as a reader who has forgotten everything.
 */
export function renderRetention(document: Document, retention: Retention | undefined, target: number): void {
  const { retentionHeadline, retentionBody } = INSIGHT_IDS;

  if (!retention) {
    fillInsight(document, retentionHeadline, retentionBody, '', [
      insightNote('Review history could not be loaded.', 'insight-empty'),
    ]);
    return;
  }

  if (retention.reviews === 0) {
    fillInsight(document, retentionHeadline, retentionBody, 'No repeat reviews yet', [
      insightNote(
        `Retention counts reviews of cards you had studied before, from now on, over the last ${RETENTION_DAYS} days.`,
        'insight-empty',
      ),
    ]);
    return;
  }

  const rate = retention.recalled / retention.reviews;

  fillInsight(
    document,
    retentionHeadline,
    retentionBody,
    `${percent(rate)} recalled`,
    [
      meterRow(`Last ${RETENTION_DAYS} days`, rate, percent(rate)),
      meterRow('Target', target, percent(target)),
      insightNote(
        `${retention.recalled.toLocaleString()} of ${plural(retention.reviews, 'review')} of cards studied before ` +
        'were answered other than Again. A card\'s first review is not counted.',
      ),
    ],
  );
}

export interface ScheduleFitView {
  /** Repeat reviews the history holds that a fit could learn from; undefined while it loads. */
  fittable: number | undefined;
  parameters: ScheduleParameters | undefined;
  running: boolean;
  /** How the last fit started from this page went. */
  outcome?: ScheduleFit | 'failed' | undefined;
}

function logLossChange(before: number, after: number): string {
  return `${before.toFixed(3)} → ${after.toFixed(3)}`;
}

function fitButton(text: string, className: string, onClick: () => void, disabled = false): HTMLElement {
  const button = createElement<HTMLButtonElement>({
    tag: 'button',
    className,
    textContent: text,
    attributes: { type: 'button' },
  });
  button.disabled = disabled;
  button.addEventListener('click', onClick);
  return button;
}

/**
 * Under the retention figure, which shows how far the schedule is from its
 * target: the means to fit it to the reader's own forgetting curve, and what
 * the last fit did. Log loss is how surprised the schedule was by the
 * reader's answers, lower being better.
 */
export function renderScheduleFit(
  document: Document,
  view: ScheduleFitView,
  { onOptimise, onReset }: { onOptimise: () => void; onReset: () => void },
): void {
  const body = document.getElementById(INSIGHT_IDS.scheduleFit);
  if (!body) return;

  const { fittable, parameters, running, outcome } = view;
  const children: HTMLElement[] = [
    insightNote(parameters
      ? `Schedule fitted to ${plural(parameters.reviews, 'review')} of yours on ` +
        `${new Date(parameters.fittedAt).toLocaleDateString()}. Log loss ` +
        `${logLossChange(parameters.logLossBefore, parameters.logLossAfter)} (lower predicts your answers better).`
      : 'Reviews are scheduled with FSRS\'s default parameters, fitted to other people\'s decks.'),
  ];

  if (outcome === 'failed') {
    children.push(insightNote('Optimising failed. Your schedule is unchanged.'));
  } else if (outcome && !outcome.applied) {
    children.push(insightNote(
      `The new fit predicted your answers no better (log loss ${logLossChange(outcome.logLossBefore, outcome.logLossAfter)}), ` +
      'so the current schedule was kept.',
    ));
  }

  if (fittable !== undefined && fittable < MIN_FIT_REVIEWS) {
    children.push(insightNote(
      `Fitting a schedule to your own reviews needs ${MIN_FIT_REVIEWS.toLocaleString()} repeat reviews of cards ` +
      `first studied since review history began. You have ${fittable.toLocaleString()}.`,
    ));
  }

  const actions: HTMLElement[] = [];
  if (fittable !== undefined && fittable >= MIN_FIT_REVIEWS) {
    const label = running ? 'Optimising…' : parameters ? 'Optimise again' : 'Optimise schedule';
    actions.push(fitButton(label, 'schedule-fit-optimise', onOptimise, running));
  }
  if (parameters) actions.push(fitButton('Use default schedule', 'schedule-fit-reset', onReset, running));
  if (actions.length > 0) children.push(createElement({ className: 'schedule-fit-actions', children: actions }));

  body.replaceChildren(...children);
}

export function renderCoverage(document: Document, coverage: BandCoverage[]): void {
  const known = coverage.reduce((sum, entry) => sum + entry.known, 0);

  const rows = coverage.map(entry => meterRow(
    BAND_LABELS[entry.band],
    entry.size === undefined ? undefined : entry.known / entry.size,
    entry.size === undefined
      ? `${entry.known.toLocaleString()} known`
      : `${entry.known.toLocaleString()} / ${entry.size.toLocaleString()}`,
  ));

  fillInsight(
    document,
    INSIGHT_IDS.coverageHeadline,
    INSIGHT_IDS.coverageBody,
    `${plural(known, 'word')} known`,
    [
      ...rows,
      insightNote(
        'Known means its recognition card is Familiar or Mastered, or you retired it. ' +
        'A word buried for being forgotten does not count.',
      ),
    ],
  );
}

