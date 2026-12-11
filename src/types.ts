export type Weekday =
  | "Monday"
  | "Tuesday"
  | "Wednesday"
  | "Thursday"
  | "Friday"
  | "Saturday"
  | "Sunday";

export interface ProgramRule {
  name: string;
  weekdays: Weekday[];
  /** 24h HH:mm */
  startTime: string;
  /** 24h HH:mm */
  endTime: string;
  bookAllMatches: boolean;
}

export interface AppConfig {
  orgId: string;
  calendarUrl: string;
  eventsListUrl?: string;
  loginUrl: string;
  timezone: string;
  bookingWindowDays: number;
  windowOpenTime: string;
  burstDurationMinutes: number;
  burstIntervalSeconds: number;
  idleIntervalMinutes: number;
  joinWaitlist: boolean;
  attemptPayment: boolean;
  programs: ProgramRule[];
}

export type BookingOutcome =
  | "booked"
  | "already_registered"
  | "full"
  | "waitlisted"
  | "payment_required"
  | "not_found"
  | "skipped"
  | "error";

export interface BookingResult {
  program: string;
  date: string;
  title: string;
  outcome: BookingOutcome;
  detail?: string;
  profileId?: string;
}

export interface RunSummary {
  startedAt: string;
  targetDate: string;
  results: BookingResult[];
  error?: string;
  profileId?: string;
  profileName?: string;
}
