// What somebody may set for a job, in minutes. Without the calendar, so the app
// can use it as well.

import type { Schedule } from "./types.js";

const HOUR = 60, DAY = 24 * HOUR;
export const SHORTEST = 5, LONGEST_SPAN = 31 * DAY, GRACE = { least: 5, usual: HOUR, most: 7 * DAY };

/** From one time to the next. Null for a line of cron, where it has to be looked up. */
export function plainGap(schedule: Schedule): number | null {
  switch (schedule.every) {
    case "span": return schedule.minutes;
    case "day": return DAY;
    case "week": return 7 * DAY;
    case "month": return 28 * DAY;
    case "cron": return null;
  }
}
