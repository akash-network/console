export interface YearRecapWindow {
  year: number;
  from: Date;
  /** Exclusive. */
  to: Date;
}

export const YEAR_RECAP_MONTHS = 11;

/** The recap goes out in December, so every year's covers January through November. */
export function yearRecapWindow(year: number): YearRecapWindow {
  return { year, from: new Date(Date.UTC(year, 0, 1)), to: new Date(Date.UTC(year, YEAR_RECAP_MONTHS, 1)) };
}
