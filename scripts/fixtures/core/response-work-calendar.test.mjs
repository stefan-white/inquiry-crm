import assert from "node:assert/strict";
import { test } from "node:test";
import { responseTiming, responseWorkCalendar } from "../../../src/lib/customer-mail/response-work-calendar.ts";

const regular = [["09:00", "12:00"], ["13:00", "18:00"]];
const week = Object.fromEntries(["1", "2", "3", "4", "5"].map(day => [day, regular]));
const received = new Date("2026-12-04T06:00:00Z");
const stamp = value => value?.toISOString();

test("response clock retains the original 24-hour deadline across weekends, overrides and holidays", () => {
  const standard = responseWorkCalendar(JSON.stringify({ week }));
  const weekend = responseTiming(received, null, standard);
  assert.equal(stamp(weekend.deadline), "2026-12-05T06:00:00.000Z");
  assert.equal(stamp(weekend.workReminder), "2026-12-07T01:00:00.000Z");
  const rest = responseWorkCalendar(JSON.stringify({ week, exceptions: { "2026-12-07": [] } }));
  assert.equal(stamp(responseTiming(received, null, rest).workReminder), "2026-12-08T01:00:00.000Z");
  const makeup = responseWorkCalendar(JSON.stringify({ week, exceptions: { "2026-12-05": regular } }));
  assert.equal(stamp(responseTiming(received, null, makeup).workReminder), stamp(weekend.deadline));
});

test("explicit customer deadline has priority and unconfigured schedules preserve the raw deadline", () => {
  const earlier = new Date("2026-12-04T08:00:00Z");
  const calendar = responseWorkCalendar(JSON.stringify({ week }));
  const timing = responseTiming(received, earlier, calendar);
  assert.equal(timing.priorityCustomer, true);
  assert.equal(timing.remindAt, earlier);
  const missing = responseTiming(received, null, responseWorkCalendar());
  assert.equal(stamp(missing.deadline), "2026-12-05T06:00:00.000Z");
  assert.equal(missing.remindAt, null);
});

test("work calendar rejects overlapping intervals and invalid dates and shifts lunch to the next interval", () => {
  assert.equal(responseWorkCalendar(JSON.stringify({ week: { 1: [["09:00", "16:00"], ["15:00", "18:00"]] } })), null);
  assert.equal(responseWorkCalendar(JSON.stringify({ week, exceptions: { "2026-02-30": [] } })), null);
  const calendar = responseWorkCalendar(JSON.stringify({ week }));
  const midday = responseTiming(new Date("2026-12-07T04:30:00Z"), null, calendar);
  assert.equal(stamp(midday.workReminder), "2026-12-08T05:00:00.000Z");
});
