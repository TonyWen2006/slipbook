import { downloadBlob } from "@/lib/export-utils";

export interface CalendarReminderEvent {
  uid: string;
  title: string;
  description: string;
  dateISO: string; // YYYY-MM-DD
}

/**
 * Generates an RFC 5545 .ics calendar file so iOS/Android users get native
 * OS reminders for credit card due dates, subscription renewals, and warranty expiries.
 */
export function buildIcsCalendar(events: CalendarReminderEvent[]): string {
  const stamp = new Date()
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}Z$/, "Z");

  const blocks = events.map((ev) => {
    const dt = ev.dateISO.replace(/-/g, "");
    const safeTitle = ev.title.replace(/[\r\n,;]/g, " ");
    const safeDesc = ev.description.replace(/[\r\n]/g, "\\n");
    return [
      "BEGIN:VEVENT",
      `UID:${ev.uid}@receipt-tracker`,
      `DTSTAMP:${stamp}`,
      `DTSTART;VALUE=DATE:${dt}`,
      `SUMMARY:${safeTitle}`,
      `DESCRIPTION:${safeDesc}`,
      "END:VEVENT",
    ].join("\r\n");
  });

  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Receipt Tracker//Reminders//EN",
    "CALSCALE:GREGORIAN",
    ...blocks,
    "END:VCALENDAR",
  ].join("\r\n");
}

export function downloadIcsReminders(
  events: CalendarReminderEvent[],
  filename = "receipt-tracker-reminders.ics"
): void {
  const content = buildIcsCalendar(events);
  const blob = new Blob([content], { type: "text/calendar;charset=utf-8" });
  downloadBlob(blob, filename);
}
